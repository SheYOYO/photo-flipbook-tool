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
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlin.math.max
import kotlin.math.roundToInt

/**
 * ★★★ m4o（2026-12-02）：**单张取景器**。
 *
 * 佘先生的需求：「新建画册时每张图只能显示一部分，人物常被截断、不突出；
 * 希望点一张照片 → 预览面板出现单独这一张 → 直接在图上放大缩小、挪动，把主体放到中间。」
 *
 * ## 它为什么能"所见即所得"
 *
 * 这一层刻意**不发明任何新的渲染语义**，而是逐字复刻成品书里那两行 CSS
 * （`books/guide/style/book-style.css:20`）：
 *
 * ```
 * .art-page .plate img{
 *   width:100%; height:100%;
 *   object-fit: cover;
 *   object-position: var(--crop-x, 50%) var(--crop-y, 46%);
 *   transform-origin: 0 0;
 *   transform: scale(var(--crop-z, 1));      ← 本次只在"调过的照片"上追加
 * }
 * ```
 *
 * 换算成一次 `drawImage`（等价变形，不是近似）：
 *
 * ```
 * base = max(容器宽 / 图宽, 容器高 / 图高)        // object-fit: cover
 * w0 = 图宽 × base ,  h0 = 图高 × base
 * offX = (容器宽 − w0) × x%                      // object-position 的水平分配
 * offY = (容器高 − h0) × y%
 * 源矩形 = ( −offX/base , −offY/base , 容器宽/base/z , 容器高/base/z )
 *        └ 前两项 = 取景框在"cover 后的图"上的位置；后两项 ÷ z = transform:scale(z) 从左上放大后的可见部分
 * 目标矩形 = 整个容器
 * ```
 *
 * ⇒ 屏幕上看到的，就是成品书里会印出来的那一块。用户不用"想象裁切框"。
 *
 * ## 手势
 *
 * · 单指拖动 → 移动取景（手指往右拖 = 看照片左边 ⇒ `x` 减小，与 CSS 的 offX 同向）
 * · 双指捏合 → `z` 1~4 倍
 * · 双击     → 复位到 50% / 46% / 1x（= 出厂默认，与没调过完全一样）
 *
 * ⚠ **性能**：整个过程只有一次 `drawImage`（GPU 采样，无中间 Bitmap、无滤镜），
 *   拖动/缩放不会重新解码原图；离开这一屏就什么都不剩（不做缓存、不加合成层）。
 */
@Composable
fun CropEditor(
    image: ImageBitmap?,
    crop: DraftStore.Draft.CoverPhoto,
    modifier: Modifier = Modifier,
    /** 画布底色（照片没铺满时的衬底，用书页的纸色最不刺眼） */
    backdrop: Color = Color(0xFFF7F6F0),
    onCrop: (DraftStore.Draft.CoverPhoto) -> Unit,
) {
    // 容器像素尺寸（手势换算要用，Compose 的手势回调里拿不到 size）
    var boxW by remember { mutableStateOf(0f) }
    var boxH by remember { mutableStateOf(0f) }

    Canvas(
        modifier
            .background(backdrop)
            .onSizeChanged {
                boxW = it.width.toFloat()
                boxH = it.height.toFloat()
            }
            // ① 拖动 / 捏合
            .pointerInput(image, boxW, boxH) {
                if (image == null || boxW < 1f || boxH < 1f) return@pointerInput
                detectTransformGestures { _, pan, zoom, _ ->
                    val iw = image.width.toFloat()
                    val ih = image.height.toFloat()
                    val base = max(boxW / iw, boxH / ih)
                    val w0 = iw * base
                    val h0 = ih * base
                    // 当前可见偏移（CSS: offX = (容器宽 − w0) × x%）
                    val offX = (boxW - w0) * (crop.x / 100f)
                    val offY = (boxH - h0) * (crop.y / 100f)
                    // 手指拖动 ⇒ 照片跟手
                    val nOffX = offX + pan.x
                    val nOffY = offY + pan.y
                    val roomX = boxW - w0      // <= 0
                    val roomY = boxH - h0
                    val nx = if (roomX < -0.5f) (nOffX / roomX * 100f).coerceIn(0f, 100f) else 50f
                    val ny = if (roomY < -0.5f) (nOffY / roomY * 100f).coerceIn(0f, 100f) else 46f
                    val nz = (crop.z * zoom).coerceIn(1f, 4f)
                    onCrop(DraftStore.Draft.CoverPhoto(nx, ny, nz))
                }
            }
            // ② 双击复位（独立 pointerInput：两个手势探测不能叠在同一个里）
            .pointerInput(image) {
                detectTapGestures(onDoubleTap = {
                    onCrop(DraftStore.Draft.CoverPhoto(50f, 46f, 1f))
                })
            }
    ) {
        val img = image ?: return@Canvas
        drawCrop(this, img, crop)
    }
}

