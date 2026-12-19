package com.whp233.opentranslator.node

import ai.onnxruntime.OnnxTensor
import ai.onnxruntime.OrtEnvironment
import ai.onnxruntime.OrtSession
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.nio.FloatBuffer
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/**
 * 真正的手机视觉引擎（M2/M3）：
 *  - CTD 气泡检测（ONNX，1024 letterbox，NMS + 掩码 PNG）
 *  - LaMa 局部修图（ONNX 512，纯色气泡直接填色，复杂背景才跑模型）
 *  - 逐泡裁切（供云端 OCR）
 *
 * 会话懒加载、空闲 90s 卸载，对齐 Python worker 的 OT_LOW_MEM=1 语义。
 * 默认尝试 XNNPACK（反射调用，AAR 不含该 EP 时自动回退 CPU）。
 */
class NodeEngine(private val filesDir: File) {

    data class BoxIn(val x: Float, val y: Float, val w: Float, val h: Float)

    private data class Prepared(
        val box: BoxIn, val ex1: Int, val ey1: Int, val ex2: Int, val ey2: Int,
        val bm: ByteArray, val solid: Boolean, val fill: Int
    )

    private val env: OrtEnvironment = OrtEnvironment.getEnvironment()
    private val lock = Any()
    private var ctdSession: OrtSession? = null
    private var lamaSession: OrtSession? = null
    private var lastUse = 0L
    @Volatile
    var providerLabel: String = "CPU"
        private set

    private val modelsDir: File get() = File(filesDir, "models").apply { mkdirs() }
    private val ctdFile: File get() = File(modelsDir, "comictextdetector.pt.onnx")
    private val lamaFile: File get() = File(modelsDir, "lama_large_512px.onnx")

    private val idle = Executors.newSingleThreadScheduledExecutor { r ->
        Thread(r, "ot-node-idle").apply { isDaemon = true }
    }

    init {
        idle.scheduleWithFixedDelay({
            try {
                synchronized(lock) {
                    if (lastUse > 0 && System.currentTimeMillis() - lastUse > 90_000) unloadLocked()
                }
            } catch (_: Throwable) {
            }
        }, 30, 30, TimeUnit.SECONDS)
    }

    fun modelStatus(): JSONObject = JSONObject()
        .put("ctd", ctdFile.isFile && ctdFile.length() > 0)
        .put("lama", lamaFile.isFile && lamaFile.length() > 0)
        .put("lamaFile", lamaFile.name)
        .put("modelsDir", modelsDir.absolutePath)

    fun caps(): List<String> {
        val out = ArrayList<String>()
        out.add("health")
        if (ctdFile.isFile && ctdFile.length() > 0) out.add("detect")
        if (lamaFile.isFile && lamaFile.length() > 0) out.add("inpaint")
        return out
    }

    @Synchronized
    fun unload() {
        synchronized(lock) { unloadLocked() }
    }

    /** 服务停止时释放会话与空闲线程，避免每次启停累积 native 内存/线程。 */
    fun shutdown() {
        idle.shutdownNow()
        unload()
    }

    private fun unloadLocked() {
        try { ctdSession?.close() } catch (_: Throwable) {}
        try { lamaSession?.close() } catch (_: Throwable) {}
        ctdSession = null
        lamaSession = null
        lastUse = 0
    }

    private fun createSession(path: File): OrtSession {
        val threads = min(4, Runtime.getRuntime().availableProcessors()).coerceAtLeast(1)
        fun newOpts(): OrtSession.SessionOptions = OrtSession.SessionOptions().apply {
            setIntraOpNumThreads(threads)
            setInterOpNumThreads(1)
            setOptimizationLevel(OrtSession.SessionOptions.OptLevel.ALL_OPT)
        }
        // 1) 尝试 XNNPACK；1.32 AAR 若不支持该方法或 native 库，直接回退 CPU。
        val opts = newOpts()
        var xnn = false
        try {
            opts.addXnnpack(mapOf("intra_op_num_threads" to threads.toString()))
            xnn = true
        } catch (_: Throwable) {
            xnn = false
        }
        if (xnn) {
            try {
                val s = env.createSession(path.absolutePath, opts)
                providerLabel = "XNNPACK+CPU"
                try { opts.close() } catch (_: Throwable) {}
                return s
            } catch (_: Throwable) {
                // 有些机型 / 版本对 XNNPACK 支持不完整，回退纯 CPU
                try { opts.close() } catch (_: Throwable) {}
            }
        } else {
            try { opts.close() } catch (_: Throwable) {}
        }
        val cpu = newOpts()
        try {
            val s = env.createSession(path.absolutePath, cpu)
            providerLabel = "CPU"
            return s
        } finally {
            try { cpu.close() } catch (_: Throwable) {}
        }
    }

    private fun ensureCtd(): OrtSession? {
        if (ctdSession != null) return ctdSession
        if (!ctdFile.isFile || ctdFile.length() == 0L) return null
        // Low-memory mode: only one model session resident at a time (same lock as callers).
        try { lamaSession?.close() } catch (_: Throwable) {}
        lamaSession = null
        ctdSession = createSession(ctdFile)
        return ctdSession
    }

