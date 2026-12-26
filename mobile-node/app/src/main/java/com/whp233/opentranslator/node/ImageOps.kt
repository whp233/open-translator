package com.whp233.opentranslator.node

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.util.Base64
import java.io.ByteArrayOutputStream
import kotlin.math.abs
import kotlin.math.floor
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt
import kotlin.math.sqrt

/** RGB 图像（0xRRGGBB，不含 alpha），与 Python worker 的 numpy RGB 数组对应。 */
data class RgbImage(val w: Int, val h: Int, val px: IntArray)

data class CompStat(val label: Int, val x: Int, val y: Int, val w: Int, val h: Int, val area: Int)

/**
 * 手机端图像基础操作。刻意不引入 OpenCV（APK 体积 + 4GB 开发机约束），
 * 只实现 worker/server.py 用到的那些：双线性缩放、掩码膨胀/闭运算、连通域、PNG 编解码。
 */
object ImageOps {

    private fun checkImageBounds(w: Int, h: Int) {
        if (w <= 0 || h <= 0) return
        val pixels = w.toLong() * h.toLong()
        if (max(w, h) > 8192 || pixels > 50_000_000L) {
            throw IllegalArgumentException("image too large: ${w}x${h}")
        }
    }

    fun decodeDataUrl(dataUrl: String): RgbImage {
        val raw = if (dataUrl.contains(',')) dataUrl.substringAfter(',') else dataUrl
        val bytes = Base64.decode(raw, Base64.DEFAULT)
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
        if (bounds.outWidth <= 0 || bounds.outHeight <= 0) {
            throw IllegalArgumentException("图片解码失败（不是有效 JPEG/PNG/WebP）")
        }
        checkImageBounds(bounds.outWidth, bounds.outHeight)
        val bmp = BitmapFactory.decodeByteArray(bytes, 0, bytes.size)
            ?: throw IllegalArgumentException("图片解码失败（不是有效 JPEG/PNG/WebP）")
        val w = bmp.width; val h = bmp.height
        val argb = IntArray(w * h)
        bmp.getPixels(argb, 0, w, 0, 0, w, h)
        bmp.recycle()
        val rgb = IntArray(w * h) { argb[it] and 0xFFFFFF }
        return RgbImage(w, h, rgb)
    }

    /** 掩码解码：优先 alpha 通道；旧格式（无 alpha）回退到红色通道。 */
    fun decodeMaskDataUrl(dataUrl: String, w: Int, h: Int): ByteArray {
        if (dataUrl.isBlank()) return ByteArray(w * h)
        val raw = if (dataUrl.contains(',')) dataUrl.substringAfter(',') else dataUrl
        val bytes = Base64.decode(raw, Base64.DEFAULT)
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
        if (bounds.outWidth <= 0 || bounds.outHeight <= 0) {
            throw IllegalArgumentException("掩码解码失败")
        }
        checkImageBounds(bounds.outWidth, bounds.outHeight)
        val bmp = BitmapFactory.decodeByteArray(bytes, 0, bytes.size)
            ?: throw IllegalArgumentException("掩码解码失败")
        val mw = bmp.width; val mh = bmp.height
        val argb = IntArray(mw * mh)
        bmp.getPixels(argb, 0, mw, 0, 0, mw, mh)
        bmp.recycle()
        var minAlpha = 255
        for (p in argb) { val a = (p ushr 24) and 255; if (a < minAlpha) minAlpha = a }
        val out = ByteArray(w * h)
        val useAlpha = minAlpha < 250
        for (y in 0 until h) {
            val sy = min(mh - 1, y * mh / max(1, h))
            for (x in 0 until w) {
                val sx = min(mw - 1, x * mw / max(1, w))
                val p = argb[sy * mw + sx]
                val hit = if (useAlpha) ((p ushr 24) and 255) > 30 else ((p ushr 16) and 255) > 127
                if (hit) out[y * w + x] = 255.toByte()
            }
        }
        return out
    }

