/* ============================================================================
 * 翻封面/封底时的「下一页抢跑」裁剪（flipgate.js）—— 方案 F 分层重构
 * ============================================================================
 *
 * 【第 1 层 · 本文件当前实现】翻动期间把底页（下一页）整个藏住。
 *   最基本目标：翻封面/封底的过渡帧里，「下一页提前整块出现」不再发生。
 *   只写一个常量零多边形，完全不依赖库的 getBottomClipArea()——
 *   形状不可能错，也不存在多边形为空导致的整页闪烁。
 *
 * 【第 2 层 · 后续叠加】翻动页越过书脊垂直面后放行底页。
 * 【第 3 层 · 后续叠加】按翻动页实际角度做渐进裁剪。
 *
 * 机制（沿用方案 E 的帧内强制，真机已验证有效）：
 *   库每帧用 style.cssText 整体覆写底页（写死 clip-path:none），
 *   MutationObserver 盯住底页 style 属性，库一写完（微任务、先于绘制）
 *   立即把裁剪写回（带 !important），与帧序无关。
 *
 * 前几版的教训（不重走）：
 *   · 方案 A：visibility 二值门控，放行瞬间整块弹出；
 *   · 方案 B：自算角度裁剪，两个 z15 里跟踪错了元素；
 *   · 方案 D+E：库自算多边形 + 帧内强制，裁剪形状在真机上不对，效果变差；
 *   · 兜底超时（1500ms）会在长拖拽中途杀掉裁剪，已删；
 *   · data-edge 在翻动期间会被改成 inside，只能翻动开始瞬间读。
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

  // 第 1 层：整页藏起的常量零多边形（第 3 层才会换成动态形状）
  var HIDE_ALL = 'polygon(0 0, 0 0, 0 0)';

  var bottomEl = null;
  var observer = null;
  var rafId = 0;
  var armed = false;

  function bookEl() {
    return document.getElementById('book') || document.querySelector('.book');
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

  /** 把裁剪写回底页（带 !important；值没变就不写，防止观察器自触发死循环）。 */
  function applyHide() {
    if (!bottomEl) { return; }
    var cur = bottomEl.style.getPropertyValue('clip-path');
    if (cur === HIDE_ALL) { return; }
    bottomEl.style.setProperty('clip-path', HIDE_ALL, 'important');
    bottomEl.style.setProperty('-webkit-clip-path', HIDE_ALL, 'important');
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
    if (reason) { log('清场：' + reason); }
  }

  function tick() {
    if (!bottomEl) { return; }
    try {
      applyHide();   // 兜底：万一库某帧没写 cssText，rAF 也补一笔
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
      applyHide();
      // 帧内强制：库每帧 cssText 覆写底页 ⇒ 观察器立即补回裁剪（微任务、先于绘制）
      observer = new MutationObserver(function () {
        try { applyHide(); } catch (e) { /* 忽略 */ }
      });
      observer.observe(bottomEl, { attributes: true, attributeFilter: ['style'] });
      log('底页挂上隐藏（z ' + parseZ(bottomEl) + '）');
      rafId = requestAnimationFrame(tick);
    } catch (e) {
      release('异常');
    }
  }

  function onStateChange(state) {
    try {
      var turning = state !== 'read';
      if (turning) {
        var b = bookEl();
        if (!b || b.getAttribute('data-layout') !== 'landscape') { return; }
        // 只在翻动开始瞬间读 data-edge：翻动期间该属性会被改成 inside，
        // 不能现查；已经挂上就不重复挂。
        var edge = b.getAttribute('data-edge');
        if ((edge === 'front' || edge === 'back') && !armed) {
          armed = true;
          requestAnimationFrame(gate);
        }
      } else {
        release('翻动结束');
      }
    } catch (e) { /* 忽略 */ }
  }

  function arm() {
    try {
      var w = window;
      if (w.__pf && w.__pf.on) {
        w.__pf.on('changeState', function (ev) { onStateChange(ev && ev.data); });
        w.__flipgateF1 = true;   // 供 CDP 验证方案 F 第 1 层是否已加载
        log('已挂上 changeState（方案 F 第 1 层）');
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
