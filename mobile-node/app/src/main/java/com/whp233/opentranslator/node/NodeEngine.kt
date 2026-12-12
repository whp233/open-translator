package com.whp233.opentranslator.node

import org.json.JSONObject
import java.io.File

/**
 * 视觉引擎占位（M2/M3 接入 ONNX Runtime）：
 * - 模型文件位于 filesDir/models/，不打进 APK，首启由清单下载（见 ModelUpdater）。
 * - 会话按需懒加载、闲置卸载（对齐 Python 版 OT_LOW_MEM=1 语义）。
 */
class NodeEngine(private val filesDir: File) {

    private val modelsDir: File get() = File(filesDir, "models").apply { mkdirs() }

    fun modelStatus(): JSONObject {
        val ctd = File(modelsDir, "comictextdetector.pt.onnx")
        val lama = File(modelsDir, "lama_large_512px.onnx")
        return JSONObject()
            .put("ctd", ctd.isFile && ctd.length() > 0)
            .put("lama", lama.isFile && lama.length() > 0)
            .put("lamaFile", lama.name)
            .put("modelsDir", modelsDir.absolutePath)
    }

    @Synchronized
    fun unload() {
        // M2/M3 接入 OrtSession 后在此释放；当前无会话，直接成功。
    }
}
