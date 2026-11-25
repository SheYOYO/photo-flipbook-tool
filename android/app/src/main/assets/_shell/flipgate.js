/* ============================================================================
 * 翻封面/封底时的「下一页抢跑」裁剪（flipgate.js）—— 方案 D 几何 + 帧内强制（E）
 * ============================================================================
 *
 * 前两版为什么没成功（已对着库源码核实）：
 *   · 方案 A（visibility 门控）：二值放行，老内核按整元素合成，放行瞬间整块弹出；
 *   · 方案 B（自算角度裁剪）：跟踪错了元素——翻封面时可见元素里有两个 z=15：
 *     封面（rotateY 360°→180°）和翻动页（180°→0°），按 DOM 序排在前的封面被
 *     当成跟踪对象，露出条带在翻页后半程反而收缩。
 *
 * 方案 D（几何零猜测）：
 *   翻页库其实**每帧都算好了**「下一页该露出哪一块」的多边形
 *   （flipController.calc.getBottomClipArea()），但 HTML 渲染器只有软页路径
 *   drawSoft 会把它写成 clip-path；封面/封底强制走硬页路径 drawHard，
 *   drawHard 写死 clip-path: none —— 库自己算的多边形被白白丢掉了。
 *   本补丁：每帧把库算好的多边形按库自己的坐标换算，原样写回底页元素，
 *   方向（front/back）、回弹、松手动画全都自动正确，因为几何就是库自己给的。
 *
 * 方案 E（帧内强制，真机 CDP 实测后加）：
 *   真机实测发现：库每帧用 style.cssText 整体覆写底页（含 clip-path:none），
 *   与补丁的 rAF 逐帧写入产生竞态 —— 谁最后写谁生效，实测两种顺序都出现，
 *   导致裁剪时有时无、屏幕上经常还是整块。改为 MutationObserver 盯住底页的
 *   style 属性：库一写完 cssText（微任务时机、必然先于浏览器绘制），
 *   立即把多边形写回（带 !important），与帧序无关，保证上屏前最后一笔
 *   一定是补丁的裁剪。
 *
 * 红线（不变）：
 *   · 书（成品）一个字不改；不碰透明度；
 *   · 整段 try-catch，出错只打日志；
 *   · 只认横屏 + data-edge ∈ {front, back}，内页软翻页不碰。
 * ==========================================================================*/
(function () {
  'use strict';

  var TAG = '[flipgate]';
  function log(m) { try { console.log(TAG + ' ' + m); } catch (e) { /* 忽略 */ } }

  var GATE_TIMEOUT_MS = 1500;
  var bottomEl = null;
  var observer = null;
  var rafId = 0;
  var timeoutId = 0;
  var armed = false;

  function bookEl() {
    return document.getElementById('book') || document.querySelector('.book');
  }

  function isCoverFlip() {
    var b = bookEl();
    if (!b) { return false; }
    if (b.getAttribute('data-layout') !== 'landscape') { return false; }
    var edge = b.getAttribute('data-edge');
    return edge === 'front' || edge === 'back';
  }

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

  /** 库已算好的「下一页该露出区域」多边形，换算成底页元素局部坐标（与 drawSoft 同款换算）。 */
  function bottomPolygon() {
    var pf = window.__pf;
    if (!pf) { return null; }
    var ctrl = pf.getFlipController();
    var calc = ctrl && ctrl.getCalculation && ctrl.getCalculation();
    if (!calc) { return null; }
    var area = calc.getBottomClipArea();
    if (!area || area.length < 3) { return null; }
    var dir = calc.getDirection();
    var pos = calc.getBottomPagePosition();
    var pts = [];
    for (var i = 0; i < area.length; i++) {
      var p = area[i];
      if (p === null || p === undefined) { continue; }
      var x = dir === 1 ? pos.x - p.x : p.x - pos.x;
      var y = p.y - pos.y;
      if (!isFinite(x) || !isFinite(y)) { continue; }
      pts.push(x + 'px ' + y + 'px');
    }
    if (pts.length < 3) { return null; }
    return 'polygon(' + pts.join(', ') + ')';
  }

  /** 把多边形写回底页（带 !important；值没变就不写，防止观察器自触发死循环）。 */
  function applyPoly() {
    if (!bottomEl) { return; }
    var poly = bottomPolygon();
    // 算不出来就整页藏起，绝不放整块出来
    if (poly === null) { poly = 'polygon(0 0, 0 0, 0 0)'; }
    var cur = bottomEl.style.getPropertyValue('clip-path');
    if (cur === poly) { return; }
    bottomEl.style.setProperty('clip-path', poly, 'important');
    bottomEl.style.setProperty('-webkit-clip-path', poly, 'important');
  }

  function release(reason) {
    if (observer) {
      try { observer.disconnect(); } catch (e) { /* 忽略 */ }
      observer = null;
    }
    if (bottomEl) {
      try {
        bottomEl.style.removeProperty('clip-path');
        bottomEl.style.removeProperty('-webkit-clip-path');
      } catch (e) { /* 忽略 */ }
      bottomEl = null;
    }
    armed = false;
    if (rafId) { cancelAnimationFrame(rafId); rafId = 0; }
    if (timeoutId) { clearTimeout(timeoutId); timeoutId = 0; }
    if (reason) { log('清场：' + reason); }
  }

  function tick() {
    if (!bottomEl) { return; }
    try {
      applyPoly();   // 兜底：万一库某帧没写 cssText，rAF 也补一笔
      rafId = requestAnimationFrame(tick);
    } catch (e) {
      release('异常');
    }
  }

  function gate() {
    try {
      if (!armed || bottomEl) { return; }
      var vis = visibleItems();
      if (vis.length < 2) { return; }
      var sorted = vis.slice().sort(function (a, b) { return parseZ(b) - parseZ(a); });
      var lowest = sorted[sorted.length - 1];
      if (parseZ(lowest) >= parseZ(sorted[0])) { return; }   // 不是翻动形态，下一帧再看
      bottomEl = lowest;   // 翻动期间 z=startZIndex+3 的只有底页
      applyPoly();
      // 帧内强制：库每帧 cssText 覆写底页 ⇒ 观察器立即补回裁剪（微任务、先于绘制）
      observer = new MutationObserver(function () {
        try { applyPoly(); } catch (e) { /* 忽略 */ }
      });
      observer.observe(bottomEl, { attributes: true, attributeFilter: ['style'] });
      log('底页挂上裁剪（z ' + parseZ(bottomEl) + '）');
      timeoutId = setTimeout(function () { release('兜底超时'); }, GATE_TIMEOUT_MS);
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
        w.__flipgateE = true;   // 供 CDP 验证方案 E 是否已加载
        log('已挂上 changeState（方案 D+E）');
        return;
      }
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