    fun resizeBilinear(src: RgbImage, dw: Int, dh: Int): RgbImage {
        if (dw == src.w && dh == src.h) return src
        val out = IntArray(dw * dh)
        val xr = if (dw > 1) (src.w - 1).toDouble() / (dw - 1) else 0.0
        val yr = if (dh > 1) (src.h - 1).toDouble() / (dh - 1) else 0.0
        for (y in 0 until dh) {
            val sy = y * yr
            val y0 = floor(sy).toInt().coerceIn(0, src.h - 1)
            val y1 = min(src.h - 1, y0 + 1)
            val fy = sy - y0
            for (x in 0 until dw) {
                val sx = x * xr
                val x0 = floor(sx).toInt().coerceIn(0, src.w - 1)
                val x1 = min(src.w - 1, x0 + 1)
                val fx = sx - x0
                val c00 = src.px[y0 * src.w + x0]; val c10 = src.px[y0 * src.w + x1]
                val c01 = src.px[y1 * src.w + x0]; val c11 = src.px[y1 * src.w + x1]
                val r = bilinear((c00 shr 16) and 255, (c10 shr 16) and 255, (c01 shr 16) and 255, (c11 shr 16) and 255, fx, fy)
                val g = bilinear((c00 shr 8) and 255, (c10 shr 8) and 255, (c01 shr 8) and 255, (c11 shr 8) and 255, fx, fy)
                val b = bilinear(c00 and 255, c10 and 255, c01 and 255, c11 and 255, fx, fy)
                out[y * dw + x] = (r shl 16) or (g shl 8) or b
            }
        }
        return RgbImage(dw, dh, out)
    }

    private fun bilinear(a: Int, b: Int, c: Int, d: Int, fx: Double, fy: Double): Int {
        val top = a + (b - a) * fx
        val bot = c + (d - c) * fx
        return (top + (bot - top) * fy).roundToInt().coerceIn(0, 255)
    }

    fun resizeMaskNearest(mask: ByteArray, sw: Int, sh: Int, dw: Int, dh: Int): ByteArray {
        if (sw == dw && sh == dh) return mask.copyOf()
        val out = ByteArray(dw * dh)
        for (y in 0 until dh) {
            val sy = min(sh - 1, y * sh / max(1, dh))
            for (x in 0 until dw) {
                val sx = min(sw - 1, x * sw / max(1, dw))
                if (mask[sy * sw + sx].toInt() != 0) out[y * dw + x] = 255.toByte()
            }
        }
        return out
    }

    /** 可分离方形膨胀（半径 r）。掩码用 0/255。 */
    fun dilate(mask: ByteArray, w: Int, h: Int, radius: Int): ByteArray {
        if (radius <= 0) return mask.copyOf()
        val tmp = ByteArray(w * h)
        for (y in 0 until h) {
            val row = y * w
            for (x in 0 until w) {
                var hit = false
                val x0 = max(0, x - radius); val x1 = min(w - 1, x + radius)
                var xx = x0
                while (xx <= x1) { if (mask[row + xx].toInt() != 0) { hit = true; break }; xx++ }
                if (hit) tmp[row + x] = 255.toByte()
            }
        }
        val out = ByteArray(w * h)
        for (y in 0 until h) {
            val y0 = max(0, y - radius); val y1 = min(h - 1, y + radius)
            for (x in 0 until w) {
                var hit = false
                var yy = y0
                while (yy <= y1) { if (tmp[yy * w + x].toInt() != 0) { hit = true; break }; yy++ }
                if (hit) out[y * w + x] = 255.toByte()
            }
        }
        return out
    }

    fun erode(mask: ByteArray, w: Int, h: Int, radius: Int): ByteArray {
        if (radius <= 0) return mask.copyOf()
        val tmp = ByteArray(w * h)
        for (y in 0 until h) {
            val row = y * w
            for (x in 0 until w) {
                var all = true
                val x0 = max(0, x - radius); val x1 = min(w - 1, x + radius)
                var xx = x0
                while (xx <= x1) { if (mask[row + xx].toInt() == 0) { all = false; break }; xx++ }
                if (all) tmp[row + x] = 255.toByte()
            }
        }
        val out = ByteArray(w * h)
        for (y in 0 until h) {
            val y0 = max(0, y - radius); val y1 = min(h - 1, y + radius)
            for (x in 0 until w) {
                var all = true
                var yy = y0
                while (yy <= y1) { if (tmp[yy * w + x].toInt() == 0) { all = false; break }; yy++ }
                if (all) out[y * w + x] = 255.toByte()
            }
        }
        return out
    }

    /** 闭运算：先膨胀补缝再腐蚀回原尺寸。 */
    fun close(mask: ByteArray, w: Int, h: Int, radius: Int): ByteArray {
        if (radius <= 0) return mask.copyOf()
        return erode(dilate(mask, w, h, radius), w, h, radius)
    }