    private fun ensureLama(): OrtSession? {
        if (lamaSession != null) return lamaSession
        if (!lamaFile.isFile || lamaFile.length() == 0L) return null
        // Low-memory mode: only one model session resident at a time (same lock as callers).
        try { ctdSession?.close() } catch (_: Throwable) {}
        ctdSession = null
        lamaSession = createSession(lamaFile)
        return lamaSession
    }

    // ------------------------------------------------------------------ detect
    fun detect(img: RgbImage, confThreshold: Float, maskDilate: Int, denoiseScreentone: Boolean): JSONObject =
        synchronized(lock) {
            val t0 = System.currentTimeMillis()
            val sess = ensureCtd() ?: throw IllegalStateException("CTD 模型未下载：请在 App 里点「下载 / 补齐模型」")
            lastUse = System.currentTimeMillis()

            val size = 1024
            val src = if (denoiseScreentone) median3(img) else img
            val scale = min(size.toDouble() / src.w, size.toDouble() / src.h)
            val nw = max(1, (src.w * scale).roundToInt())
            val nh = max(1, (src.h * scale).roundToInt())
            val resized = ImageOps.resizeBilinear(src, nw, nh)

            val input = FloatArray(3 * size * size) { 114f / 255f }
            val plane = size * size
            for (y in 0 until nh) for (x in 0 until nw) {
                val c = resized.px[y * nw + x]
                val i = y * size + x
                input[i] = ((c shr 16) and 255) / 255f
                input[plane + i] = ((c shr 8) and 255) / 255f
                input[2 * plane + i] = (c and 255) / 255f
            }

            var boxes: List<DetBox> = emptyList()
            var mask: ByteArray = ByteArray(src.w * src.h)
            OnnxTensor.createTensor(env, FloatBuffer.wrap(input), longArrayOf(1, 3, size.toLong(), size.toLong())).use { tensor ->
                sess.run(mapOf("images" to tensor)).use { result ->
                    val blk = (result.get("blk").orElse(null) as? OnnxTensor)?.let { tb ->
                        val f = tb.floatBuffer; val a = FloatArray(f.remaining()); f.get(a); a
                    } ?: FloatArray(0)
                    val seg = (result.get("seg").orElse(null) as? OnnxTensor)?.let { tb ->
                        val f = tb.floatBuffer; val a = FloatArray(f.remaining()); f.get(a); a
                    } ?: FloatArray(size * size)

                    var segMax = 0f
                    for (v in seg) if (v > segMax) segMax = v
                    val thr = if (segMax <= 1.0f) 0.35f else 90f
                    val rawMask = ByteArray(src.w * src.h)
                    for (y in 0 until src.h) {
                        val sy = min(nh - 1, y * nh / max(1, src.h))
                        for (x in 0 until src.w) {
                            val sx = min(nw - 1, x * nw / max(1, src.w))
                            if (seg[sy * size + sx] > thr) rawMask[y * src.w + x] = 255.toByte()
                        }
                    }
                    mask = if (maskDilate > 0) ImageOps.dilate(rawMask, src.w, src.h, maskDilate) else rawMask
                    boxes = decodeBoxes(blk, scale, confThreshold, src.w, src.h)
                }
            }
            val ordered = sortMangaBoxes(boxes, src.w, src.h)
            val arr = JSONArray()
            ordered.forEach { b ->
                arr.put(JSONObject()
                    .put("id", b.id).put("order", b.order)
                    .put("x", b.x).put("y", b.y).put("w", b.w).put("h", b.h)
                    .put("confidence", b.confidence)
                    .put("originalText", "").put("translatedText", "").put("note", "")
                    .put("status", "pending").put("preset", "dialogue")
                    .put("writingMode", b.writingMode)
                    .put("fontSize", 22).put("strokeWidth", 3).put("rotation", 0))
            }
            JSONObject()
                .put("engine", "ctd_onnx_android")
                .put("elapsedMs", System.currentTimeMillis() - t0)
                .put("width", src.w).put("height", src.h)
                .put("boxes", arr)
                .put("maskDataUrl", ImageOps.maskDataUrl(mask, src.w, src.h))
        }

    private data class DetBox(
        val x: Double, val y: Double, val w: Double, val h: Double,
        val score: Float, val id: String = "", val order: Int = 0, val confidence: Double = 0.0,
        val writingMode: String = "horizontal"
    )

    private fun decodeBoxes(blk: FloatArray, scale: Double, conf: Float, w: Int, h: Int): List<DetBox> {
        if (blk.isEmpty()) return emptyList()
        val rowCount = blk.size / 7
        val cand = ArrayList<DetBox>()
        for (r in 0 until rowCount) {
            val base = r * 7
            val cx = blk[base]; val cy = blk[base + 1]; val bw = blk[base + 2]; val bh = blk[base + 3]
            val obj = blk[base + 4]
            val c0 = blk[base + 5]; val c1 = blk[base + 6]
            val score = obj * max(c0, c1)
            if (score < conf) continue
            val x1 = ((cx - bw / 2.0) / scale).coerceIn(0.0, w.toDouble())
            val y1 = ((cy - bh / 2.0) / scale).coerceIn(0.0, h.toDouble())
            val x2 = ((cx + bw / 2.0) / scale).coerceIn(0.0, w.toDouble())
            val y2 = ((cy + bh / 2.0) / scale).coerceIn(0.0, h.toDouble())
            if (x2 - x1 < 8 || y2 - y1 < 8) continue
            cand.add(DetBox(x1 / w, y1 / h, (x2 - x1) / w, (y2 - y1) / h, score))
        }
        // cv2.dnn.NMSBoxes 等价：按分数降序，IoU>0.45 抑制
        val order = cand.indices.sortedByDescending { cand[it].score }
        val keep = ArrayList<DetBox>()
        for (i in order) {
            val a = cand[i]
            var ok = true
            for (b in keep) {
                if (iou(a, b) > 0.45) { ok = false; break }
            }
            if (ok) keep.add(a)
        }
        return keep
    }

