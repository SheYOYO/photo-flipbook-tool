# 封面翻动「米色卡片」提前出现 —— 根因复盘与修复

| 项 | 内容 |
|---|---|
| **状态** | ✅ 已修复并在真机确认（2026-12-01） |
| **版本** | `0.4.0-m4n` / `versionCode 12` |
| **病灶文件** | `android/app/src/main/assets/_shell/layout.js` |
| **关键提交** | `250c5fa`（m4m，反证）、`70c53d3`（m4n，修复） |
| **验证机型** | vivo Z5 · Android 10 · WebView Chrome 83 内核（老内核病机） |

---

## 一、一句话结论

翻封面时那块「和画册摊开一样大、边界清晰、瞬间出现」的浅色矩形，
**不是下一页的内容，也不是翻页库画的，而是壳层给 `.book-rig`（跨页容器）
加的三层 `box-shadow`** —— 它的盒子尺寸恒等于「摊开的两页」，
门控又只判「同屏是否有 2 页」，而翻页库在翻动**第一帧**就把下一跨页两页摆好，
于是掀开封面的一瞬间，书影就绕整个跨页矩形画了一圈。**阴影是纯绘制、不需要解码图片**，
所以它比照片先到。

---

## 二、症状：用户原话与解剖

用户从 2026-11 起反复描述同一个现象（前后十四轮）：

> 「翻封面的时候会有一个矩形，**和画册摊开的大小相同**，直接出现在背景上。」
> 「**图片的展开需要时间，而矩形的出现是瞬间的**。」
> 「边界清晰、**与书本轮廓分离**的浅色平面 / 米色卡片。」
> 「我回忆起一个关键的地方：**当初是在引入背景之后**才出现的这个错误边界。」

把这四句拆成可验证的技术特征：

| 用户的话 | 技术含义 |
|---|---|
| 和画册摊开的大小相同 | 尺寸 = **两页宽 × 一页高**，不是单页、不是图片 |
| 瞬间出现 | 不经过图片解码 / 不需要位图光栅化 ⇒ **纯合成期绘制** |
| 边界清晰、与书本轮廓分离 | 是一个**独立矩形的边**，不是跟随翻动页透视变形的边 |
| 浅色 / 米色 | 底色仍是木桌（浅米 #c9c9c4 系），矩形是被"圈"出来的 |
| 引入背景后才出现 | 背景工程（方案 2 / 方案 4）引入了 `.book-rig` 的投影 |
| 只在翻封面 / 封底时 | 只有**硬页**翻动时，库才会在第一帧就把下一跨页整体摆好 |

> ⚠ 注意「浅色 / 米色」是最容易带偏方向的一条。它的颜色接近纸张，
> 所以历次排查都往「下一页的白纸提前显示了」的方向走 —— 那是错的。

---

## 三、根因

### 3.1 病灶：`layout.js` 的三层 box-shadow

`_shell/layout.js` 的样式段 ③（约第 1083–1092 行，属「方案 2：让照片浮起来」）：

```js
'.room .book-rig,',
'.stage .book-rig {',
'  box-shadow:',
'    0 6px 14px rgb(40 28 14 / 30%),',   /* 近处一层实的：把书从桌面上抬起来 */
'    0 26px 60px rgb(40 28 14 / 22%),',  /* 远处一层散的：环境阴影，给桌面纵深 */
'    0 2px 5px  rgb(40 28 14 / 24%) !important;', /* 接触面紧实暗影 */
'}',
```

旁边还有一条**只按「翻开」门控**的规则（约第 1112–1115 行，`F151`，2026-10-09 加）：

```js
'html:not(.shell-opened) .room .book-rig,',
'html:not(.shell-opened) .stage .book-rig {',
'  box-shadow: none !important;',
'}',
```

也就是说：**只要 `<html>` 上有 `shell-opened`，这三层阴影就立刻全量出现**，
而且没有任何「正在翻动」的概念。

### 3.2 为什么它的盒子恒等于「摊开大小」

`.book-rig` 是翻页库的**宿主容器**，库从它的宽度反推页宽：

