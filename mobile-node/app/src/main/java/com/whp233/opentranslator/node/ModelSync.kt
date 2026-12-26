package com.whp233.opentranslator.node

import android.content.Context
import java.io.File
import java.io.FileOutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest

/**
 * 模型同步：手机自己联网（默认 hf-mirror.com）拉模型，sha256 校验后落盘。
 * 不再依赖电脑端临时通道分发模型；电脑端只在配对时提供地址/令牌。
 * 下载：GET https://hf-mirror.com/<repo>/resolve/main/<file> → 写 .part → SHA256 校验 → 原子改名；
 * 若镜像源失败，自动回退到 huggingface.co 再试一次。
 */
object ModelSync {

    data class Entry(
        val name: String,
        val label: String,
        val exists: Boolean,
        val size: Long,
        val sha256: String,
    )

    /** 模型清单（与电脑端 src/phone-models.js 的 MODEL_SPECS 保持一致）。 */
    private val SPECS = listOf(
        Spec(
            name = "comictextdetector.pt.onnx",
            label = "CTD 气泡检测",
            approxMB = 90,
            urls = listOf(
                "https://hf-mirror.com/mayocream/comic-text-detector-onnx/resolve/main/comic-text-detector.onnx",
                "https://huggingface.co/mayocream/comic-text-detector-onnx/resolve/main/comic-text-detector.onnx",
            ),
            sha256 = "1a86ace74961413cbd650002e7bb4dcec4980ffa21b2f19b86933372071d718f",
        ),
        Spec(
            name = "lama_large_512px.onnx",
            label = "LaMa 局部修图",
            approxMB = 198,
            urls = listOf(
                "https://hf-mirror.com/Carve/LaMa-ONNX/resolve/main/lama_fp32.onnx",
                "https://huggingface.co/Carve/LaMa-ONNX/resolve/main/lama_fp32.onnx",
            ),
            sha256 = "1faef5301d78db7dda502fe59966957ec4b79dd64e16f03ed96913c7a4eb68d6",
        ),
    )

    private data class Spec(
        val name: String,
        val label: String,
        val approxMB: Int,
        val urls: List<String>,
        val sha256: String,
    )

    private val SAFE_NAME = Regex("^[A-Za-z0-9._-]+$")

    fun modelsDir(ctx: Context): File = File(ctx.filesDir, "models").apply { mkdirs() }

    fun hasModel(ctx: Context, name: String): Boolean {
        val f = File(modelsDir(ctx), name)
        return f.isFile && f.length() > 0
    }

    /** 需要下载的模型列表（供 UI 显示与测试）。 */
    fun entries(ctx: Context): List<Entry> = SPECS.map { s ->
        val f = File(modelsDir(ctx), s.name)
        Entry(s.name, s.label, f.isFile && f.length() > 0, s.approxMB * 1024L * 1024L, s.sha256)
    }

    /**
     * 手机自己下载：对每个模型，本地已存在且 sha256 一致就跳过；
     * 否则按镜像源顺序尝试下载到 .part → 校验 sha256 → 原子改名。返回实际下载的数量。
     * 阻塞式，调用方放在 Dispatchers.IO。
     */
    fun syncAll(
        ctx: Context,
        onProgress: (name: String, pct: Int, note: String) -> Unit,
    ): Int {
        val dir = modelsDir(ctx)
        var downloaded = 0
        for (spec in SPECS) {
            val dest = File(dir, spec.name)
            if (dest.isFile && dest.length() > 0 && sha256Hex(dest).equals(spec.sha256, ignoreCase = true)) continue
            val part = File(dir, spec.name + ".part")
            if (part.exists()) part.delete()
            var lastPct = -1
            var lastErr = "未知错误"
            var ok = false
            onProgress(spec.name, 0, "准备下载")
            for (url in spec.urls) {
                val host = try { URL(url).host } catch (_: Exception) { url }
                try {
                    onProgress(spec.name, 0, "连接 " + host)
                    downloadTo(url, part) { done, total ->
                        if (total > 0) {
                            val pct = ((done * 100) / total).toInt().coerceIn(0, 100)
                            if (pct != lastPct) {
                                lastPct = pct
                                onProgress(spec.name, pct, host)
                            }
                        }
                    }
                    if (!sha256Hex(part).equals(spec.sha256, ignoreCase = true)) {
                        throw IllegalStateException("SHA256 校验失败（文件不完整或被篡改）")
                    }
                    if (dest.exists()) dest.delete()
                    if (!part.renameTo(dest)) {
                        throw IllegalStateException("无法写入模型：${spec.name}")
                    }
                    ok = true
                    break
                } catch (e: Exception) {
                    lastErr = e.message ?: e.javaClass.simpleName
                    if (part.exists()) part.delete()
                }
            }
            if (!ok) throw IllegalStateException("${spec.label}（${spec.name}）下载失败：$lastErr")
            downloaded++
            onProgress(spec.name, 100, "完成")
        }
        return downloaded
    }

    private fun downloadTo(url: String, dest: File, onProgress: (done: Long, total: Long) -> Unit) {
        val conn = (URL(url).openConnection() as HttpURLConnection).apply {
            requestMethod = "GET"
            instanceFollowRedirects = true
            connectTimeout = 10_000
            readTimeout = 60_000
            setRequestProperty("User-Agent", "OpenTranslatorNode/${BuildConfig.VERSION_NAME}")
        }
        try {
            val code = conn.responseCode
            if (code != 200) {
                val msg = try { conn.errorStream?.bufferedReader()?.readText().orEmpty() } catch (_: Exception) { "" }
                throw IllegalStateException("HTTP $code${if (msg.isNotBlank()) "：" + msg.take(80) else ""}")
            }
            val total = conn.contentLengthLong.coerceAtLeast(0)
            conn.inputStream.use { input ->
                FileOutputStream(dest).use { out ->
                    val buf = ByteArray(256 * 1024)
                    var done = 0L
                    while (true) {
                        val n = input.read(buf)
                        if (n < 0) break
                        out.write(buf, 0, n)
                        done += n
                        onProgress(done, total)
                    }
                }
            }
        } finally {
            conn.disconnect()
        }
    }

    /** 通知电脑端模型已就绪：POST /pair/done（X-Model-Token），电脑侧 0.8 秒后关闭临时通道。失败不抛错。 */
    fun notifyDone(baseUrl: String, modelToken: String): Boolean = try {
        val conn = (URL("${baseUrl.trimEnd('/')}/pair/done").openConnection() as HttpURLConnection).apply {
            requestMethod = "POST"
            connectTimeout = 3_000
            readTimeout = 5_000
            doOutput = true
            setRequestProperty("Content-Type", "application/json")
            if (modelToken.isNotBlank()) setRequestProperty("X-Model-Token", modelToken)
        }
        try {
            conn.outputStream.use { it.write("{}".toByteArray()) }
            conn.responseCode == 200
        } finally {
            conn.disconnect()
        }
    } catch (e: Exception) {
        false
    }

    fun sha256Hex(file: File): String {
        val md = MessageDigest.getInstance("SHA-256")
        file.inputStream().use { input ->
            val buf = ByteArray(64 * 1024)
            while (true) {
                val n = input.read(buf)
                if (n < 0) break
                md.update(buf, 0, n)
            }
        }
        return md.digest().joinToString("") { "%02x".format(it) }
    }
}
