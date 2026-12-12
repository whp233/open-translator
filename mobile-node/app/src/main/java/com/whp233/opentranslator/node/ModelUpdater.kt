package com.whp233.opentranslator.node

import org.json.JSONObject
import java.io.File

/**
 * 模型热更（C 策略）：模型不进 APK，清单驱动下载到 filesDir/models/。
 *
 * 清单约定（models.json）：
 * {
 *   "models": [
 *     {"name":"comictextdetector.pt.onnx", "url":"https://…", "sha256":"…", "size":…},
 *     {"name":"lama_large_512px.onnx",     "url":"https://…", "sha256":"…", "size":…}
 *   ]
 * }
 *
 * 流程：拉清单 → 对比本地文件 sha256 → 缺失/不一致时下载到 .part → 校验 → 原子改名。
 * M0 落纯逻辑与文件布局；下载接线在 M2 首启流程完成。
 */
object ModelUpdater {

    data class ModelEntry(val name: String, val url: String, val sha256: String, val size: Long = -1L)

    fun parseManifest(jsonText: String): List<ModelEntry> {
        val root = JSONObject(jsonText)
        val arr = root.getJSONArray("models")
        val out = ArrayList<ModelEntry>(arr.length())
        for (i in 0 until arr.length()) {
            val o = arr.getJSONObject(i)
            out += ModelEntry(
                name = o.getString("name"),
                url = o.getString("url"),
                sha256 = o.getString("sha256"),
                size = o.optLong("size", -1L)
            )
        }
        return out
    }

    fun modelsDir(filesDir: File): File = File(filesDir, "models").apply { mkdirs() }

    fun needsDownload(modelsDir: File, entry: ModelEntry): Boolean {
        val f = File(modelsDir, entry.name)
        if (!f.isFile || f.length() == 0L) return true
        return !AppUpdater.verifySha256(f, entry.sha256)
    }

    /** 校验通过后把 .part 原子改名为正式文件；返回是否成功替换。 */
    fun promotePart(modelsDir: File, entry: ModelEntry): Boolean {
        val part = File(modelsDir, entry.name + ".part")
        val dest = File(modelsDir, entry.name)
        if (!part.isFile) return false
        if (!AppUpdater.verifySha256(part, entry.sha256)) return false
        if (dest.exists() && !dest.delete()) return false
        return part.renameTo(dest)
    }
}