    /** 连通域标记；返回 labels（0 为背景）与每个连通域的统计。connectivity=4 只走上下左右，>=8 走八邻域。 */
    fun components(bin: ByteArray, w: Int, h: Int, connectivity: Int = 8): Pair<IntArray, List<CompStat>> {
        val labels = IntArray(w * h)
        val stats = ArrayList<CompStat>()
        val queue = IntArray(w * h)
        val dxs: IntArray
        val dys: IntArray
        if (connectivity >= 8) {
            dxs = intArrayOf(-1, 0, 1, -1, 1, -1, 0, 1)
            dys = intArrayOf(-1, -1, -1, 0, 0, 1, 1, 1)
        } else {
            dxs = intArrayOf(0, -1, 1, 0)
            dys = intArrayOf(-1, 0, 0, 1)
        }
        var next = 1
        for (i in 0 until w * h) {
            if (bin[i].toInt() == 0 || labels[i] != 0) continue
            var head = 0; var tail = 0
            queue[tail++] = i; labels[i] = next
            var minX = w; var minY = h; var maxX = 0; var maxY = 0; var area = 0
            while (head < tail) {
                val cur = queue[head++]
                val cy = cur / w; val cx = cur % w
                area++
                if (cx < minX) minX = cx; if (cy < minY) minY = cy
                if (cx > maxX) maxX = cx; if (cy > maxY) maxY = cy
                for (k in dxs.indices) {
                    val nx = cx + dxs[k]; val ny = cy + dys[k]
                    if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue
                    val ni = ny * w + nx
                    if (bin[ni].toInt() != 0 && labels[ni] == 0) { labels[ni] = next; queue[tail++] = ni }
                }
            }
            stats.add(CompStat(next, minX, minY, maxX - minX + 1, maxY - minY + 1, area))
            next++
        }
        return labels to stats
    }

    /**
     * 填洞：从窗口四边的背景像素做 4 连通泛洪，泛洪不到的背景就是被围住的「洞」，一起补成 255。
     * 对应 worker 里 `cv2.floodFill(filled, (0,0), 1)` 之后取 `filled == 0` 的写法；差别是这里从
     * 整圈边界起泛洪，角点被占（气泡贴窗口角）时也能正常收敛。
     */
    fun fillEnclosedHoles(bin: ByteArray, w: Int, h: Int): ByteArray {
        val out = ByteArray(w * h) { 255.toByte() }
        if (w <= 0 || h <= 0) return out
        val seen = ByteArray(w * h)
        val queue = IntArray(w * h)
        val edgeY = intArrayOf(0, h - 1)
        val edgeX = intArrayOf(0, w - 1)
        var head = 0; var tail = 0
        for (x in 0 until w) for (y in edgeY) {
            val i = y * w + x
            if (bin[i].toInt() == 0 && seen[i].toInt() == 0) { seen[i] = 255.toByte(); queue[tail++] = i }
        }
        for (y in 0 until h) for (x in edgeX) {
            val i = y * w + x
            if (bin[i].toInt() == 0 && seen[i].toInt() == 0) { seen[i] = 255.toByte(); queue[tail++] = i }
        }
        while (head < tail) {
            val cur = queue[head++]
            val cx = cur % w; val cy = cur / w
            if (cx > 0) { val n = cur - 1; if (bin[n].toInt() == 0 && seen[n].toInt() == 0) { seen[n] = 255.toByte(); queue[tail++] = n } }
            if (cx + 1 < w) { val n = cur + 1; if (bin[n].toInt() == 0 && seen[n].toInt() == 0) { seen[n] = 255.toByte(); queue[tail++] = n } }
            if (cy > 0) { val n = cur - w; if (bin[n].toInt() == 0 && seen[n].toInt() == 0) { seen[n] = 255.toByte(); queue[tail++] = n } }
            if (cy + 1 < h) { val n = cur + w; if (bin[n].toInt() == 0 && seen[n].toInt() == 0) { seen[n] = 255.toByte(); queue[tail++] = n } }
        }
        for (i in out.indices) if (seen[i].toInt() != 0) out[i] = 0
        return out
    }

    fun luma(c: Int): Double = ((c shr 16) and 255) * 0.299 + ((c shr 8) and 255) * 0.587 + (c and 255) * 0.114

    fun grayPixels(img: RgbImage): IntArray = IntArray(img.px.size) { luma(img.px[it]).roundToInt().coerceIn(0, 255) }

