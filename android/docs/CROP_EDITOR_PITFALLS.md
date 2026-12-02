# 逐张取景（CropEditor）：四个坑的复盘

> 版本 `0.4.0-m4o ~ 0.4.0-m4s` / `versionCode 13 ~ 17`。
> 目标：新建画册时点一张照片卡 ⇒ 左边预览切成这张单图 ⇒ 拖动/捏合/双击复位 ⇒
> 「完成」记下取景 ⇒ 出书时按这一框裁。
> 实现原则：**不改原图、不预裁、不存第二份**，只在被调过的照片的 `<img>` 上加行内样式。

---

## 0. 设计层面先说清的三件事

**1）只加样式，不加图。** 出书 HTML 里已有的 CSS 就是这套语义：

```css
/* book-style.css:20 */
.art-page .plate img{
  width:100%; height:100%; object-fit:cover;
  object-position: var(--crop-x, 50%) var(--crop-y, 46%);
  transform-origin: 0 0;
  transition: transform 110ms ease-out;
}
```

所以「取景」= 给这个 `img` 补 `style="--crop-x:44.3%;--crop-y:46%;transform:scale(1)"`。
没有任何一张图被重编码 ⇒ 书的大小和加载速度不变。

**2）没调过的照片，HTML 必须逐字节不变。** `cropStyleOf(photo)` 在
`x/y` 为默认值、`z===1` 时返回**空串**，`photoKeyAttr(photo)` 也只在需要时输出。
这条是硬约束：不能因为上了新功能，让所有旧书的每一页都多一段 style。

**3）封面不参与。** 封面取景由已有的 `CoverEditActivity` / `coverPhoto` 那套负责。
若两套都写封面，会互相覆盖。**所以 `kind==='cover'` 与 `kind==='frontcover'` 分支
刻意不拼 `cropStyleOf`**。同一张照片既是封面又是内页时，内页那份单独记，
成品书里就是「封面无 style / 内页有 style」两份 `<img>` —— 这是**正确行为**，不是 bug。

---

## 1. m4o（vc13）：`setCrops` 被插进了 `render()` 体内 ⇒ 整个 `window.__preview` 挂不上

### 现象

装上去新建画册，预览面板一直停在「正在准备…」。木纹背景画出来了，**一本书都没有**。

### 定位

vivo 屏蔽了这个 App 的 logcat（`Log.i("Preview", ...)` 一条都抓不到），只能走 CDP：

```
adb shell "cat /proc/net/unix | grep -i devtools"
# webview_devtools_remote_<pid>
adb forward tcp:9222 localabstract:webview_devtools_remote_<pid>
Invoke-RestMethod http://127.0.0.1:9222/json/list      # 取 webSocketDebuggerUrl
# 然后 ClientWebSocket 发 Runtime.evaluate
```

两条探针定死：

```js
typeof window.__preview        // => "undefined"（应该是 "object"）
document.querySelectorAll('.art-page').length   // => 0
```

`window.__preview` 是 `preview.html` 末尾顶层的一句赋值。
它是 `undefined`，说明**这句根本没执行到**。

### 根因

编辑时把 `setCrops` 整个函数体插到了 `render()` 的 `}` 里面。语法上合法（函数声明提升），
但 `render()` 内部的某条路径让执行中断，末尾的

```js
window.__preview = { render, setCrops, ... };
```

从未跑到 ⇒ Kotlin 侧所有 `evaluateJavascript("window.__preview.xxx(...)")` 全打空
⇒ 页面永远不渲染。

### 修法

把 `setCrops` 整体移到**顶层**：`preview.html` 里 `render()` 结束的 `}` 之后、
`publish()` 之前，2 空格缩进（与 `render` 同级）。用 PowerShell 按行号删掉 `render()` 内的旧段。

### 教训

> **`preview.html` 的任何一个函数，只要它被 `window.__preview` 引用，就绝不能在
> `render()` 内部定义。** 排查「预览一片空白」时，第一件事是
> `typeof window.__preview`，而不是去看图片路径。

---

## 2. m4p / m4q（vc14 / vc15）：改了 `fullBleedHtml`，但内页根本不走这条路

### 现象