    private fun iou(a: DetBox, b: DetBox): Double {
        val ax1 = a.x; val ay1 = a.y; val ax2 = a.x + a.w; val ay2 = a.y + a.h
        val bx1 = b.x; val by1 = b.y; val bx2 = b.x + b.w; val by2 = b.y + b.h
        val ix = max(0.0, min(ax2, bx2) - max(ax1, bx1))
        val iy = max(0.0, min(ay2, by2) - max(ay1, by1))
        val inter = ix * iy
        val union = a.w * a.h + b.w * b.h - inter
        return if (union <= 0) 0.0 else inter / union
    }

    private fun sortMangaBoxes(boxes: List<DetBox>, imgW: Int, imgH: Int): List<DetBox> {
        val sorted = boxes.sortedWith(Comparator { a, b ->
            val bandA = ((a.y + a.h * 0.35) / 0.22).toInt()
            val bandB = ((b.y + b.h * 0.35) / 0.22).toInt()
            if (bandA != bandB) bandA.compareTo(bandB) else {
                val xa = -(a.x + a.w); val xb = -(b.x + b.w)
                if (xa != xb) xa.compareTo(xb) else a.y.compareTo(b.y)
            }
        })
        return sorted.mapIndexed { idx, b ->
            val realW = b.w * imgW; val realH = b.h * imgH
            b.copy(
                id = "b_${idx + 1}", order = idx + 1,
                x = round4(b.x), y = round4(b.y), w = round4(b.w), h = round4(b.h),
                confidence = round3(b.score.toDouble()),
                writingMode = if (realW <= realH * 1.35) "vertical" else "horizontal"
            )
        }
    }

    private fun round4(v: Double): Double = (v * 10000).roundToInt() / 10000.0
    private fun round3(v: Double): Double = (v * 1000).roundToInt() / 1000.0

    private fun median3(src: RgbImage): RgbImage {
        val w = src.w; val h = src.h
        val out = IntArray(w * h)
        val rs = IntArray(9); val gs = IntArray(9); val bs = IntArray(9)
        for (y in 0 until h) for (x in 0 until w) {
            var n = 0
            for (dy in -1..1) for (dx in -1..1) {
                val nx = (x + dx).coerceIn(0, w - 1); val ny = (y + dy).coerceIn(0, h - 1)
                val c = src.px[ny * w + nx]
                rs[n] = (c shr 16) and 255; gs[n] = (c shr 8) and 255; bs[n] = c and 255; n++
            }
            rs.sort(); gs.sort(); bs.sort()
            out[y * w + x] = (rs[4] shl 16) or (gs[4] shl 8) or bs[4]
        }
        return RgbImage(w, h, out)
    }

