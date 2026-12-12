package com.whp233.opentranslator.node

import android.content.Context
import java.io.File
import java.net.HttpURLConnection
import java.net.URL

/**
 * 模型同步：从已配对电脑的局域网网关拉清单并下载缺失模型。
 * 清单：GET {lanUrl}/models/manifest（X-LAN-Token）→ {"models":[{name,url,sha256,size}]}
 * 下载：GET {lanUrl}/{url}（X-LAN-Token）→ 写 .part → SHA256 校验 → 原子改名。
 */
object ModelSync {

    /** @return 实际下载成功的模型数量。阻塞式，调用方放在 Dispatchers.IO。 */
    fun syncAll(ctx: Context, paired: NodePrefs.Paired, onProgress: (name: String, pct: Int) -> Unit): Int {
        val entries = ModelUpdater.parseManifest(fetchManifest(paired))
        val modelsDir = ModelUpdater.modelsDir(ctx.filesDir)
        var downloaded = 0
        for (entry in entries) {
            if (!ModelUpdater.needsDownload(modelsDir, entry)) continue
            val part = File(modelsDir, entry.name + ".part")
            onProgress(entry.name, 0)
            var lastPct = -1
            AppUpdater.downloadTo(
                url = "${paired.lanUrl}/${entry.url}",
                dest = part,
                headers = mapOf("X-LAN-Token" to paired.lanToken),
                onProgress = { done, total ->
                    if (total > 0) {
                        val pct = ((done * 100) / total).toInt()
                        if (pct != lastPct) {
                            lastPct = pct
                            onProgress(entry.name, pct)
                        }
                    }
                }
            )
            if (!ModelUpdater.promotePart(modelsDir, entry)) {
                part.delete()
                throw IllegalStateException("SHA256 校验失败：${entry.name}")
            }
            downloaded++
            onProgress(entry.name, 100)
        }
        return downloaded
    }

    private fun fetchManifest(paired: NodePrefs.Paired): String {
        val conn = (URL("${paired.lanUrl}/models/manifest").openConnection() as HttpURLConnection).apply {
            requestMethod = "GET"
            connectTimeout = 4_000
            readTimeout = 15_000
            setRequestProperty("X-LAN-Token", paired.lanToken)
        }
        try {
            if (conn.responseCode != 200) {
                throw IllegalStateException("清单获取失败 HTTP ${conn.responseCode}，请在电脑端重新扫码配对")
            }
            return conn.inputStream.bufferedReader(Charsets.UTF_8).readText()
        } finally {
            conn.disconnect()
        }
    }
}