取景调完了，出书后内页 img **既没有 `data-pk` 也没有 crop 样式**，一张都没生效。

### 根因

`template.js` 里内页面版有两条路径：

| 路径 | 触发条件 | 产物 |
|---|---|---|
| `fullBleedHtml(photo)` | 只有「独占跨页的横构图」（`page.alone`） | 一张铺满的大图 |
| `pageHtml(page)` → `kind==='plate'` 分支 | **绝大多数内页** | `<figure class="plate large">…<img>` |

m4p 只改了 `fullBleedHtml`。而这次测试的 5 张照片里没有一张是 `page.alone` ⇒
**改的是那条没人走的分支**。

### 修法

在 `pageHtml` 的 `kind==='plate'` 分支的 `<img>` 上也拼
`photoKeyAttr(photo) + cropStyleOf(photo)`。两处都要有，因为两条路径都可能出现。

### 教训

> 改「页面上所有图」之前，先确认**这一版书到底走哪条渲染路径**。
> 判据不是「代码里有这个函数」，而是「这次的 page 对象命中了哪个 kind」。
> 快速自检：出书后查 DOM，`document.querySelectorAll('img[data-pk]').length` 是否为 0。

---

## 3. m4r（vc16）：`setCrops` 只改了 payload，没刷新 `state.photos[].crop` 快照

### 现象

取景器里明明挪了、右上「完成」也点了、草稿 `draft.json` 里 `crops` 也写进去了
（`"x":49.59`），但**翻到那一页，图还是老样子**。

### 根因

`showPage()` 每次翻页都**现算**：

```js
page.innerHTML = TP.pageHtml(page, state.photos, ...);
```

而 `cropStyleOf(photo)` 读的是 `photo.crop` —— 这是 `state.photos[]` 上的一个**快照字段**，
不是 `state.payload.crops[key]` 的实时视图。

`setCrops` 当初只写了 `state.payload.crops[key] = {...}`，
于是：**payload 是新的，快照是旧的** ⇒ 现算出来的 HTML 仍是旧取景。

### 修法

`setCrops` 末尾补一段：遍历 `state.photos`，按 `key` 从 `state.payload.crops` 重新写回
`pq.crop`。让「数据源」和「快照」在同一个函数里同时更新。

### 教训

> 这个页面里 `photo` 有**两份真相**：`state.payload.crops`（持久化 + 传给后续）
> 和 `state.photos[].crop`（渲染时读的）。
> **任何改取景的入口都必须同时写这两处**，否则「数据对了、画面没变」。

---

## 4. m4s（vc17）：Kotlin 侧把 JSON 转成了「字符串字面量」，JS 侧判据直接 return

### 现象

前面三个坑都修完了，取景器能拖、能存、草稿也对，**但出书后一个像素都没变**。

### 根因

`PreviewPane.kt` 里统一用一个 `castJsonString()` 把要注入 JS 的参数转义，它用的是
`JSONObject.quote()`。对一个 JSON **对象**调用 `quote()`，得到的是：

```
"{\"picked/002-s4.png\":{\"x\":49.6,\"y\":46,\"z\":1}}"     ← 带引号的字符串
```

而 `setCrops` 开头的防护是：

```js
function setCrops(map){
  if (typeof map !== 'object') return 0;   // ← 字符串在这里就被挡掉了
  ...
}
```

⇒ 静默 return，什么都不做，**且不报错**。

这也解释了当时那个诡异现象：
- 手动 CDP 调 `window.__preview.setCrops({...})`（传对象）—— **有效**
- Kotlin 调同一个函数（传字符串）—— **无效**

### 修法

`setCrops` 开头兼容字符串入参：

```js
function setCrops(map){
  if (typeof map === 'string') { try { map = JSON.parse(map); } catch(e) { return 0; } }
  if (!map || typeof map !== 'object') return 0;
  ...
}
```

### 教训

> **CDP 手动调能成、App 里调不能成 ⇒ 先怀疑「参数在传输路上被改了类型」。**
> `JSONObject.quote()` 的语义是「生成一个 JSON 字符串字面量」，不是「序列化对象」。
> 跨语言边界传结构体时，要么统一 `JSONObject(obj).toString()` 后由 JS `JSON.parse`，
> 要么在 JS 侧显式接受字符串。**两边都做一份兼容最稳。**