- 容器宽 = `min(可用宽, 高 × 1.6)`
- 页宽 = 容器宽 ÷ 2（跨页）
- 库在容器里绝对定位每个 `.stf__item`，页面自己并不改变容器的尺寸

⇒ **`.book-rig` 的 border-box 永远是「两页宽 × 一页高」**，
和"此刻实际露出几页""这一页的图片有没有加载完"**完全无关**。
`box-shadow` 画的是元素的 border-box 外轮廓，所以它画出来必然是一个**完整的跨页矩形**。

这正好解释了用户说的「和画册摊开的大小相同」「边界清晰、与书本轮廓分离」——
它跟当前那一页的翻动姿态没有关系，是容器自己的矩形边。

### 3.3 为什么它「瞬间」出现 —— 门控判据与实际时序错位

门控类是 `shell-opened`，由 `layout.js` 的 `syncOpened()` 维护（约 1251–1319 行），
判据是：

```js
// 同屏能看到的 .art-page 数量 ≥ 2 ⇒ 认为"书已翻开"
```

而翻页库（`vendor/page-flip.browser.js`）的工作方式是：
**翻动开始的第一个 frame，就把「下一跨页」的两页整张摆到跨页位置上**
（`compat.js` 的 `R47` 条有实测记录：两张页面的 rect 分别是 `1..257` 和 `257..523`，
正好是完整的两个半页）。

两条一合：

```
t=0ms    手指按下 / 点击，库开始翻封面
t≈0ms    库把第 2、3 页整张摆到跨页位置  ⇒ 同屏 .art-page 数 = 3（封面 + 两页）
         └─ syncOpened() 下一次采样（≤400ms，实测 MutationObserver 更快）就挂上 shell-opened
t≈0ms    `html:not(.shell-opened)` 那条失效 ⇒ 三层 box-shadow 立刻生效
         └─ box-shadow 在合成期直接绘制，不等任何位图解码 ⇒ **矩形"瞬间"出现**
t=+几十~几百ms  第 2、3 页的 jpg 完成 decode + rasterize ⇒ 照片"随后"才铺满
```

用户看到的就是：**先一个空矩形 → 然后照片填进去**。
「图片的展开需要时间，而矩形的出现是瞬间的」—— 这句话本身就是对
「纯绘制层 vs 需解码层」时间差的准确描述。

### 3.4 为什么看起来是「米色卡片」而不是「一圈黑边」

三层阴影都是**低不透明度的深暖色**（`rgb(40 28 14 / 22%~30%)`），
落在浅米色的木桌上，效果是：

1. 矩形**四边**形成一圈柔和的暗过渡 ⇒ 视觉上"这块区域有边界"；
2. 矩形**内部**仍是木桌底色（浅米），但因为四周被压暗，与外部桌面拉开了对比
   ⇒ 大脑把它读成「一张独立浮在桌上的浅色卡片 / 米色平面」；
3. `0 26px 60px` 这层大扩散影还会在矩形**外围**制造一圈更亮的过渡，
   进一步强化"里面是一块独立的板"的错觉。

所以用户说的「米色卡片」在物理上是：
**木桌底色被一圈书影框成了一个跨页矩形**，而不是某个元素真的被填成了米色。
这也是为什么历次"把下一页变透明 / 整段不渲染下一页"都没有用 —— 那片区域从来不是页面画的。

### 3.5 为什么只有封面 / 封底（硬页）出问题，翻内页正常

封面与封底的 `data-density="hard"`（`books/guide/flipbook.js` 第 23–46 行，
`showCover: true`、`flippingTime: 760`），库对硬页走 `drawHard`，
会在翻动第一帧把下一跨页 `createSpread` 出来；而软页翻动时下一跨页本来就已经在场，
`shell-opened` 早就挂上了，阴影也早就在了 ⇒ **没有"从无到有"的突变**，看不出异常。

---

## 四、为什么前十四轮都没修中

这是本文最重要的一节。下面是**实际试过并被真机否决**的清单，
关键是看清「每一轮关掉的到底是哪一层的阴影」：