    // ----------------------------------------------------------------- inpaint
    fun inpaint(img: RgbImage, maskIn: ByteArray, boxes: List<BoxIn>, padPx: Int, dilatePx: Int): JSONObject =
        synchronized(lock) {
            val t0 = System.currentTimeMillis()
            val w = img.w; val h = img.h
            var mask = if (maskIn.size == w * h) maskIn.copyOf() else ByteArray(w * h)
            if (maskIn.all { it.toInt() == 0 } && boxes.isNotEmpty()) {
                val gray = ImageOps.grayPixels(img)
                for (b in boxes) {
                    val x1 = (b.x * w).roundToInt().coerceIn(0, w - 1)
                    val y1 = (b.y * h).roundToInt().coerceIn(0, h - 1)
                    val x2 = ((b.x + b.w) * w).roundToInt().coerceIn(0, w)
                    val y2 = ((b.y + b.h) * h).roundToInt().coerceIn(0, h)
                    if (x2 - x1 < 4 || y2 - y1 < 4) continue
                    for (y in y1 until y2) for (x in x1 until x2) {
                        if (gray[y * w + x] < 140) mask[y * w + x] = 255.toByte()
                    }
                }
            }

            val patch = IntArray(w * h)
            var solidFilled = 0
            var lamaInpainted = 0
            var fallback = 0

            val prepared = ArrayList<Prepared>()
            val regions = if (boxes.isNotEmpty()) boxes else listOf(BoxIn(0f, 0f, 1f, 1f))
            for (b in regions) {
                val built = textMaskForBox(img, mask, b) ?: continue
                val (ex1, ey1, ex2, ey2, bm) = built
                if (bm.none { it.toInt() != 0 }) continue
                val p = classifySolid(img, mask, b)
                prepared.add(Prepared(b, ex1, ey1, ex2, ey2, bm, p.first, p.second))
            }

            val complex = ArrayList<Prepared>()
            for (p in prepared) {
                if (p.solid) {
                    for (i in p.bm.indices) {
                        if (p.bm[i].toInt() == 0) continue
                        val x = p.ex1 + i % (p.ex2 - p.ex1)
                        val y = p.ey1 + i / (p.ex2 - p.ex1)
                        patch[y * w + x] = (255 shl 24) or p.fill
                    }
                    solidFilled++
                } else {
                    complex.add(p)
                }
            }

            if (complex.isNotEmpty()) {
                val sess = ensureLama()
                for (p in complex) {
                    val cw = p.ex2 - p.ex1; val ch = p.ey2 - p.ey1
                    // dilatePx 生效：默认 2 → close 半径 2 + 膨胀 5 = 7（此前硬编码），与其余参数同口径钳制，行为不变。
                    val clean = ImageOps.dilate(ImageOps.close(p.bm, cw, ch, 2), cw, ch, 3 + dilatePx.coerceIn(0, 32))
                    val cx1 = (p.ex1 - padPx).coerceAtLeast(0)
                    val cy1 = (p.ey1 - padPx).coerceAtLeast(0)
                    val cx2 = (p.ex2 + padPx).coerceAtMost(w)
                    val cy2 = (p.ey2 + padPx).coerceAtMost(h)
                    val cropW = cx2 - cx1; val cropH = cy2 - cy1
                    val crop = RgbImage(cropW, cropH, IntArray(cropW * cropH) { i ->
                        img.px[(cy1 + i / cropW) * w + (cx1 + i % cropW)]
                    })
                    val cropMask = ByteArray(cropW * cropH)
                    for (y in 0 until ch) for (x in 0 until cw) {
                        if (clean[y * cw + x].toInt() != 0) cropMask[(p.ey1 - cy1 + y) * cropW + (p.ex1 - cx1 + x)] = 255.toByte()
                    }
                    val repaired = if (sess != null) {
                        lamaInpainted++
                        lamaRepair(sess, crop, cropMask)
                    } else {
                        fallback++
                        // 无 LaMa：用局部中位色兜底，避免返回 501 让整页失败
                        val fill = ImageOps.medianColor(crop, cropMask, 0, 0, cropW, cropH)
                        RgbImage(cropW, cropH, IntArray(cropW * cropH) { fill })
                    }
                    for (i in cropMask.indices) {
                        if (cropMask[i].toInt() == 0) continue
                        val x = cx1 + i % cropW; val y = cy1 + i / cropW
                        patch[y * w + x] = (255 shl 24) or repaired.px[i]
                    }
                }
            }
            lastUse = System.currentTimeMillis()
            JSONObject()
                .put("inpaintDataUrl", ImageOps.pngDataUrlFromArgb(patch, w, h))
                .put("stats", JSONObject()
                    .put("solidFilled", solidFilled)
                    .put("lamaInpainted", lamaInpainted)
                    .put("fallbackInpainted", fallback)
                    .put("elapsedMs", System.currentTimeMillis() - t0))
        }

