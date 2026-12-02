package com.sheyoyo.photoflipbook

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.gestures.detectTransformGestures
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.MutableState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.FilterQuality
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.delay
import kotlin.math.max
import kotlin.math.roundToInt

/**
 * ★★★ m4o 建立 / **m4t 重做绘制与状态流**（2026-12-02）：单张取景器。
 *
 * 佘先生的原始需求：「新建画册时每张图只能显示一部分，人物常被截断、不突出；
 * 希望点一张照片 → 预览面板出现单独这一张 → 直接在图上放大缩小、挪动，把主体放到中间。」
 *
 * m4t 他给的反馈：**「图片在预览里操作卡顿，显示不清楚」**，要求对标成熟修图 App 的手感。
 * 拆成两条独立的病，分别治：
 *
 * ── 病一：显示不清楚（分辨率根本没上来）────────────────────────────
 *   不是这一层的问题，是 `Thumbs` 的缓存键不含分辨率 —— 取景器 `peek` 命中的是
 *   照片格那张 **200px** 小图，1400 档压根没解。详见 `Thumbs.kt` 里 `smallCache` 的注释。
 *   这一层配套做了两件事：
 *     · 源图档位从 1400 提到 **1600**（取景框实测约 720px 宽，1600 = 2.2×，够锐）
 *     · 大图改用 **ARGB_8888**（`Thumbs.decode` 里按档位选），RGB_565 的色带会让人觉得"脏"
 *
 * ── 病二：操作卡顿 ────────────────────────────────────────────────
 *   老实现每帧干三件重活，全在 UI 线程上：
 *     ① `onCrop(...)` 每帧写父层 state ⇒ **整层重组**（底栏 4 个 composable + 读数
 *        `String.format` 一起重来，每帧分配若干临时对象）
 *     ② `drawCrop` 每帧算一个**新的源矩形**再 `drawImage` ⇒ 每帧一次 crop+rescale
 *        重采样，纹理区域每帧都在变 ⇒ Skia 无法复用任何缓存
 *     ③ 手指位移要回读 state（`crop` 参数）才推得出来 ⇒ 落后一帧，快速拖动"追不上手"
 *   对标成熟 App（Google 相册裁剪 / Snapseed）的做法是**三条一起改**：
 *     ① **状态下沉**：实时值只活在 `live`（[MutableState]）里，手势直接写，
 *        **一次都不回调父层**；父层只读一个 110ms 采样的 `readout` 显示数字
 *     ② **整图仿射**：`srcSize` 固定 = 整张图，cover / 位移 / 放大全部塞进
 *        `withTransform { translate(); scale() }` 的矩阵里 ⇒ 每帧只是换矩阵，
 *        纹理不动、区域不变，走 GPU 的快速路径
 *     ③ 手势同一帧内读写 `live`，不再依赖父层回传 ⇒ 跟手是 1:1
 *
 * ## 为什么能"所见即所得"
 *
 * 这一层刻意不发明任何新的渲染语义，而是逐字复刻成品书里那两行 CSS
 * （`books/guide/style/book-style.css:20`）：
 *
 * ```
 * .art-page .plate img{
 *   width:100%; height:100%;
 *   object-fit: cover;
 *   object-position: var(--crop-x, 50%) var(--crop-y, 46%);
 *   transform-origin: 0 0;
 *   transform: scale(var(--crop-z, 1));
 * }
 * ```
 *
 * ⇒ `base = max(容器宽/图宽, 容器高/图高)`；`offX = (容器宽 − 图宽×base) × x%`；
 *   再以左上角为原点放大 `z` 倍。三条全是一次仿射，没有近似。
 *
 * ## 手势
 *
 * · 单指拖动 → 移动取景（手指往右拖 = 看照片左边 ⇒ `x` 减小，与 CSS 的 offX 同向）
 * · 双指捏合 → `z` 1~4 倍
 * · 双击     → 复位到 50% / 46% / 1x（= 出厂默认，与没调过完全一样）
 */
