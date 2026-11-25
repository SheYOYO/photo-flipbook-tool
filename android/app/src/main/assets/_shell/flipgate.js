/* ============================================================================
 * 翻封面/封底时的「下一页抢跑」门控（flipgate.js）—— 由 App 外壳在页面加载完成后注入
 * ============================================================================
 *
 * 为什么需要它
 * ------------
 * KNOWN_ISSUES.md「已知限制」第 1 条：翻页动画里能看到下一页的内容（米色卡片）。
 * 机制（vendor/page-flip.browser.js 的 HTML 渲染器 w）：
 *   · 翻页第一帧，库就把**下一跨页**的页面元素整张摆好（drawFrame → drawBottomPage：
 *     一次写全 display:block + 宽高落位，z-index = startZIndex + 3）；
 *   · 翻动页（封面/封底）走 drawHard：rotateY 从 180° 慢慢转到 0°，backface 隐藏
 *     ⇒ 转到位之前它盖不住下一页；
 *   · 下一页（浅色纸面 + 照片）于是**先于翻动页扫过**整块出现在木桌背景上，
 *     观感 = 一块边界清晰、与书本轮廓分离的浅色平面。
 *
 * 为什么不做「整个翻动期间不渲染下一页」
 * --------------------------------------
 * 翻动页转 >90° 后背面不可见（backface-visibility:hidden）⇒ 下一页再藏着，
 * 露出的就是桌面空洞，翻书会「空一下」（release v0.21 里评估过，放弃）。
 *
 * 方案 A：visibility 门控
 * -----------------------
 *   · 翻动开始的一瞬间把下一页 visibility:hidden —— 库每帧覆写的是 cssText
 *     （display / transform / z-index），**不写 visibility** ⇒ 两方不会互相覆盖；
 *   · 用 rAF 每帧读翻动页 style 里的 rotateY 角度，变化量达到 GATE_DEG（默认 25°）
 *     时放行 ⇒ 下一页不抢跑，而是封面掀到一定角度后从它背后自然露出；
 *   · 翻动结束（changeState = read）一律放行 + 清场，绝不留「永远隐藏」的页面；
 *   · 只认横屏书封面/后壳的翻动（data-edge ∈ {front, back}）—— 内页软翻页
 *     本来就带 clip-path 逐步裁剪，没有这个问题，不碰。
 *
 * 红线（与之前各轮一致）
 * --------------------
 *   · **书（成品）一个字不改** —— 全是壳这一层的事；
 *   · **一个透明度都不碰** —— 佘先生明确反对「透明图片」那套（R38/R42/R44 已否）；
 *   · 只动 visibility + 读角度；整段包在 try-catch，出错只打日志。
 * ==========================================================================*/
(function () {
  'use strict';

  var TAG = '[flipgate]';
  function log(m) { try { console.log(TAG + ' ' + m); } catch (e) { /* 忽略 */ } }

  /** 放行阈值（度）：翻动页 rotateY 变化量达到它才显示下一页。调观感只动这一个数。 */
  var GATE_DEG = 25;
  /** 兜底：门控挂起超过这个毫秒数就强制放行（防止任何路径漏掉 read 事件）。 */
  var GATE_TIMEOUT_MS = 1500;

  var gated = null;       // 被门控的下一页（bottomPage）元素
  var baseAngle = null;   // 门控挂上那一刻翻动页的 rotateY 角度
  var flippingEl = null;  // 翻动页元素（z 最大的那个可见页，角度每帧在动）
  var rafId = 0;
  var timeoutId = 0;
  var armed = false;      // 本轮翻动是否轮到门控（只认封面/后壳）

  function bookEl() {
    return document.getElementById('book') || document.querySelector('.book');
  }

  /** 只认封面/后壳的翻动：横屏书里 data-edge ∈ {front, back} 的翻页才会整页摆出下一页。 */
  function isCoverEdge() {
    var b = bookEl();
    if (!b) { return false; }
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
    if (gated) {
      try { gated.style.visibility = ''; } catch (e) { /* 忽略 */ }
      gated = null;
    }
    flippingEl = null;
    baseAngle = null;
    armed = false;
    if (rafId) { cancelAnimationFrame(rafId); rafId = 0; }
    if (timeoutId) { clearTimeout(timeoutId); timeoutId = 0; }
    if (reason) { log('放行：' + reason); }
  }

  /**
   * 门控挂上。在 changeState 之后的下一个 rAF 执行：
   * 那时库这一帧的 drawFrame 已经把 bottomPage 摆出来（cssText 写好），
   * 而浏览器还没上屏 —— 赶在绘制前把 visibility 藏掉，用户一帧都不会看到抢跑。
   */
  function gate() {
    try {
      if (!armed || gated) { return; }
      var vis = visibleItems();
      if (vis.length < 2) { return; }   // 还没到「翻动页 + 下一页」的形态，下一帧再看
      // 翻动期间可见页里：z 最大的是翻动页（封面/封底 + 同步的下一页左页，都在 startZIndex+5），
      // z 最小的是 bottomPage（startZIndex+3）⇒ 按 z 排序，两头各取一个。
      var sorted = vis.slice().sort(function (x, y) { return parseZ(y) - parseZ(x); });
      flippingEl = sorted[0];
      var bottom = sorted[sorted.length - 1];
      baseAngle = parseRotateY(flippingEl);
      if (baseAngle === null) { release('读不到翻动页角度'); return; }
      gated = bottom;
      bottom.style.visibility = 'hidden';
      log('门控挂上，翻动页起始角 ' + baseAngle + '°');
      timeoutId = setTimeout(function () { release('兜底超时'); }, GATE_TIMEOUT_MS);
      rafId = requestAnimationFrame(tick);
    } catch (e) {
      release('异常');
    }
  }

  function tick() {
    if (!gated || !flippingEl) { return; }
    try {
      var a = parseRotateY(flippingEl);
      if (a !== null && baseAngle !== null && Math.abs(a - baseAngle) >= GATE_DEG) {
        release('翻动 ' + Math.abs(a - baseAngle).toFixed(0) + '° 达阈值');
        return;
      }
      rafId = requestAnimationFrame(tick);
    } catch (e) {
      release('异常');
    }
  }

  function onStateChange(state) {
    try {
      var turning = state !== 'read';
      if (turning && isCoverEdge() && !gated) {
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
