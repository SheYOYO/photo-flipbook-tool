/* ============================================================================
 * 翻封面/封底时的「下一页抢跑」裁剪（flipgate.js）—— 由 App 外壳在页面加载完成后注入
 * ============================================================================
 *
 * 为什么需要它
 * ------------
 * KNOWN_ISSUES.md「已知限制」第 1 条：翻页动画里能看到下一页的内容（米色卡片）。
 * 机制（vendor/page-flip.browser.js 的 HTML 渲染器 w）：
 *   · 翻页第一帧，库就把**下一跨页**的页面元素整张摆好（drawFrame → drawBottomPage：
 *     一次写全 display:block + 宽高落位，z-index = startZIndex + 3）；
 *   · 翻动页（封面/封底）走 drawHard：rotateY 旋转 + backface 隐藏；
 *   · 下一页（浅色纸面 + 照片）于是**先于翻动页扫过**整块出现在木桌背景上，
 *     观感 = 一块边界清晰、与书本轮廓分离的浅色平面。
 *
 * 方案 A（已被方案 B 取代）：visibility 二值门控 —— 翻动 25° 后整块放行。
 *   真机反馈问题没有解决：visibility 是二值的，放行那一瞬整页仍作为一整块出现，
 *   老内核 WebView 按整元素合成，观感没有从「整块弹出」变成「跟着纸页露出」。
 *
 * 方案 B：clip-path 跟随前缘
 * --------------------------
 *   把下一页（bottomPage）每帧裁成一条**贴着翻动页前缘**的竖条带，宽度随角度连续变化：
 *     · 翻动页 rotateY 从 180° 转向 0°，|cos(θ)| 从 1 → 0 → 1；
 *     · 前半程（|θ| ≥ 90°，封面还盖在下一页上面）：露出比例 r = 1 − |cos θ|，
 *       从外缘向书脊连续展开 —— 下一页只出现在纸页已经让出来的区域；
 *     · 后半程（|θ| < 90°，封面翻过 90° 背面已不可见）：r = 1，整页自然可见；
 *     · 回弹（松手弹回）时 θ 原路返回 ⇒ 条带同步收窄，完全可逆。
 *   · 露出方向与书的几何一致：
 *       edge=front（翻封面）：下一页是右页、书脊在左 ⇒ 从**右侧外缘**向书脊展开；
 *       edge=back （翻后壳）：下一页是左页、书脊在右 ⇒ 从**左侧外缘**向书脊展开。
 *   · 库每帧用 cssText 覆写 bottomPage（含 clip-path:none）⇒ 本补丁在**同一帧
 *     库绘制之后**（rAF 注册顺序保证）重写 clip-path，浏览器上屏前生效；
 *     与库自带的软页 clip-path 逐帧写是同一类开销。
 *
 * 红线（与之前各轮一致）
 * --------------------
 *   · **书（成品）一个字不改** —— 全是壳这一层的事；
 *   · **一个透明度都不碰** —— 佘先生明确反对「透明图片」那套（R38/R42/R44 已否）；
 *   · 只动 clip-path + 读角度；整段包在 try-catch，出错只打日志。
 * ==========================================================================*/