| 轮次 / 补丁 | 关掉的是什么 | 真机结果 | 为什么没中 |
|---|---|---|---|
| `R48` | `.book` 的 `filter: drop-shadow(…)` | 无改善 | 书 CSS 自带的投影，不是壳加的那层 |
| `R49` | 库的 `.stf__hardShadow` / `.stf__hardInnerShadow` | 无改善 | 硬页翻动的**页内**阴影 |
| `R49b` | `.art-page` 的 `--ink` 底色 → 透明 | 无改善（还导致图片不显示） | 页面底色，不是容器阴影 |
| `R50` | 书脊两侧伪元素渐变 | 无改善 | 书缝暗边，颜色是深的、位置在中间 |
| `R54` | `.room/.stage` 的 `radial-gradient` 舞台暗角 | 无改善 | 整屏暗角，不是矩形边 |
| 方案 A/B/D/E/F1/F2/F3 | 翻动期间门控 / 整藏底页 / 外侧条带 | 「效果变差」「图片无法正常显示」 | 都在跟**页面**较劲，病灶在容器 |
| `m4k`（vc9） | 把上面 8 层做成 8 个**运行期开关** | 「全开全关都没有效果」 | 8 层里**没有一层**是 `.book-rig` 的 box-shadow |
| `m4l`（vc10） | 关掉木桌纹理（`.room/body` 背景压平） | 无改善 | 只改了**底色**，没改"框住底色的那圈阴影" |

**m4k 的失败是最有信息量的一次**：它证明"已经找到的那 8 层"全都不是，
所以病灶必然在一个**从未被任何开关覆盖过**的层上。

**m4m 的转折**：把壳砍到与电脑端 `preview.html` 一致（只挂 `cqwfix.js` + `compat.js`，
**摘掉整个 `layout.js`**）⇒ 用户实测「**实测没有了**」。
`layout.js` 里注入的视觉层逐条清点：

- `.room/.stage` 的 `radial-gradient` 暗角 → R54 已验过，排除；
- `.art-page.photo .plate::after` 的云斑 / 内侧暗角 → 在**页面内部**，被 `overflow:hidden` 裁住，形状不可能是一个跨页矩形，排除；
- `#bar-toggle` / `#shelf-back` 的 `backdrop-filter: blur(4px)` → 只作用在两个 fixed 小按钮上，不在书的祖先链，排除；
- `.room/.stage` 的 `background` 木纹 → m4l 已验过，排除；
- **`.book-rig` 的三层 `box-shadow`** → ✅ **命中：唯一一个「尺寸 = 跨页矩形 + 纯绘制 + 只在 `shell-opened` 后出现 + 从未被任何开关覆盖」的层。**

---

## 五、修复（`0.4.0-m4n`）

原则：**只关"外层书影"，不动图片、不动页面、不动书**（项目红线）。

### 5.1 CSS：翻动中把书影压成 none，落定后柔和淡回

`_shell/layout.js`，紧跟在上面 ③ 与 `F151` 两条之后：

```js
'html.shell-flipping .room .book-rig,',
'html.shell-flipping .stage .book-rig {',
'  box-shadow: none !important;',
'}',
'@media (prefers-reduced-motion: no-preference) {',
'  .room .book-rig, .stage .book-rig { transition: box-shadow 220ms ease; }',
'}'
```

- 选择器特异性 **高于** `html:not(.shell-opened) …`（多一个类），
  两条都带 `!important` ⇒ 翻动中稳赢，不需要改原规则一个字符；
- `transition` 让"落定后阴影回来"是 220ms 淡入，不是硬闪；
- 用 `prefers-reduced-motion: no-preference` 包住，尊重系统的"减少动态"设置。

### 5.2 JS：翻动期间给 `<html>` 挂 `shell-flipping`

`layout.js` 的 `watchOpened()` 之后新增（约 1349–1388 行）：