@Composable
fun CropEditor(
    image: ImageBitmap?,
    /** 实时取景值。**手势直接写这里**，不经过父层状态 ⇒ 不触发重组。 */
    live: MutableState<DraftStore.Draft.CoverPhoto>,
    modifier: Modifier = Modifier,
    /** 画布底色（照片没铺满时的衬底，用书页的纸色最不刺眼） */
    backdrop: Color = Color(0xFFF7F6F0),
) {
    // 容器像素尺寸（手势换算要用，Compose 的手势回调里拿不到 size）
    var boxW by remember { mutableStateOf(0f) }
    var boxH by remember { mutableStateOf(0f) }

    /**
     * ★ m4w：**进入后的 400ms 静默期**。
     *
     * 真机复现到一次「刚打开取景器、手指还没动，x 就从草稿里的 42% 变成了 38%」——
     * 原因是「点照片卡」那一下和「取景层出现」在同一帧抢指针：down 落在旧布局，
     * up 落在刚挂上来的 Canvas 上，`detectTransformGestures` 把它算成了一次拖动。
     * 加个静默期，宁可让第一下拖动延迟 0.4 秒也不要把用户存的取景改掉。
     */
    var armAt by remember(image) { mutableStateOf(0L) }
    LaunchedEffect(image) {
        armAt = android.os.SystemClock.uptimeMillis() + 400
    }

    Canvas(
        modifier
            .background(backdrop)
            .onSizeChanged {
                boxW = it.width.toFloat()
                boxH = it.height.toFloat()
            }
            // ① 拖动 / 捏合（armAt 进 key ⇒ 静默期结束时重建一次，拿到新值）
            .pointerInput(image, boxW, boxH, armAt) {
                if (image == null || boxW < 1f || boxH < 1f) return@pointerInput
                detectTransformGestures { _, pan, zoom, _ ->
                    if (android.os.SystemClock.uptimeMillis() < armAt) return@detectTransformGestures
                    // ★ 同一帧内读-改-写 live：不需要等父层回传，跟手是 1:1
                    val c = live.value
                    val iw = image.width.toFloat()
                    val ih = image.height.toFloat()
                    val base = max(boxW / iw, boxH / ih)
                    val w0 = iw * base
                    val h0 = ih * base
                    // 当前可见偏移（CSS: offX = (容器宽 − w0) × x%）
                    val offX = (boxW - w0) * (c.x / 100f)
                    val offY = (boxH - h0) * (c.y / 100f)
                    // 手指拖动 ⇒ 照片跟手
                    val nOffX = offX + pan.x
                    val nOffY = offY + pan.y
                    val roomX = boxW - w0      // <= 0
                    val roomY = boxH - h0
                    val nx = if (roomX < -0.5f) (nOffX / roomX * 100f).coerceIn(0f, 100f) else 50f
                    val ny = if (roomY < -0.5f) (nOffY / roomY * 100f).coerceIn(0f, 100f) else 46f
                    val nz = (c.z * zoom).coerceIn(1f, 4f)
                    if (nx != c.x || ny != c.y || nz != c.z) {
                        live.value = DraftStore.Draft.CoverPhoto(nx, ny, nz)
                    }
                }
            }
            // ② 双击复位（独立 pointerInput：两个手势探测不能叠在同一个里）
            .pointerInput(image) {
                detectTapGestures(onDoubleTap = {
                    live.value = DraftStore.Draft.CoverPhoto(50f, 46f, 1f)
                })
            }
    ) {
        // ★ 这里的 `live.value` 是在 **draw 阶段**读的 ⇒ 只触发重绘，不触发重组。
        //   这是整套优化能成立的前提：Compose 对 draw lambda 里的状态读是 draw-scope 订阅。
        val img = image ?: return@Canvas
        drawCrop(this, img, live.value)
    }
}

/**
 * 按 CSS 语义把 [img] 的取景画满整个画布（见 [CropEditor] 顶部那段换算）。
 *
 * ★ m4t：**从「每帧算新源矩形」改成「整图 + 仿射矩阵」**。
 *   老实现每帧把 srcRect 挪一点、大小变一点，等于每帧让 Skia 重新做一次
 *   crop + rescale 采样，**纹理访问区域每帧都不同** ⇒ 任何缓存都用不上，
 *   低端机（骁龙 712）上就是掉帧。
 *   现在 `srcSize` 恒为整图，只有矩阵在变 ⇒ 同一张纹理、同一条采样路径。
 */