/** 按 CSS 语义把 [img] 的取景画满整个画布（见 [CropEditor] 顶部那段换算）。 */
internal fun drawCrop(scope: DrawScope, img: ImageBitmap, crop: DraftStore.Draft.CoverPhoto) {
    val cw = scope.size.width
    val ch = scope.size.height
    if (cw < 1f || ch < 1f || img.width < 1 || img.height < 1) return

    val iw = img.width.toFloat()
    val ih = img.height.toFloat()
    val base = max(cw / iw, ch / ih)
    val w0 = iw * base
    val h0 = ih * base

    val offX = (cw - w0) * (crop.x.coerceIn(0f, 100f) / 100f)
    val offY = (ch - h0) * (crop.y.coerceIn(0f, 100f) / 100f)

    val z = crop.z.coerceIn(1f, 4f)

    // 源矩形（原图像素）：取景框左上角 + 除以 z 的可见宽高
    var sw = (cw / base) / z
    var sh = (ch / base) / z
    if (sw > iw) sw = iw
    if (sh > ih) sh = ih
    var sx = (-offX / base)
    var sy = (-offY / base)
    sx = sx.coerceIn(0f, (iw - sw).coerceAtLeast(0f))
    sy = sy.coerceIn(0f, (ih - sh).coerceAtLeast(0f))

    val sxI = sx.roundToInt().coerceIn(0, max(0, img.width - 1))
    val syI = sy.roundToInt().coerceIn(0, max(0, img.height - 1))
    val swI = sw.roundToInt().coerceIn(1, img.width - sxI)
    val shI = sh.roundToInt().coerceIn(1, img.height - syI)

    scope.drawImage(
        image = img,
        srcOffset = IntOffset(sxI, syI),
        srcSize = IntSize(swI, shI),
        dstOffset = IntOffset.Zero,
        dstSize = IntSize(cw.roundToInt().coerceAtLeast(1), ch.roundToInt().coerceAtLeast(1)),
    )
}

/**
 * ★★★ m4o：**取景覆盖层** —— 盖住预览区，只显示正在调的这一张。
 *
 * 为什么盖在预览上而不是弹独立页：佘先生要的是「点照片 → 预览面板出现这一张」，
 * 手感上就是"预览区切成了单图模式"，退出来还在原地，不跳页、不丢上下文。
 *
 * ⚠ **只在打开这一层时解一次图**（[rememberThumb] 的 LruCache，1400px 够取景看清楚，
 *   又不至于像原图那样吃内存）；关掉就没人引用，GC 收走，不留缓存、不加合成层。
 */