```js
var flipQuietN = 0;

function isCoverFlipping() {
  try {
    var book = document.getElementById('book');
    if (!book) { return false; }
    var arts = book.querySelectorAll('article');
    if (!arts.length) { return false; }
    var a = arts[0].getAttribute('style') || '';
    var b = arts[arts.length - 1].getAttribute('style') || '';
    return a.indexOf('rotateY') >= 0 || b.indexOf('rotateY') >= 0;
  } catch (e) { return false; }
}

function syncFlipping() {
  try {
    var root = document.documentElement;
    if (isCoverFlipping()) {
      flipQuietN = 0;
      if (!root.classList.contains('shell-flipping')) {
        root.classList.add('shell-flipping');
      }
    } else if (root.classList.contains('shell-flipping')) {
      flipQuietN++;
      if (flipQuietN >= 2) {
        root.classList.remove('shell-flipping');
        flipQuietN = 0;
      }
    }
  } catch (e) { /* 忽略，不影响看书 */ }
}
setInterval(syncFlipping, 60);
```

判据的设计理由：

- **封面 / 封底是硬页**，库每帧往它们的 `style` 里写 `transform: … rotateY(Ndeg)`
  （`drawHard`）；静止态走 `simpleDraw`，**不带 `rotateY`** ⇒ 不会误判；
- 只读 `arts[0]` 和 `arts[arts.length - 1]` 两个元素的 `style` 字符串，
  一次采样两次字符串查找，开销可忽略；
- **60ms 轮询**：760ms 的翻页约 12 次采样，足够在**第 2 帧**挂上标记；
  与 `compat.js` 里 `isFlipping` 的轮询同频，同一台机器实测扛得住；
- **摘标记要连续 2 次（120ms）判定"不在翻动"**，避开库收尾那一两帧的抖动；
- 翻**内页**时首 / 末页不变 ⇒ 不触发 ⇒ **内页翻动的投影一个字都不动**（无回归面）。

### 5.3 时序对照（修复后）

```
t=0ms     开始翻封面
t=0~60ms  syncFlipping 采样到首/末页 style 含 rotateY
          ⇒ <html> 挂上 shell-flipping
          ⇒ `.book-rig` box-shadow: none  ⇒ **没有矩形**
t=760ms   翻动结束，库清掉 rotateY
t≈820ms   连续 2 次判定"不在翻动" ⇒ 摘掉 shell-flipping
          ⇒ 阴影以 220ms 淡入回到静止翻开态
```

---

## 六、验证

### 6.1 反证（`0.4.0-m4m` / vc11）

壳砍到与电脑端一致，**只摘掉 `layout.js`**：

- 用户真机实测：**「实测没有了」**（卡片消失）；
- 混淆变量：该版同时失去木桌、控制条、手势、音效，书尺寸也可能不同 ⇒
  只能证明"病灶在 `layout.js` 注入的视觉层里"，不能直接定位到具体某一条。

### 6.2 正证（`0.4.0-m4n` / vc12）

- 保留 `layout.js`（几何、木桌、控制条全部照旧），**只关翻动中的书影**；
- 用户真机实测：**「成功了」**；
- 对照关系干净：m4m 与 m4n 的唯一差别是「书影在翻动中是否出现」，
  而 m4n 还额外恢复了 `gesture/speed/sfx` 等完整功能，仍然没有卡片。

### 6.3 观感代价

| 时刻 | 修复前 | 修复后 |
|---|---|---|
| 静止未翻开（只看封面） | 无书影（`F151` 门控） | 无书影（不变） |
| 翻动中 | ❌ 三层书影绕跨页矩形 | ✅ 无书影 |
| 翻开静止 | 有三层书影 | 有三层书影（**晚约 120ms，220ms 淡入**） |

唯一代价：书翻开后，桌面上的投影比原来晚约 0.12 秒出现，且是柔和淡入。
用户判定这个代价可以接受。

---

## 七、版本与回溯

- **基线**：`v0.21-android`（`0.4.0-r56` / `versionCode 1`），tag `v0.21-android`
- **修复版**：`0.4.0-m4n` / `versionCode 12`，tag `v0.22-android`
- **关键提交**：
  - `250c5fa` — m4m 桌面对齐（反证，可单独 checkout 复现"无卡片但功能缺失"）
  - `70c53d3` — m4n 根因修复（本次）
