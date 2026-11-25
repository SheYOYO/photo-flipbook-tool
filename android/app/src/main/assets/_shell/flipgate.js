/* ============================================================================
 * 翻封面/封底时的「下一页抢跑」裁剪（flipgate.js）—— 方案 F 分层重构
 * ============================================================================
 *
 * 【第 1 层】翻动期间整藏底页（已真机验证机制生效，但后半程该露出的
 *   照片页也被藏掉，用户反馈"翻页时图片无法正常显示"）——保留其机制。
 *
 * 【第 2 层 · 本文件当前实现】按翻动页真实角度做渐进露出：
 *   · 翻动页角度 θ 直接解析自库每帧写给翻动页元素的 transform rotateY()
 *     （就是库渲染用的同一个数，零猜测）；
 *   · 前半程（|θ| ≥ 90°，翻动页还在本侧、投影宽度 = W·|cosθ|）：
 *     底页只露出外侧条带，条宽 = W·(1-|cosθ|)，随翻动从 0 渐宽到整页；
 *   · 后半程（|θ| < 90°，翻动页已翻到对侧）：底页整页放行（物理上已完全露出）。
 *   两个分支在 |θ|=90° 处都等于整页，无缝衔接，没有"整块弹出"；
 *   · 翻封面（front）条带从外缘向书脊生长；翻封底（back）镜像，从书脊向外缘生长。
 *
 * 【第 3 层 · 后续可选】拐角拖拽的对角折线（库 getBottomClipArea 的多边形），
 *   在第 2 层验证通过后再决定是否叠加。
 *
 * 机制（第 1 层已验证有效，沿用）：
 *   库每帧用 style.cssText 整体覆写底页（写死 clip-path:none），
 *   MutationObserver 盯住底页 style 属性，库一写完（微任务、先于绘制）
 *   立即把裁剪写回（带 !important），与帧序无关。
 *
 * 前几版的教训（不重走）：
 *   · 方案 A：visibility 二值门控，放行瞬间整块弹出；
 *   · 方案 B：自算角度裁剪，跟踪错了 z15 元素且后半程反向收缩；
 *   · 方案 D+E：库多边形 + 帧内强制，真机效果变差；
 *   · 兜底超时会在长拖拽中途杀掉裁剪，已删；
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

  var bottomEl = null;
  var observer = null;
  var rafId = 0;
  var armed = false;
  var armedEdge = null;   // 翻动开始瞬间的 data-edge（翻动期间属性会被改，不能现查）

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

  /** 从元素 cssText 里解析库写下的 rotateY 角度（度）；找不到返回 null。 */
  function parseRotateY(el) {
    var st = el.getAttribute('style') || '';
    var k = st.indexOf('rotateY(');
    if (k < 0) { return null; }
    var rest = st.substring(k + 8);
    var end = rest.indexOf('deg');
    if (end < 0) { return null; }
    var v = parseFloat(rest.substring(0, end));
    return isFinite(v) ? v : null;
  }

  /**
   * 找到翻动页元素：
   *   · front（翻封面，direction 0）：翻动页 rotateY ∈ [0,180]；
   *   · back（翻封底，direction 1）：翻动页 rotateY ∈ [-180,0]；
   *   另一个 z15 是封面/封底本体，角度区间相反。
   */
  function findFlippingEl() {
    var vis = visibleItems();
    var z15 = [];
    for (var i = 0; i < vis.length; i++) {
      if (parseZ(vis[i]) === 15) { z15.push(vis[i]); }
    }
    for (var j = 0; j < z15.length; j++) {
      var th = parseRotateY(z15[j]);
      if (th === null) { continue; }
      if (armedEdge === 'back') {
        if (th <= 0 && th >= -180) { return z15[j]; }
      } else {
        if (th >= 0 && th <= 180) { return z15[j]; }
      }
    }
    return null;
  }

  /**
   * 计算底页该露出的条带多边形（底页元素局部坐标）。
   * 找不到翻动页时返回 HIDE_ALL（宁可藏起，绝不放整块）。
   */
  function stripPolygon() {
    if (!bottomEl) { return null; }
    var fl = findFlippingEl();
    if (!fl) { return null; }
    var th = parseRotateY(fl);
    if (th === null) { return null; }
    var abs = Math.abs(th);
    var r = bottomEl.getBoundingClientRect();
    var W = r.width;
    var H = r.height;
    if (!(W > 0 && H > 0)) { return null; }
    // 后半程：翻动页已翻到对侧，底页物理上完全露出 → 整页放行
    if (abs < 90) { return 'none'; }
    var c = Math.abs(Math.cos(th * Math.PI / 180));
    var x = W * c;   // 前半程：翻动页投影边界（未露出部分宽度）
    var pts;
    if (armedEdge === 'back') {
      // 翻封底：条带从书脊向外缘生长（局部 x 从 0 到 W·(1-c)）
      var w1 = W * (1 - c);
      pts = [0, 0, w1, 0, w1, H, 0, H];
    } else {
      // 翻封面：条带从外缘向书脊生长（局部 x 从 W·c 到 W）
      pts = [x, 0, W, 0, W, H, x, H];
    }
    return 'polygon(' + pts[0] + 'px ' + pts[1] + 'px, ' + pts[2] + 'px ' + pts[3] + 'px, ' +
      pts[4] + 'px ' + pts[5] + 'px, ' + pts[6] + 'px ' + pts[7] + 'px)';
  }

  /** 把裁剪写回底页（带 !important；值没变就不写，防止观察器自触发死循环）。 */
  function applyStrip() {
    if (!bottomEl) { return; }
    var poly = stripPolygon();
    if (poly === null) { poly = 'polygon(0 0, 0 0, 0 0)'; }   // 兜底：算不出就整藏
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
    armedEdge = null;
    if (rafId) { cancelAnimationFrame(rafId); rafId = 0; }
    if (reason) { log('清场：' + reason); }
  }

  function tick() {
    if (!bottomEl) { return; }
    try {
      applyStrip();   // 兜底：万一库某帧没写 cssText，rAF 也补一笔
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
      applyStrip();
      // 帧内强制：库每帧 cssText 覆写底页 ⇒ 观察器立即补回裁剪（微任务、先于绘制）
      observer = new MutationObserver(function () {
        try { applyStrip(); } catch (e) { /* 忽略 */ }
      });
      observer.observe(bottomEl, { attributes: true, attributeFilter: ['style'] });
      log('底页挂上渐进裁剪（z ' + parseZ(bottomEl) + '，edge=' + armedEdge + '）');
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
          armedEdge = edge;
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
        w.__flipgateF2 = true;   // 供 CDP 验证方案 F 第 2 层是否已加载
        log('已挂上 changeState（方案 F 第 2 层）');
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