    /** 与 worker._text_mask_for_box 对齐：CTD 笔画 + 白色描边光环 + 漏检小字补种 + 气泡内部锁定。 */
    private fun textMaskForBox(img: RgbImage, ctdMask: ByteArray, b: BoxIn): MaskBox? {
        val w = img.w; val h = img.h
        val bx1 = (b.x * w).roundToInt().coerceIn(0, w - 1)
        val by1 = (b.y * h).roundToInt().coerceIn(0, h - 1)
        val bx2 = ((b.x + b.w) * w).roundToInt().coerceIn(0, w)
        val by2 = ((b.y + b.h) * h).roundToInt().coerceIn(0, h)
        if (bx2 - bx1 < 4 || by2 - by1 < 4) return null
        val ex1 = (bx1 - 24).coerceAtLeast(0); val ey1 = (by1 - 20).coerceAtLeast(0)
        val ex2 = (bx2 + 24).coerceAtMost(w); val ey2 = (by2 + 20).coerceAtMost(h)
        val ew = ex2 - ex1; val eh = ey2 - ey1
        if (ew <= 2 || eh <= 2) return null

        val ctd = ByteArray(ew * eh)
        var any = false
        for (y in 0 until eh) for (x in 0 until ew) {
            if (ctdMask[(ey1 + y) * w + (ex1 + x)].toInt() != 0) { ctd[y * ew + x] = 255.toByte(); any = true }
        }
        if (!any) return null

        var coreObs = 0
        for (y in by1 until by2) for (x in bx1 until bx2) if (ctdMask[y * w + x].toInt() == 0) coreObs++
        val bg = if (coreObs >= 16) ImageOps.medianColor(img, ctdMask, bx1, by1, bx2, by2)
        else ImageOps.medianColor(img, null, ex1, ey1, ex2, ey2)
        val bgL = ImageOps.luma(bg)

        // 灰度必须存成 Int：ByteArray 里 >127 的值会变成负数，后面的阈值比较会整片反过来。
        val gray = IntArray(ew * eh)
        for (y in 0 until eh) for (x in 0 until ew) {
            gray[y * ew + x] = ImageOps.luma(img.px[(ey1 + y) * w + (ex1 + x)]).roundToInt().coerceIn(0, 255)
        }

        val seed = ctd.copyOf()
        val near = ImageOps.dilate(ctd, ew, eh, 12)
        val dark = ByteArray(ew * eh)
        for (i in dark.indices) if (gray[i] < bgL - 28.0) dark[i] = 255.toByte()
        val (dl, ds) = ImageOps.components(dark, ew, eh)
        val overlapLabel = BooleanArray(ds.size + 1)
        for (i in dl.indices) {
            val lb = dl[i]
            if (lb != 0 && near[i].toInt() != 0) overlapLabel[lb] = true
        }
        val keepLabel = BooleanArray(ds.size + 1)
        for (st in ds) {
            if (st.area < 8 || st.area > 2600) continue
            if (st.x <= 1 || st.y <= 1 || st.x + st.w >= ew - 1 || st.y + st.h >= eh - 1) continue
            if (max(st.w, st.h) > max(ew, eh) * 0.45) continue
            if (overlapLabel[st.label]) keepLabel[st.label] = true
        }
        for (i in dl.indices) if (dl[i] != 0 && keepLabel[dl[i]]) seed[i] = 255.toByte()

        val ringBright = ImageOps.dilate(seed, ew, eh, 8)
        val ringDark = ImageOps.dilate(seed, ew, eh, 2)
        var m = ByteArray(ew * eh)
        for (i in m.indices) {
            val g = gray[i]
            val hit = (ringDark[i].toInt() != 0 && g < bgL - 22.0) ||
                    (ringBright[i].toInt() != 0 && g > bgL + 14.0 && g > 185)
            if (seed[i].toInt() != 0 || hit) m[i] = 255.toByte()
        }

        // 去掉贴着采样窗边缘的大块结构（气泡框线/头发压边）
        val (sl, ss) = ImageOps.components(seed, ew, eh)
        val border = ByteArray(ew * eh)
        val borderLabel = BooleanArray(ss.size + 1)
        for (st in ss) {
            if ((st.x <= 1 || st.y <= 1 || st.x + st.w >= ew - 1 || st.y + st.h >= eh - 1) &&
                (st.w > ew * 0.55 || st.h > eh * 0.55)) borderLabel[st.label] = true
        }
        for (i in sl.indices) if (sl[i] != 0 && borderLabel[sl[i]]) border[i] = 255.toByte()
        if (border.any { it.toInt() != 0 }) {
            val bd = ImageOps.dilate(border, ew, eh, 1)
            for (i in m.indices) if (bd[i].toInt() != 0) m[i] = 0
        }
        // 气泡内部锁定：只允许在气泡内部擦字，避免把黑框线当成「描边」一起涂掉。
        val interior = bubbleInteriorMask(gray, ew, eh, bgL, bx1, by1, bx2, by2, ex1, ey1)
        if (interior != null) {
            var kept = 0
            for (i in m.indices) if (m[i].toInt() != 0 && interior[i].toInt() != 0) kept++
            // 内部判定失手（内部区一个笔画都没盖住）时不能把整块掩码清空：宁可退回未锁定版本，
            // 也好过原文原样留在图上。worker 版这里会直接给空掩码，手机上更吃亏，故加这层兜底。
            if (kept != 0) {
                for (i in m.indices) if (interior[i].toInt() == 0) m[i] = 0
            }
        }
        return MaskBox(ex1, ey1, ex2, ey2, m)
    }