- **回退方式**：
  ```bash
  git checkout v0.21-android     # 回到官方基线
  git checkout 250c5fa           # 回到"摘掉 layout.js"的反证态
  git revert 70c53d3             # 只撤掉本次修复
  ```

---

## 八、复测清单（下次动壳层前必看）

1. 装 `0.4.0-m4n`（vc12）或更新版本；
2. 进任意画册，**只翻封面**（从封面翻到第 2/3 页）：
   - 期望：翻动全程**没有任何跨页大小的矩形 / 卡片 / 浅色平面**；
   - 期望：照片是"跟着翻动姿态长出来"的，不是先有边再有图；
3. 翻到内页后再翻：书影应始终在场，不得闪断；
4. 翻到最后一页再翻封底：同 2；
5. 停在第 2/3 页静止 1 秒：书影应已淡淡回到书下（约 0.2s 淡入）；
6. 若又出现矩形，先跑这条判断病灶是否复活：
   ```js
   // 在 WebView 里（需开 devtools）
   document.querySelector('.book-rig') && getComputedStyle(document.querySelector('.book-rig')).boxShadow
   document.documentElement.classList.contains('shell-flipping')
   ```
   翻动瞬间若 `shell-flipping` 没挂上、而 `boxShadow` 不为 `none` ⇒
   是 `isCoverFlipping()` 的判据失效（例如库改了 `transform` 的写法），
   而不是 CSS 层的问题。

---

## 九、经验教训

1. **先做减法，再做二分。**
   `m4m`（把整组补丁摘掉）用一次装机就把范围从"整个渲染栈"压缩到"`layout.js` 注入的视觉层"，
   比 `m4k` 的 8 层开关快得多。开关法只有在"候选集已经正确"时才有用。

2. **"阴影"不是一个东西，要按元素逐个清点。**
   同一本书上共存着至少 6 处视觉阴影：`.book` 的 `filter: drop-shadow`、
   库的 `hardShadow` / `hardInnerShadow`、书脊伪元素、
   舞台 `radial-gradient`、**`.book-rig` 的 `box-shadow`**、照片内侧云斑。
   历次修复关掉的是前五个，唯独漏了第六个。

3. **门控的判据要和"用户能看见什么"对齐，而不是和"DOM 里有什么"对齐。**
   `syncOpened()` 用"同屏 ≥2 个 `.art-page`"作判据，但库在翻动第一帧就已经满足它
   ⇒ 门控在时间上是"提前"的。凡是"翻动中不应该出现"的装饰，都应该有独立的
   flipping 状态，而不是复用"已翻开"状态。

4. **纯绘制层与需解码层之间有可感知的时间差。**
   `box-shadow` / `background-color` / 伪元素渐变都是合成期直接画；
   照片要 decode + rasterize。任何"翻动中才出现"的纯绘制装饰，
   都会以"先出现一个空壳"的形式暴露出来。

5. **不要把没定位的现象写成"物理本质"。**
   `KNOWN_ISSUES.md` 曾把这条写成「翻页的物理本质，不是渲染 bug」——
   这是错的：它是一条确实存在于壳层代码里的 `box-shadow`。
   归因为"本质"会让后续所有排查提前收工。**没找到那一行代码之前，就不算结论。**

---

## 十、遗留与边界

- 本次只处理**封面 / 封底（硬页）翻动**；内页翻动不触发 `shell-flipping`，
  书影保持不变（内页本来就没有"从无到有"的突变）。
- 修复完全落在壳层 `_shell/layout.js`，**书的 HTML / CSS / JS 一个字节没改**。
- 若将来把书升级到新版 `page-flip`，需复核 `drawHard` 是否仍用 `rotateY`
  写硬页的 `style`；若改成了 matrix3d，`isCoverFlipping()` 的判据要同步调整
  （此时翻动不会挂标记，书影会回到"翻动中仍出现"的旧行为 —— 属于可见回归，
  但不会影响图片显示）。
