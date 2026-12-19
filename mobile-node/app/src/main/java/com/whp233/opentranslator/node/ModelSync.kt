package com.whp233.opentranslator.node

import android.content.Context
import java.io.File
import java.io.FileOutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest

/**
 * 模型同步：从已配对电脑的临时通道拉清单并下载缺失/过期模型（sha256 校验）。
 * 清单：GET {baseUrl}/models/manifest（X-Model-Token）→ {"models":[{name,label,exists,size,sha256,url}]}
 * 下载：GET {baseUrl}/models/<name>（X-Model-Token）→ 写 .part → SHA256 校验 → 原子改名。
 */
object ModelSync {

    data class Entry(
        val name: String,
        val label: String,
        val exists: Boolean,
        val size: Long,
        val sha256: String,
    )

    private val SAFE_NAME = Regex("^[A-Za-z0-9._-]+$")

    fun modelsDir(ctx: Context): File = File(ctx.filesDir, "models").apply { mkdirs() }

    fun hasModel(ctx: Context, name: String): Boolean {
        val f = File(modelsDir(ctx), name)
        return f.isFile && f.length() > 0
    }

    /** 拉最新清单（服务端可能分区间更新模型）。 */
    fun fetchManifest(ctx: Context, baseUrl: String, modelToken: String): List<Entry> {
        val conn = (URL("${baseUrl.trimEnd('/')}/models/manifest").openConnection() as HttpURLConnection).apply {
            requestMethod = "GET"
            connectTimeout = 4_000
            readTimeout = 20_000
            if (modelToken.isNotBlank()) setRequestProperty("X-Model-Token", modelToken)
        }
        try {
            val code = conn.responseCode
            if (code != 200) {
                val msg = try { conn.errorStream?.bufferedReader()?.readText().orEmpty() } catch (_: Exception) { "" }
                throw IllegalStateException("清单获取失败 HTTP $code${if (msg.isNotBlank()) "：$msg.take(120)" else ""}")
            }
            val text = conn.inputStream.bufferedReader(Charsets.UTF_8).readText()
            val arr = org.json.JSONObject(text).optJSONArray("models") ?: return emptyList()
            val out = ArrayList<Entry>()
            for (i in 0 until arr.length()) {
                val o = arr.optJSONObject(i) ?: continue
                val name = o.optString("name")
                if (!SAFE_NAME.matches(name) || name.contains("..")) continue
                out.add(Entry(
                    name = name,
                    label = o.optString("label", name),
                    exists = o.optBoolean("exists", false),
                    size = o.optLong("size", 0),
                    sha256 = o.optString("sha256", ""),
                ))
            }
            return out
        } finally {
            conn.disconnect()
        }
    }

    /**
     * 对清单里每个模型：本地已有且 sha256 一致或服务端没给 sha 就跳过；
     * 否则流式下载到 .part → 校验 sha256 → 原子改名。返回实际下载的数量。
     * 阻塞式，调用方放在 Dispatchers.IO。
     */
    fun syncAll(
        ctx: Context,
        baseUrl: String,
        modelToken: String,
        onProgress: (name: String, pct: Int) -> Unit,
    ): Int {
        val entries = fetchManifest(ctx, baseUrl, modelToken)
        val dir = modelsDir(ctx)
        var downloaded = 0
        for (e in entries) {
            val dest = File(dir, e.name)
            if (dest.isFile && dest.length() > 0) {
                if (e.sha256.isNotBlank() && sha256Hex(dest).equals(e.sha256, ignoreCase = true)) continue
                // 本地有旧文件但 hash 不符，继续走下载覆盖
            }
            if (!e.exists) throw IllegalStateException("电脑端缺少模型 ${e.label}（${e.name}），请先在电脑端下载")
            val part = File(dir, e.name + ".part")
            if (part.exists()) part.delete()
            onProgress(e.name, 0)
            var lastPct = -1
            downloadTo("${baseUrl.trimEnd('/')}/models/${e.name}", part, modelToken) { done, total ->
                if (total > 0) {
                    val pct = ((done * 100) / total).toInt().coerceIn(0, 100)
                    if (pct != lastPct) {
                        lastPct = pct
                        onProgress(e.name, pct)
                    }
                }
            }
            if (e.sha256.isNotBlank() && !sha256Hex(part).equals(e.sha256, ignoreCase = true)) {
                part.delete()
                throw IllegalStateException("SHA256 校验失败：${e.name}")
            }
            if (dest.exists()) dest.delete()
            if (!part.renameTo(dest)) {
                part.delete()
                throw IllegalStateException("无法写入模型：${e.name}")
            }
            downloaded++
            onProgress(e.name, 100)
        }
        return downloaded
    }

    private fun downloadTo(url: String, dest: File, modelToken: String, onProgress: (done: Long, total: Long) -> Unit) {
        val conn = (URL(url).openConnection() as HttpURLConnection).apply {
            requestMethod = "GET"
            connectTimeout = 8_000
            readTimeout = 60_000
            if (modelToken.isNotBlank()) setRequestProperty("X-Model-Token", modelToken)
        }
        try {
            val code = conn.responseCode
            if (code != 200) {
                val msg = try { conn.errorStream?.bufferedReader()?.readText().orEmpty() } catch (_: Exception) { "" }
                throw IllegalStateException("下载失败 HTTP $code${if (msg.isNotBlank()) "：${msg.take(120)}" else ""}")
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