    /**
     * 气泡内部锁定（对应 worker._text_mask_for_box 的同名段落）。
     * 外扩窗口会把气泡黑框一起圈进来，而框线离字常常不到 24px，于是整圈边线被当成「文字描边」
     * 擦掉 —— 修完气泡只剩一团白。做法：从框中心在「比底色亮」的 4 连通区里长出气泡内部，
     * 把里面的暗色笔画当洞填上，再内缩 2~3px，只允许在这块内部擦字；框线、气泡外的人物和网点
     * 都不在内部，自然不会被动到。找不到内部时回退到「包住框中心的暗色闭合轮廓」。
     * 返回窗口坐标（ew×eh）下的限制区；返回 null 表示不限制（保留原掩码）。
     */
    private fun bubbleInteriorMask(
        gray: IntArray, ew: Int, eh: Int, bgL: Double,
        bx1: Int, by1: Int, bx2: Int, by2: Int, ex1: Int, ey1: Int
    ): ByteArray? {
        val cxp = ((bx1 + bx2) / 2.0).roundToInt().minus(ex1).coerceIn(0, ew - 1)
        val cyp = ((by1 + by2) / 2.0).roundToInt().minus(ey1).coerceIn(0, eh - 1)
        val boxArea = max(1, (bx2 - bx1) * (by2 - by1)).toDouble()
        val minSide = min(bx2 - bx1, by2 - by1)

        // ① 亮连通区：从框中心往外长，气泡内部是「比底色亮」的一大片；填洞后连里面的笔画一起包住。
        val bright = ByteArray(ew * eh)
        for (i in bright.indices) if (gray[i] > bgL - 12.0) bright[i] = 255.toByte()
        val (brightLabels, _) = ImageOps.components(bright, ew, eh, 4)
        val centerLabel = brightLabels[cyp * ew + cxp]
        if (centerLabel != 0) {
            val comp = ByteArray(ew * eh)
            var compArea = 0
            for (i in comp.indices) if (brightLabels[i] == centerLabel) { comp[i] = 255.toByte(); compArea++ }
            if (compArea.toDouble() >= boxArea * 0.45 && compArea.toDouble() <= boxArea * 6.0) {
                val inset = max(2, (minSide * 0.010).roundToInt())
                val locked = ImageOps.erode(ImageOps.fillEnclosedHoles(comp, ew, eh), ew, eh, inset)
                if (locked.any { it.toInt() != 0 }) return locked
            }
        }

        // ② 回退：暗色闭合轮廓。整窗填洞后，包住框中心的那块就是气泡外框以内。
        val darkFull = ByteArray(ew * eh)
        for (i in darkFull.indices) if (gray[i] < bgL - 40.0) darkFull[i] = 255.toByte()
        val solid = ImageOps.fillEnclosedHoles(ImageOps.close(darkFull, ew, eh, 1), ew, eh)
        val (solidLabels, solidStats) = ImageOps.components(solid, ew, eh)
        val centerSolid = solidLabels[cyp * ew + cxp]
        if (centerSolid == 0) return null
        val ring = solidStats.firstOrNull { it.label == centerSolid } ?: return null
        if (ring.area.toDouble() < boxArea * 1.05 || ring.area.toDouble() > boxArea * 6.0) return null
        val interior = ByteArray(ew * eh)
        for (i in interior.indices) if (solidLabels[i] == centerSolid) interior[i] = 255.toByte()
        val inset = max(2, (minSide * 0.012).roundToInt())
        val locked = ImageOps.erode(interior, ew, eh, inset)
        return if (locked.any { it.toInt() != 0 }) locked else null
    }

    private data class MaskBox(val ex1: Int, val ey1: Int, val ex2: Int, val ey2: Int, val mask: ByteArray)

    private data class SplitCand(val vertical: Boolean, val rel: Double, val s: Int, val e: Int)

    private fun classifySolid(img: RgbImage, rawMask: ByteArray, b: BoxIn): Pair<Boolean, Int> {
        val w = img.w; val h = img.h
        val bx1 = (b.x * w).roundToInt().coerceIn(0, w - 1)
        val by1 = (b.y * h).roundToInt().coerceIn(0, h - 1)
        val bx2 = ((b.x + b.w) * w).roundToInt().coerceIn(0, w)
        val by2 = ((b.y + b.h) * h).roundToInt().coerceIn(0, h)
        val bw = bx2 - bx1; val bh = by2 - by1
        if (bw < 8 || bh < 8) return false to 0
        val ix1 = (bw * 0.12).toInt(); val ix2 = max((bw * 0.88).toInt(), ix1 + 1)
        val iy1 = (bh * 0.12).toInt(); val iy2 = max((bh * 0.88).toInt(), iy1 + 1)
        val rs = ArrayList<Int>(); val gs = ArrayList<Int>(); val bs = ArrayList<Int>()
        for (y in by1 + iy1 until by1 + iy2) for (x in bx1 + ix1 until bx1 + ix2) {
            if (rawMask[y * w + x].toInt() != 0) continue
            val c = img.px[y * w + x]
            rs.add((c shr 16) and 255); gs.add((c shr 8) and 255); bs.add(c and 255)
        }
        if (rs.size < 17) return false to 0
        rs.sort(); gs.sort(); bs.sort()
        val mid = rs.size / 2
        val medR = rs[mid]; val medG = gs[mid]; val medB = bs[mid]
        var inlierCount = 0
        var sum = 0.0; var sum2 = 0.0; var n = 0
        for (i in rs.indices) {
            val d = maxOf(ImageOps.absDiff(rs[i], medR), ImageOps.absDiff(gs[i], medG), ImageOps.absDiff(bs[i], medB))
            if (d <= 20) {
                inlierCount++
                sum += rs[i] + gs[i] + bs[i]; sum2 += (rs[i] * rs[i] + gs[i] * gs[i] + bs[i] * bs[i]).toDouble(); n += 3
            }
        }
        if (inlierCount < rs.size * 0.88) return false to 0
        if (n == 0) return false to 0
        val mean = sum / n
        val variance = (sum2 / n) - mean * mean
        if (variance < 0 || Math.sqrt(variance) >= 11.0) return false to 0
        val fill = (medR shl 16) or (medG shl 8) or medB

        // 网点检测：核心区出现大量 <=6px 的离群小点 → 判定复杂背景，不直接填色
        var outliers = 0
        val outlierMask = ByteArray(bw * bh)
        for (y in iy1 until iy2) for (x in ix1 until ix2) {
            if (rawMask[(by1 + y) * w + (bx1 + x)].toInt() != 0) continue
            val c = img.px[(by1 + y) * w + (bx1 + x)]
            val d = maxOf(ImageOps.absDiff((c shr 16) and 255, medR),
                ImageOps.absDiff((c shr 8) and 255, medG),
                ImageOps.absDiff(c and 255, medB))
            if (d > 35) { outlierMask[y * bw + x] = 255.toByte(); outliers++ }
        }
        if ((iy2 - iy1) >= 18 && (ix2 - ix1) >= 18 && outliers >= 12) {
            val (_, stats) = ImageOps.components(outlierMask, bw, bh)
            var tiny = 0
            val cells = HashSet<Int>()
            for (st in stats) {
                if (st.area <= 16 && st.w <= 6 && st.h <= 6) {
                    tiny++
                    val cy = min(2, ((st.y + st.h * 0.5) * 3 / max(1, iy2 - iy1)).toInt())
                    val cx = min(2, ((st.x + st.w * 0.5) * 3 / max(1, ix2 - ix1)).toInt())
                    cells.add(cy * 3 + cx)
                }
            }
            if (tiny >= 12 && cells.size >= 4) return false to 0
        }
        return true to fill
    }