    /**
     * 在矩形内取非掩码像素的中位色。Python 版用 numpy.median；这里按步长抽样后排序，
     * 对漫画页（大面积纯色）足够稳定，且不会在 4GB 手机上分配几十万个对象。
     */
    fun medianColor(img: RgbImage, mask: ByteArray?, x1: Int, y1: Int, x2: Int, y2: Int): Int {
        val w = x2 - x1; val h = y2 - y1
        if (w <= 0 || h <= 0) return 0xFFFFFF
        val total = w * h
        val stride = max(1, sqrt(total / 20000.0).toInt())
        val rs = ArrayList<Int>(); val gs = ArrayList<Int>(); val bs = ArrayList<Int>()
        var y = y1
        while (y < y2) {
            var x = x1
            while (x < x2) {
                val i = y * img.w + x
                if (mask == null || mask[i].toInt() == 0) {
                    val c = img.px[i]
                    rs.add((c shr 16) and 255); gs.add((c shr 8) and 255); bs.add(c and 255)
                }
                x += stride
            }
            y += stride
        }
        if (rs.isEmpty()) return 0xFFFFFF
        rs.sort(); gs.sort(); bs.sort()
        val mid = rs.size / 2
        return (rs[mid] shl 16) or (gs[mid] shl 8) or bs[mid]
    }

    fun pngDataUrlFromArgb(px: IntArray, w: Int, h: Int): String {
        val bmp = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
        bmp.setPixels(px, 0, w, 0, 0, w, h)
        val bos = ByteArrayOutputStream()
        bmp.compress(Bitmap.CompressFormat.PNG, 100, bos)
        bmp.recycle()
        return "data:image/png;base64," + Base64.encodeToString(bos.toByteArray(), Base64.NO_WRAP)
    }

    /** 与 worker 的 encode_mask_png_data_url 对齐：命中像素 RGBA=(255,64,129,175)。 */
    fun maskDataUrl(mask: ByteArray, w: Int, h: Int): String {
        val px = IntArray(w * h)
        for (i in px.indices) if (mask[i].toInt() != 0) px[i] = (175 shl 24) or (255 shl 16) or (64 shl 8) or 129
        return pngDataUrlFromArgb(px, w, h)
    }

    /** numpy 风格 reflect101 索引，用于 LaMa 的方形补边。 */
    fun reflect101(i: Int, n: Int): Int {
        if (n <= 1) return 0
        val period = 2 * n - 2
        var v = i % period
        if (v < 0) v += period
        return if (v < n) v else period - v
    }

    /** 简易 unsharp mask：out = src*1.25 - blur*0.25，对应 worker 的轻度锐化。 */
    fun sharpen(img: RgbImage): RgbImage {
        val w = img.w; val h = img.h
        val out = IntArray(w * h)
        for (y in 0 until h) {
            for (x in 0 until w) {
                val i = y * w + x
                val c = img.px[i]
                var sr = 0; var sg = 0; var sb = 0; var n = 0
                for (dy in -1..1) for (dx in -1..1) {
                    val nx = x + dx; val ny = y + dy
                    if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue
                    val q = img.px[ny * w + nx]
                    sr += (q shr 16) and 255; sg += (q shr 8) and 255; sb += q and 255; n++
                }
                val r = ((c shr 16) and 255) * 1.25 - (sr.toDouble() / n) * 0.25
                val g = ((c shr 8) and 255) * 1.25 - (sg.toDouble() / n) * 0.25
                val b = (c and 255) * 1.25 - (sb.toDouble() / n) * 0.25
                out[i] = (r.roundToInt().coerceIn(0, 255) shl 16) or
                        (g.roundToInt().coerceIn(0, 255) shl 8) or
                        b.roundToInt().coerceIn(0, 255)
            }
        }
        return RgbImage(w, h, out)
    }

    fun meanInk(bin: ByteArray, w: Int, h: Int, x1: Int, y1: Int, x2: Int, y2: Int): Double {
        if (x2 <= x1 || y2 <= y1) return 0.0
        var hit = 0; var total = 0
        for (y in y1 until y2) for (x in x1 until x2) { total++; if (bin[y * w + x].toInt() != 0) hit++ }
        return if (total == 0) 0.0 else hit.toDouble() / total
    }

    fun absDiff(a: Int, b: Int): Int = abs(a - b)
}