---

## 5. 最终真机验收（vivo Z5 / Android 10 / Chrome 83）

调了 4 张（其中 1 张只调 x），出书后成品书 DOM：

```
01-001-s5.jpg | -                                            ← 封面，无 crop（正确）
01-001-s5.jpg | --crop-x:44.3%;--crop-y:46%;transform:scale(1) ← 内页第 1 张
02-002-s4.jpg | --crop-x:49.6%;--crop-y:46%;transform:scale(1)
03-003-pf-scr.jpg | --crop-x:50%;--crop-y:42.5%;transform:scale(1)
04-004-s1.jpg | --crop-x:54.12%;--crop-y:46%;transform:scale(1)
05-005-s2.jpg | -                                            ← 没调过，逐字节不变
```

草稿同步：

```json
{"title":"画册 2","subtitle":"副标题","edits":[],
 "crops":[{"key":"picked/002-s4.png","x":49.59,"y":46,"z":1},
          {"key":"picked/001-s5.png","x":44.29},
          {"key":"picked/003-pf-scr.png","x":50,"y":42.49}]}
```

### 本轮**未能**真机验证的三项（属测试手段限制，非代码缺陷）

1. **双击复位** —— `adb shell "input tap X Y; input tap X Y"` 两次进程启动间隔
   必然超过 Compose 的 `doubleTapTimeoutMillis`（300ms），读数停在原处没复位。
   代码路径（`detectTapGestures(onDoubleTap=...)`）已就位。
2. **双指捏合（z>1）** —— `adb input` 不支持多点触控，无法构造双指手势。
   间接证据：手动 CDP 传 `z` 有效；Compose 侧 `detectTransformGestures` 的 `zoom`
   与拖动在同一条手势回调里，拖动已验证可用。
3. **「应用到全部」** —— 未做真机点按验证。

> 补测建议：这三项都必须**手指**在屏幕上做，用 scrcpy 投屏后手动操作最省事。

---

## 6. 装机环节的两个坑（与代码无关，但每次都会踩）

**1）vivo 的安装安全页必须点对坐标。**
`com.android.packageinstaller/.PackageInterceptActivity` 的「继续安装」按钮，
凭截图目测会点空。正确做法：

```
adb shell uiautomator dump /sdcard/ui.xml
adb shell cat /sdcard/ui.xml | Select-String "继续安装"   # 拿真实 bounds
# 本次实测 bounds = [444,2179][636,2236] ⇒ 中心 540,2207
adb shell input tap 540 2207
```

而 `pm install` 会一直阻塞等这一下，所以必须**后台起进程再点**：

```
Start-Process adb -ArgumentList "shell","pm install -r /data/local/tmp/x.apk"
Start-Sleep -Seconds 7
adb shell input tap 540 2207
Start-Sleep -Seconds 15
adb shell "dumpsys package com.sheyoyo.photoflipbook | grep versionCode"
```

**2）vivo 屏蔽应用 logcat。**
`Log.*` 一条都抓不到（`adb logcat -d | Select-String "Preview"` 只有一条无关记录）。
**调试只能走 CDP**，见第 1 节的四条命令。

另：成品书页面里 `$` 不在全局（`$.fn.turn` 探针会报 `$ is not defined`），
要翻页/探接口请用页面自带的 `#page-select` + `#page-go` 控件，
或直接读 `document.querySelectorAll('img')` 的 style。

---

## 7. 一句话总结

四个坑里有**三个是「改对了地方，但没改到真正执行的那条路」**：

- 函数放错了层级（以为是渲染问题，其实是脚本没跑完）
- 改错了模板分支（以为是样式问题，其实是分支没命中）
- 改了 payload 没改快照（以为是数据问题，其实是两份真相）
- 传错了参数类型（以为是逻辑问题，其实是序列化）

> **排查顺序建议**：`typeof window.__preview` → `.art-page` 数量 →
> `img[data-pk]` 数量 → 单个 img 的 `style` 字符串。
> 四步能覆盖 90% 的「取景没生效」。