    private fun lamaRepair(sess: OrtSession, crop: RgbImage, mask: ByteArray): RgbImage {
        val cw = crop.w; val ch = crop.h
        val side = max(cw, ch)
        val padTop = (side - ch) / 2; val padBottom = side - ch - padTop
        val padLeft = (side - cw) / 2; val padRight = side - cw - padLeft
        val size = 512

        val sq = IntArray(side * side)
        for (y in 0 until side) for (x in 0 until side) {
            val sy = ImageOps.reflect101(y - padTop, ch)
            val sx = ImageOps.reflect101(x - padLeft, cw)
            sq[y * side + x] = crop.px[sy * cw + sx]
        }
        val resized = ImageOps.resizeBilinear(RgbImage(side, side, sq), size, size)
        val plane = size * size
        val imgTensor = FloatArray(3 * plane)
        for (y in 0 until size) for (x in 0 until size) {
            val c = resized.px[y * size + x]; val i = y * size + x
            imgTensor[i] = ((c shr 16) and 255) / 255f
            imgTensor[plane + i] = ((c shr 8) and 255) / 255f
            imgTensor[2 * plane + i] = (c and 255) / 255f
        }
        // 掩码先补成 side×side（外圈为 0），再最近邻缩放到 512，和图像同一尺度。
        val sqMask = ByteArray(side * side)
        for (y in 0 until ch) for (x in 0 until cw) {
            if (mask[y * cw + x].toInt() != 0) sqMask[(padTop + y) * side + (padLeft + x)] = 255.toByte()
        }
        val maskSq = ImageOps.resizeMaskNearest(sqMask, side, side, size, size)
        val maskTensor = FloatArray(plane) { if (maskSq[it].toInt() != 0) 1f else 0f }

        val outPx = IntArray(size * size)
        val imgT = OnnxTensor.createTensor(env, FloatBuffer.wrap(imgTensor), longArrayOf(1, 3, size.toLong(), size.toLong()))
        val maskT = try {
            OnnxTensor.createTensor(env, FloatBuffer.wrap(maskTensor), longArrayOf(1, 1, size.toLong(), size.toLong()))
        } catch (e: Throwable) {
            try { imgT.close() } catch (_: Throwable) {}
            throw e
        }
        try {
            sess.run(mapOf("image" to imgT, "mask" to maskT)).use { result ->
                val out = (result.get("output").orElse(null) as? OnnxTensor)?.let { tob ->
                    val f = tob.floatBuffer; val a = FloatArray(f.remaining()); f.get(a); a
                } ?: throw IllegalStateException("LaMa 未返回 output")
                var mx = 0f
                for (v in out) if (v > mx) mx = v
                val scale = if (mx <= 1.5f) 255f else 1f
                for (i in 0 until plane) {
                    val r = (out[i] * scale).roundToInt().coerceIn(0, 255)
                    val g = (out[plane + i] * scale).roundToInt().coerceIn(0, 255)
                    val b = (out[2 * plane + i] * scale).roundToInt().coerceIn(0, 255)
                    outPx[i] = (r shl 16) or (g shl 8) or b
                }
            }
        } finally {
            imgT.close(); maskT.close()
        }
        val back = ImageOps.resizeBilinear(RgbImage(size, size, outPx), side, side)
        val res = IntArray(cw * ch)
        for (y in 0 until ch) for (x in 0 until cw) {
            res[y * cw + x] = back.px[(y + padTop) * side + (x + padLeft)]
        }
        return RgbImage(cw, ch, res)
    }