internal fun drawCrop(scope: DrawScope, img: ImageBitmap, crop: DraftStore.Draft.CoverPhoto) {
    val cw = scope.size.width
    val ch = scope.size.height
    if (cw < 1f || ch < 1f || img.width < 1 || img.height < 1) return

    val iw = img.width.toFloat()
    val ih = img.height.toFloat()
    // object-fit: cover
    val base = max(cw / iw, ch / ih)
    val w0 = iw * base
    val h0 = ih * base

    val x = crop.x.coerceIn(0f, 100f) / 100f
    val y = crop.y.coerceIn(0f, 100f) / 100f
    val z = crop.z.coerceIn(1f, 4f)

    // object-position 的分配（<= 0，因为 cover 后一定不比容器小）
    val offX = (cw - w0) * x
    val offY = (ch - h0) * y

    // ★ m4t：**源矩形恒为整图**，只把"画到哪"算成一个 dst 矩形。
    //   offX/offY 本身已经是"负的左上偏移"，放大 z 倍后一并 ×z —— 不要加负号再翻一次
    //   （第一版写了 `translate(-offX*z, …)`，符号反了：图整体被推到框外，
    //    框里只剩底色，真机一眼就看出来了）。
    //   超出容器的部分由外面那层 `.clip(RoundedCornerShape(4.dp))` 裁掉。
    val dstL = (offX * z).roundToInt()
    val dstT = (offY * z).roundToInt()
    val dstW = (w0 * z).roundToInt().coerceAtLeast(1)
    val dstH = (h0 * z).roundToInt().coerceAtLeast(1)

    scope.drawImage(
        image = img,
        srcOffset = IntOffset.Zero,
        srcSize = IntSize(img.width, img.height),
        dstOffset = IntOffset(dstL, dstT),
        dstSize = IntSize(dstW, dstH),
        // ★ Medium = **mipmap**。这里是「1080×2340 缩到 400×866」的强缩小场景，
        //   双线性（Low）每次都要对全分辨率采一遍样，还会闪摩尔纹；
        //   mipmap 只建一次金字塔，之后每帧直接挑合适的那一级 ⇒ **又快又干净**。
        //   （m4t 那版白屏是这个参数背了黑锅，真凶是偏移符号写反了。）
        filterQuality = FilterQuality.Medium,
    )
}

/**
 * 取景覆盖层 —— 盖住预览区，只显示正在调的这一张。
 *
 * 为什么盖在预览上而不是弹独立页：佘先生要的是「点照片 → 预览面板出现这一张」，
 * 手感上就是"预览区切成了单图模式"，退出来还在原地，不跳页、不丢上下文。
 *
 * ★ m4t 结构：**真实来源是 `live`，不是 `cur`**
 *   老实现把实时值放在这一层（`var cur by remember`），每帧 `onCrop` 写 ⇒
 *   底栏读数 / 4 颗按钮跟着每帧重组，这是卡顿的一半来源。
 *   现在只有 `live`（画笔读它）和 `readout`（110ms 采样的只读副本，文字读它）。
 *
 * ⚠ 源图档位 **1600px**：取景框实测约 720×900，1600 是 2.2×，
 *   在这个尺寸下 `z=1` 已经比屏幕所需的清晰度高，`z` 到 2 也还站得住。
 */