@Composable
fun CropOverlay(
    photo: PhotoRef,
    index: Int,
    initial: DraftStore.Draft.CoverPhoto,
    /**
     * 用户按了「完成」或「应用到全部」时才回调 —— **取景过程中一次都不回调**。
     *
     * ★ 这是性能红线：`draftCrops` 是 Compose 状态，预览页 `PreviewPane` 也在读它；
     *   若拖动时每帧写回去，整本 WebView 330ms 重建一次 ⇒ 手感直接废掉。
     *   ⇒ 实时值只活在下面这个 `cur` 里（一次 `drawImage`，纯 GPU），
     *     真正对外只在这一刻发生一次。
     */
    onCommit: (DraftStore.Draft.CoverPhoto, applyAll: Boolean) -> Unit,
    onClose: () -> Unit,
) {
    val ctx = LocalContext.current
    val img = rememberThumb(photo.key, 1400, { photo.open(ctx) }, Thumbs.stamp(photo.file))
    // 局部实时值：换一张照片就重新初始化（key 变了 remember 自动重来）
    var cur by remember(photo.key) { mutableStateOf(initial) }

    Box(Modifier.fillMaxSize().background(Color(0xF21A1A18))) {
        Column(Modifier.fillMaxSize().padding(12.dp)) {
            // ── 顶栏：这是第几张 + 手势说明 + 退出
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                Text("第 $index 张 · 取景", color = Color.White, fontSize = 13.sp,
                    fontWeight = FontWeight.Medium, modifier = Modifier.testTag("crop-title"))
                Spacer(Modifier.width(10.dp))
                Text("单指挪动 · 双指缩放 · 双击复位",
                    color = Color.White.copy(alpha = 0.55f), fontSize = 11.sp)
                Spacer(Modifier.weight(1f))
                Text("✕", color = Color.White.copy(alpha = 0.8f), fontSize = 18.sp,
                    modifier = Modifier.clickable {
                        // 关掉 = 保留已调好的（用户直觉：调完就那样）
                        onCommit(cur, false); onClose()
                    }.padding(horizontal = 8.dp).testTag("crop-close"))
            }
            // ── 中间：0.8 比例 = 成品书页的比例（所见即所得的前提）
            Box(Modifier.weight(1f).fillMaxWidth().padding(vertical = 10.dp),
                contentAlignment = Alignment.Center) {
                Box(Modifier.aspectRatio(0.8f).clip(RoundedCornerShape(4.dp))) {
                    CropEditor(image = img, crop = cur, onCrop = { cur = it },
                        modifier = Modifier.fillMaxSize())
                    if (img == null) {
                        Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                            Text("这张图读不出来（可能是云盘里已被删）",
                                color = Color.White.copy(alpha = 0.6f), fontSize = 12.sp)
                        }
                    }
                }
            }
            // ── 底栏：实时读数 / 复位 / 应用到全部 / 完成
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                Text("${cur.x.toInt()}% · ${cur.y.toInt()}% · ${"%.1f".format(cur.z)}×",
                    color = Color.White.copy(alpha = 0.45f), fontSize = 11.sp,
                    modifier = Modifier.testTag("crop-readout"))
                Spacer(Modifier.weight(1f))
                CropBtn("复位", false, "crop-reset") {
                    cur = DraftStore.Draft.CoverPhoto(50f, 46f, 1f)
                }
                Spacer(Modifier.width(6.dp))
                CropBtn("应用到全部", false, "crop-all") {
                    onCommit(cur, true); onClose()
                }
                Spacer(Modifier.width(6.dp))
                CropBtn("完成", true, "crop-done") {
                    onCommit(cur, false); onClose()
                }
            }
        }
    }
}

/**
 * ★ m4o：取景器自己的小按钮。
 * 为什么不用 [TabChip]：它是 WorkbenchActivity.kt 里的 **private**，跨文件拿不到
 * （编译报 `Cannot access 'TabChip': it is private in file`）。这里自建一颗，
 * 顺手把"深色底上的浅色胶囊"这个观感固定在取景层里，不牵扯工作台的主题。
 */
@Composable
private fun CropBtn(text: String, primary: Boolean, tag: String, onClick: () -> Unit) {
    Text(
        text,
        color = if (primary) Color(0xFF1A1A18) else Color.White,
        fontSize = 12.sp,
        fontWeight = if (primary) FontWeight.Medium else FontWeight.Normal,
        modifier = Modifier
            .clip(RoundedCornerShape(16.dp))
            .background(if (primary) Color(0xFFF3E7C4) else Color.White.copy(alpha = 0.14f))
            .clickable { onClick() }
            .padding(horizontal = 12.dp, vertical = 7.dp)
            .testTag(tag),
    )
}