    // ------------------------------------------------------------------- crops
    fun crops(img: RgbImage, boxes: List<BoxIn>, padRatio: Float): JSONArray {
        synchronized(lock) {
            lastUse = System.currentTimeMillis()
            val arr = JSONArray()
            val w = img.w; val h = img.h
            for ((idx, b) in boxes.withIndex()) {
                val bw = b.w * w; val bh = b.h * h
                val padX = max(4, min(10, (bw * padRatio).roundToInt()))
                val padY = max(4, min(10, (bh * padRatio).roundToInt()))
                val x1 = ((b.x * w).roundToInt() - padX).coerceIn(0, w - 1)
                val y1 = ((b.y * h).roundToInt() - padY).coerceIn(0, h - 1)
                val x2 = (((b.x + b.w) * w).roundToInt() + padX).coerceIn(0, w)
                val y2 = (((b.y + b.h) * h).roundToInt() + padY).coerceIn(0, h)
                if (x2 - x1 < 8 || y2 - y1 < 8) {
                    arr.put(JSONObject().put("index", idx).put("dataUrl", "").put("width", 0).put("height", 0))
                    continue
                }
                var crop = RgbImage(x2 - x1, y2 - y1, IntArray((x2 - x1) * (y2 - y1)) { i ->
                    img.px[(y1 + i / (x2 - x1)) * w + (x1 + i % (x2 - x1))]
                })
                var scale = 1.0
                val curMin = min(crop.w, crop.h)
                if (curMin < 140) scale = min(3.0, 140.0 / max(1, curMin))
                if (max(crop.w, crop.h) * scale > 840) scale = 840.0 / max(crop.w, crop.h)
                if (kotlin.math.abs(scale - 1.0) > 0.05) {
                    crop = ImageOps.resizeBilinear(crop,
                        max(8, (crop.w * scale).roundToInt()),
                        max(8, (crop.h * scale).roundToInt()))
                }
                val parts = splitCrop(crop, 0)
                for ((sub, part) in parts.withIndex()) {
                    val sharp = ImageOps.sharpen(part)
                    val padded = IntArray((sharp.w + 48) * (sharp.h + 48)) { 0xFFFFFFFF.toInt() }
                    for (y in 0 until sharp.h) for (x in 0 until sharp.w) {
                        padded[(y + 24) * (sharp.w + 48) + (x + 24)] = sharp.px[y * sharp.w + x]
                    }
                    arr.put(JSONObject()
                        .put("index", idx).put("sub", sub)
                        .put("dataUrl", ImageOps.pngDataUrlFromArgb(padded, sharp.w + 48, sharp.h + 48))
                        .put("width", sharp.w + 48).put("height", sharp.h + 48))
                }
            }
            return arr
        }
    }

    private fun splitCrop(crop: RgbImage, depth: Int): List<RgbImage> {
        val h = crop.h; val w = crop.w
        if (depth >= 3 || min(h, w) < 24 || max(h, w) < 80) return listOf(crop)
        val rowSplitOk = w >= 120
        val colSplitOk = h >= 120
        val gray = ImageOps.grayPixels(crop)
        val colInk = IntArray(w); val rowInk = IntArray(h)
        for (y in 0 until h) for (x in 0 until w) {
            if (gray[y * w + x] < 140) { colInk[x]++; rowInk[y]++ }
        }
        fun findGap(n: Int, base: Int, ink: IntArray): Triple<Int, Int, Int>? {
            val lo = (n * 0.15).toInt(); val hi = max((n * 0.85).toInt(), lo + 1)
            var bestLen = 0; var bestS = -1; var bestE = -1; var runS = -1
            for (i in lo until hi) {
                if (ink[i] <= max(1, (base * 0.03).toInt())) {
                    if (runS < 0) runS = i
                    if (i - runS + 1 > bestLen) { bestLen = i - runS + 1; bestS = runS; bestE = i + 1 }
                } else runS = -1
            }
            return if (bestLen >= 10) Triple(bestLen, bestS, bestE) else null
        }
        val cands = ArrayList<SplitCand>()
        if (colSplitOk) {
            val g = findGap(w, h, colInk)
            if (g != null && ImageOps.meanInk(byteInk(gray, w, h), w, h, 0, 0, g.second, h) >= 0.015 &&
                ImageOps.meanInk(byteInk(gray, w, h), w, h, g.third, 0, w, h) >= 0.015) {
                cands.add(SplitCand(true, g.first.toDouble() / w, g.second, g.third))
            }
        }
        if (rowSplitOk) {
            val g = findGap(h, w, rowInk)
            if (g != null && ImageOps.meanInk(byteInk(gray, w, h), w, h, 0, 0, w, g.second) >= 0.015 &&
                ImageOps.meanInk(byteInk(gray, w, h), w, h, 0, g.third, w, h) >= 0.015) {
                cands.add(SplitCand(false, g.first.toDouble() / h, g.second, g.third))
            }
        }
        if (cands.isEmpty()) return listOf(crop)
        val pick = cands.maxByOrNull { it.rel }!!
        val pieces = ArrayList<RgbImage>()
        if (pick.vertical) {
            pieces.add(cropRect(crop, pick.e, 0, w, h)) // 右→左
            pieces.add(cropRect(crop, 0, 0, pick.s, h))
        } else {
            pieces.add(cropRect(crop, 0, 0, w, pick.s)) // 上→下
            pieces.add(cropRect(crop, 0, pick.e, w, h))
        }
        val out = ArrayList<RgbImage>()
        for (p in pieces) out.addAll(splitCrop(p, depth + 1))
        return out
    }

    private fun byteInk(gray: IntArray, w: Int, h: Int): ByteArray =
        ByteArray(w * h) { if (gray[it] < 140) 255.toByte() else 0 }

    private fun cropRect(src: RgbImage, x1: Int, y1: Int, x2: Int, y2: Int): RgbImage {
        val cw = max(1, x2 - x1); val ch = max(1, y2 - y1)
        return RgbImage(cw, ch, IntArray(cw * ch) { i ->
            src.px[(y1 + i / cw) * src.w + (x1 + i % cw)]
        })
    }
}