@Composable
fun CropOverlay(
    photo: PhotoRef,
    index: Int,
    initial: DraftStore.Draft.CoverPhoto,
    /**
     * 用户按了「完成」「应用到全部」或「✕」时才回调 —— **取景过程中一次都不回调**。
     *
     * ★ 这是性能红线（m4o 就定下的）：`draftCrops` 是 Compose 状态，预览页
     *   `PreviewPane` 也在读它；若拖动时每帧写回去，整本 WebView 会不停重建。
     */
    onCommit: (DraftStore.Draft.CoverPhoto, applyAll: Boolean) -> Unit,
    onClose: () -> Unit,
) {
    val ctx = LocalContext.current
    val img = rememberThumb(photo.key, 1600, { photo.open(ctx) }, Thumbs.stamp(photo.file))
    // 实时值：换一张照片就重新初始化（key 变了 remember 自动重来）
    val live = remember(photo.key) { mutableStateOf(initial) }
    // 只给文字看的低帧率副本（拖的时候数字也动，但不逼着整层重组）
    var readout by remember(photo.key) { mutableStateOf(initial) }

    LaunchedEffect(photo.key) {
        while (true) {
            val v = live.value
            if (v != readout) readout = v
            // ★ 180ms：数字照样在动，但把「底栏整行 + String.format」的重组频率
            //   从 60Hz 压到 5.5Hz。这段重组跟绘制抢同一个 UI 线程，是掉帧的次要来源。
            delay(180)
        }
    }

    Box(Modifier.fillMaxSize().background(Color(0xF21A1A18)).testTag("crop-root")) {
        // ══ 图：**在整个预览界面的正中**，按高度撑满（比例 0.8 = 成品书页）══
        // ★ m4z：改成"图先居中，操作列浮上去"。
        //   之前是「左列占位 + 图在剩余空间居中」—— 图实际被推到右半边，
        //   视觉上不在中间，而且白白少了一截宽度。
        Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
            Box(
                Modifier
                    .fillMaxHeight()
                    .aspectRatio(0.8f)
                    .clip(RoundedCornerShape(4.dp))
            ) {
                CropEditor(image = img, live = live, modifier = Modifier.fillMaxSize())
                if (img == null) {
                    Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                        Text("这张图读不出来（可能是云盘里已被删）",
                            color = Color.White.copy(alpha = 0.6f), fontSize = 12.sp)
                    }
                }
            }
        }
        // ══ 操作列：**浮在预览区最左边缘**，落在图外的空白里（图居中后两侧各留一截）
        // ★ m4z：宽度压到 52dp —— 正好塞进左侧空白，既不动布局也不压图。
        //   同时按用户要求**去掉所有解释文字**（手势说明、副标题一行不留），
        //   只保留「第几张 / 三个读数 / 复位 / 完成 / ✕」。
        Column(
            Modifier
                .align(Alignment.CenterStart)
                .width(52.dp)
                .fillMaxHeight()
                .padding(vertical = 10.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            Text("✕", color = Color.White.copy(alpha = 0.55f), fontSize = 15.sp,
                modifier = Modifier.clickable {
                    onCommit(live.value, false); onClose()
                }.padding(6.dp).testTag("crop-close"))
            Text("$index", color = Color.White.copy(alpha = 0.5f), fontSize = 10.sp,
                modifier = Modifier.padding(top = 2.dp).testTag("crop-title"))
            Spacer(Modifier.weight(1f))
            Text("${readout.x.toInt()}%", color = Color.White.copy(alpha = 0.7f),
                fontSize = 11.sp, modifier = Modifier.testTag("crop-readout"))
            Text("${readout.y.toInt()}%", color = Color.White.copy(alpha = 0.7f), fontSize = 11.sp)
            Text("${"%.1f".format(readout.z)}×", color = Color.White.copy(alpha = 0.5f), fontSize = 10.sp)
            Spacer(Modifier.weight(1f))
            // 复位：比「完成」小一倍（36×26dp vs 44×40dp）——它是次要动作，用户明确要求小
            CropBtn("复位", false, "crop-reset", Modifier.width(36.dp).height(26.dp), fontSize = 9) {
                live.value = DraftStore.Draft.CoverPhoto(50f, 46f, 1f)
            }
            Spacer(Modifier.height(6.dp))
            CropBtn("完成", true, "crop-done", Modifier.width(44.dp).height(40.dp), fontSize = 10) {
                onCommit(live.value, false); onClose()
            }
        }
    }
}

/**
 * 取景器自己的小按钮。
 * 为什么不用 [TabChip]：它是 WorkbenchActivity.kt 里的 **private**，跨文件拿不到
 * （编译报 `Cannot access 'TabChip': it is private in file`）。这里自建一颗，
 * 顺手把"深色底上的浅色胶囊"这个观感固定在取景层里，不牵扯工作台的主题。
 */
@Composable
private fun CropBtn(
    text: String,
    primary: Boolean,
    tag: String,
    modifier: Modifier = Modifier,
    fontSize: Int = 12,
    onClick: () -> Unit,
) {
    Box(modifier
        .clip(RoundedCornerShape(16.dp))
        .background(if (primary) Color(0xFFF3E7C4) else Color.White.copy(alpha = 0.14f))
        .clickable { onClick() }
        .testTag(tag),
        contentAlignment = Alignment.Center,
    ) {
        Text(
            text,
            color = if (primary) Color(0xFF1A1A18) else Color.White,
            fontSize = fontSize.sp,
            fontWeight = if (primary) FontWeight.Medium else FontWeight.Normal,
            textAlign = TextAlign.Center,
        )
    }
}
