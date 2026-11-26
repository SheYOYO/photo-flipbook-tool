/* ============================================================================
 * 分层调试开关（debug.js）—— 方案 F 分层测试
 * ----------------------------------------------------------------------------
 * 把「封面/封底翻动」相关的壳补丁拆成 8 层，每层一个开关，真机上可逐个开合：
 *   L1 l47   书随翻动滑位   R47 书盒与翻动同步滑到摊开位
 *   L2 l48   翻动关书影     R48 翻动期间关掉书盒 drop-shadow
 *   L3 l49   关硬页阴影     R49 翻动期间关掉库的硬页两层阴影
 *   L4 l50   关书脊边线     R50 翻动期间书脊两侧伪元素淡出
 *   L5 l54   关舞台暗角     R54 翻动期间关掉 stage/room 径向暗角
 *   L6 l49b  照片底色透明   R49b 照片页元素底色改透明
 *   L7 warm  图片预热       R72 翻页前预解码照片（需重载生效）
 *   L8 gate  底页门控       方案F第3层：翻动前半程整藏底页（需重载生效）
 *
 * 开关状态存 localStorage（跨页/重启保留）；默认全关 = 原始 bug 状态。
 * 面板：左上角「层」按钮，点开是 8 个复选框 + 全部开/全关。
 * CSS 型层（L1~L6）通过 <html> 上的 data-lg-* 标记即时生效；
 * JS 型层（L7/L8）由 compat.js / flipgate.js 在加载时读 window.__lg 决定是否运行。
 * ==========================================================================*/
(function () {
  'use strict';

  var LAYERS = [
    { k: 'l47',  t: '书随翻动滑位' },
    { k: 'l48',  t: '翻动关书影' },
    { k: 'l49',  t: '关硬页阴影' },
    { k: 'l50',  t: '关书脊边线' },
    { k: 'l54',  t: '关舞台暗角' },
    { k: 'l49b', t: '照片底色透明' },
    { k: 'warm', t: '图片预热(重载)' },
    { k: 'gate', t: '底页门控(重载)' },
    { k: 'l9',   t: '关木桌纹理' }
  ];
  var NEED_RELOAD = { warm: true, gate: true };
  // 需要默认开启的层：l9（本版实验——去除书桌背景）。其余默认全关 = 原始 bug 状态。
  var DEFAULT_ON = { l9: true };
  var KEY = 'flipgate-layers-v1';

  function readSaved() {
    try {
      var s = localStorage.getItem(KEY);
      if (!s) { return null; }
      var o = JSON.parse(s);
      return (o && typeof o === 'object') ? o : null;
    } catch (e) { return null; }
  }
  function writeSaved(st) {
    try { localStorage.setItem(KEY, JSON.stringify(st)); } catch (e) { }
  }

  var saved = readSaved();
  var state = {};
  for (var i = 0; i < LAYERS.length; i++) {
    var k = LAYERS[i].k;
    state[k] = (k in DEFAULT_ON) ? DEFAULT_ON[k] : !!(saved && saved[k]);
  }

  // 对外暴露：compat.js / flipgate.js 读它
  window.__lg = state;

  function applyFlags() {
    var h = document.documentElement;
    for (var j = 0; j < LAYERS.length; j++) {
      var k2 = LAYERS[j].k;
      if (state[k2]) { h.setAttribute('data-lg-' + k2, 'on'); }
      else { h.removeAttribute('data-lg-' + k2); }
    }
  }
  applyFlags();

  // L9 关木桌纹理：把 layout.js 注入的 html/body 五层木纹背景压成纯平灰色。
  // 目的是验证「米色卡片」是不是木桌纹理/渐变造成的（佘先生：去除书桌背景试试）。
  (function deskKillStyle() {
    var st = document.createElement('style');
    st.id = 'lg-desk-kill';
    st.textContent = [
      'html[data-lg-l9="on"],',
      'html[data-lg-l9="on"] body {',
      '  background: #c9c9c4 !important;',
      '  background-blend-mode: normal !important;',
      '}'
    ].join('\n');
    (document.head || document.documentElement).appendChild(st);
  })();

  function buildPanel() {
    var btn = document.createElement('div');
    btn.id = 'lg-btn';
    btn.textContent = '层';
    btn.style.cssText = 'position:fixed;left:6px;top:44px;z-index:99999;background:rgba(20,24,18,.85);color:#fff;'
      + 'font:700 11px/1 sans-serif;padding:4px 7px;border-radius:6px;letter-spacing:1px;';

    var box = document.createElement('div');
    box.id = 'lg-box';
    box.style.cssText = 'position:fixed;left:6px;top:70px;z-index:99999;display:none;background:rgba(20,24,18,.92);color:#fff;'
      + 'font:12px/1.6 sans-serif;padding:8px;border-radius:8px;width:150px;';

    var html = '';
    for (var i2 = 0; i2 < LAYERS.length; i2++) {
      var L = LAYERS[i2];
      html += '<label style="display:flex;align-items:center;gap:5px;margin:2px 0;">'
        + '<input type="checkbox" data-k="' + L.k + '"' + (state[L.k] ? ' checked' : '') + '>'
        + '<span>' + L.t + '</span></label>';
    }
    html += '<div style="margin-top:6px;display:flex;gap:5px;">'
      + '<button data-act="all" style="flex:1;background:#4a6;color:#fff;border:0;border-radius:4px;padding:3px 0;">全部开</button>'
      + '<button data-act="none" style="flex:1;background:#a44;color:#fff;border:0;border-radius:4px;padding:3px 0;">全关</button></div>';
    box.innerHTML = html;

    document.body.appendChild(btn);
    document.body.appendChild(box);

    btn.addEventListener('click', function () {
      box.style.display = (box.style.display === 'none') ? 'block' : 'none';
    });
    box.addEventListener('change', function (ev) {
      var t = ev.target;
      if (t.tagName !== 'INPUT') { return; }
      var k = t.getAttribute('data-k');
      state[k] = t.checked;
      writeSaved(state);
      if (NEED_RELOAD[k]) {
        location.reload();
        return;
      }
      applyFlags();
    });
    box.addEventListener('click', function (ev) {
      var t = ev.target;
      if (t.tagName !== 'BUTTON') { return; }
      var act = t.getAttribute('data-act');
      for (var i3 = 0; i3 < LAYERS.length; i3++) { state[LAYERS[i3].k] = (act === 'all'); }
      writeSaved(state);
      location.reload();   // 有需重载的层，统一重载最稳
    });
  }

  if (document.body) { buildPanel(); }
  else { document.addEventListener('DOMContentLoaded', buildPanel); }
})();