(function () {
  'use strict';

  var TAG = '[flipgate]';
  function log(m) { try { console.log(TAG + ' ' + m); } catch (e) { /* 忽略 */ } }

  /** 兜底：裁剪挂起超过这个毫秒数就强制清场（防止任何路径漏掉 read 事件）。 */
  var GATE_TIMEOUT_MS = 1500;

  var bottomEl = null;   // 被裁剪的下一页（bottomPage）
  var trackEl = null;    // 跟踪角度的元素（翻动页或封面，|cos| 与几何等价）
  var rafId = 0;
  var timeoutId = 0;
  var armed = false;     // 本轮翻动是否轮到裁剪（只认封面/后壳）

  function bookEl() {
    return document.getElementById('book') || document.querySelector('.book');
  }

  /**
   * 只认横屏书封面/后壳的翻动：data-edge ∈ {front, back} 的翻页才会整页摆出下一页。
   * 竖屏（portrait）每页独立成跨，库走软页 clip 路径，没有这个问题，不碰。
   */
  function isCoverFlip() {
    var b = bookEl();
    if (!b) { return false; }
    if (b.getAttribute('data-layout') !== 'landscape') { return false; }
    var edge = b.getAttribute('data-edge');
    return edge === 'front' || edge === 'back';
  }

  /** 可见页元素：库把非当前页写成 cssText = "display: none"，可见页含 display: block。 */
  function visibleItems() {
    var out = [];
    var items = document.querySelectorAll('.stf__item');
    for (var i = 0; i < items.length; i++) {
      var st = items[i].getAttribute('style') || '';
      if (st.indexOf('display: block') >= 0) { out.push(items[i]); }
    }
    return out;
  }

  function parseZ(el) {
    var m = /z-index:\s*(-?\d+)/.exec(el.getAttribute('style') || '');
    return m ? parseInt(m[1], 10) : 0;
  }

  function parseRotateY(el) {
    var m = /rotateY\(\s*(-?[\d.]+)deg\)/.exec(el.getAttribute('style') || '');
    return m ? parseFloat(m[1]) : null;
  }

  function release(reason) {
    if (bottomEl) {
      try {
        bottomEl.style.clipPath = '';
        bottomEl.style.webkitClipPath = '';
      } catch (e) { /* 忽略 */ }
      bottomEl = null;
    }
    trackEl = null;
    armed = false;
    if (rafId) { cancelAnimationFrame(rafId); rafId = 0; }
    if (timeoutId) { clearTimeout(timeoutId); timeoutId = 0; }
    if (reason) { log('清场：' + reason); }
  }

  /** 每帧按当前角度重写下一页的 clip-path（库同帧已写过 cssText，我们写在其后生效）。 */
  function applyClip() {
    if (!bottomEl || !trackEl) { return; }
    var a = parseRotateY(trackEl);
    if (a === null) { return; }
    var af = Math.abs(a);
    // 露出比例 r ∈ [0,1]：
    //   |θ| ≥ 90°：封面还盖在下一页上，露出 = 1 − |cos θ|（从外缘向书脊展开）
    //   |θ| <  90°：封面翻过 90° 背面不可见，下一页整页自然可见
    var r = af >= 90 ? 1 - Math.abs(Math.cos(af * Math.PI / 180)) : 1;
    r = Math.max(0, Math.min(1, r));
    var innerPct = ((1 - r) * 100).toFixed(2);   // 被书页盖住一侧的边界（书脊侧）
    var outerPct = (r * 100).toFixed(2);
    var edge = bookEl().getAttribute('data-edge');
    // edge=front：下一页是右页（书脊在左）⇒ 保留右侧外缘条带
    // edge=back ：下一页是左页（书脊在右）⇒ 保留左侧外缘条带
    var poly = edge === 'front'
      ? 'polygon(' + innerPct + '% 0, 100% 0, 100% 100%, ' + innerPct + '% 100%)'
      : 'polygon(0 0, ' + outerPct + '% 0, ' + outerPct + '% 100%, 0 100%)';
    bottomEl.style.clipPath = poly;
    bottomEl.style.webkitClipPath = poly;
  }

  /**
   * 裁剪挂上。在 changeState 之后的下一个 rAF 执行：
   * 库那一帧的 drawFrame 已把 bottomPage 摆出来（cssText 写好、clip-path:none），
   * 我们赶在浏览器上屏前把裁剪写回去 —— 用户一帧都看不到整块抢跑。
   */
  function gate() {
    try {
      if (!armed || bottomEl) { return; }
      var vis = visibleItems();
      if (vis.length < 2) { return; }   // 还没到「翻动页 + 下一页」的形态，下一帧再看
      // 翻动期间可见页里：z 最大的是翻动页/封面（都在 startZIndex+5），
      // z 最小的是 bottomPage（startZIndex+3）⇒ 按 z 排序，两头各取一个。
      var sorted = vis.slice().sort(function (x, y) { return parseZ(y) - parseZ(x); });
      trackEl = sorted[0];
      bottomEl = sorted[sorted.length - 1];
      applyClip();
      log('裁剪挂上（z ' + parseZ(trackEl) + ' 跟踪 / z ' + parseZ(bottomEl) + ' 被裁）');
      timeoutId = setTimeout(function () { release('兜底超时'); }, GATE_TIMEOUT_MS);
      rafId = requestAnimationFrame(tick);
    } catch (e) {
      release('异常');
    }
  }

  function tick() {
    if (!bottomEl) { return; }
    try {
      applyClip();
      rafId = requestAnimationFrame(tick);
    } catch (e) {
      release('异常');
    }
  }

  function onStateChange(state) {
    try {
      var turning = state !== 'read';
      if (turning && isCoverFlip() && !bottomEl) {
        armed = true;
        // 库的 setState 先于它下一帧的 drawFrame ⇒ 下一帧再动手（见 gate() 的注释）
        requestAnimationFrame(gate);
      } else if (!turning) {
        release('翻动结束');
      }
    } catch (e) { /* 忽略 */ }
  }

  function arm() {
    try {
      var w = window;
      if (w.__pf && w.__pf.on) {
        w.__pf.on('changeState', function (ev) { onStateChange(ev && ev.data); });
        log('已挂上 changeState');
        return;
      }
      // 注入时机理论上晚于书脚本（onPageFinished 之后），这里兜底再等几轮
      setTimeout(arm, 100);
    } catch (e) { /* 忽略 */ }
  }

  try {
    if (!bookEl()) { log('没找到书元素，跳过'); return; }
    arm();
  } catch (e) {
    log('初始化失败');
  }
})();
