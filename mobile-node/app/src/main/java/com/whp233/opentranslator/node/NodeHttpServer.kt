package com.whp233.opentranslator.node

import android.os.Build
import fi.iki.elonen.NanoHTTPD
import org.json.JSONArray
import org.json.JSONObject
import java.io.File

/**
 * 与 Termux Python worker 同协议的 HTTP 服务。
 *
 * 接口：
 * - GET  /health   匿名可访问，返回 authRequired/authOk 与真实能力清单
 * - POST /detect   CTD 切框（ONNX，返回 boxes + 掩码 PNG dataUrl）
 * - POST /inpaint  LaMa 修图（纯色气泡直接填色，复杂背景跑 ONNX）
 * - POST /crops    按框裁切原图送 OCR
 * - POST /unload   释放两个模型会话
 *
 * 鉴权：局域网模式下校验 X-Worker-Token；localhost-only 模式不校验。
 * 串行执行：NodeEngine 内部用一把锁串行化，避免两个大模型同时驻留内存。
 */
class NodeHttpServer(
    port: Int,
    localhostOnly: Boolean = true,
    private val expectedToken: String? = null,
    private val filesDir: File,
    private val deviceId: String = "",
    private val engine: NodeEngine = NodeEngine(filesDir)
) : NanoHTTPD(if (localhostOnly) "127.0.0.1" else "0.0.0.0", port) {

    private val maxBodyBytes = 64L * 1024 * 1024

    override fun stop() {
        try { engine.shutdown() } catch (_: Throwable) {}
        super.stop()
    }

    override fun serve(session: IHTTPSession): Response {
        val uri = session.uri.removeSuffix("/")
        return try {
            when {
                session.method == Method.GET && uri == "/health" -> health(session)
                session.method == Method.POST && (uri == "/detect" || uri == "/inpaint" || uri == "/crops" || uri == "/unload") -> {
                    if (!authorized(session)) return unauthorized()
                    val body = readJson(session)
                    when (uri) {
                        "/detect" -> {
                            val img = ImageOps.decodeDataUrl(body.getString("imageBase64"))
                            val out = engine.detect(
                                img,
                                body.optDouble("confThreshold", 0.38).toFloat(),
                                body.optInt("maskDilate", 3),
                                body.optBoolean("denoiseScreentone", false)
                            )
                            json(200, out)
                        }
                        "/inpaint" -> {
                            val img = ImageOps.decodeDataUrl(body.getString("imageBase64"))
                            val mask = ImageOps.decodeMaskDataUrl(body.optString("maskBase64", ""), img.w, img.h)
                            val out = engine.inpaint(
                                img, mask, parseBoxes(body.optJSONArray("boxes")),
                                body.optInt("padPx", 96), body.optInt("dilatePx", 2)
                            )
                            json(200, out)
                        }
                        "/crops" -> {
                            val img = ImageOps.decodeDataUrl(body.getString("imageBase64"))
                            val crops = engine.crops(
                                img, parseBoxes(body.optJSONArray("boxes")),
                                body.optDouble("padRatio", 0.05).toFloat()
                            )
                            json(200, JSONObject().put("crops", crops))
                        }
                        else -> {
                            engine.unload()
                            json(200, JSONObject().put("ok", true))
                        }
                    }
                }
                else -> json(404, JSONObject().put("error", "Not Found"))
            }
        } catch (e: Exception) {
            json(500, JSONObject().put("error", e.message ?: e.javaClass.simpleName))
        }
    }

    private fun parseBoxes(arr: JSONArray?): List<NodeEngine.BoxIn> {
        if (arr == null) return emptyList()
        val out = ArrayList<NodeEngine.BoxIn>()
        for (i in 0 until arr.length()) {
            val o = arr.optJSONObject(i) ?: continue
            out.add(NodeEngine.BoxIn(
                o.optDouble("x", 0.0).toFloat(),
                o.optDouble("y", 0.0).toFloat(),
                o.optDouble("w", 0.0).toFloat(),
                o.optDouble("h", 0.0).toFloat()
            ))
        }
        return out
    }

    private fun health(session: IHTTPSession): Response {
        val provided = session.headers["x-worker-token"]?.trim().orEmpty()
        val authRequired = !expectedToken.isNullOrEmpty()
        val authOk = !authRequired || provided == expectedToken
        val caps = JSONArray()
        engine.caps().forEach { caps.put(it) }
        val body = JSONObject()
            .put("ok", true)
            .put("platform", "android")
            .put("machine", "arm64-v8a")
            .put("androidSdk", Build.VERSION.SDK_INT)
            .put("device", "${Build.MANUFACTURER} ${Build.MODEL}")
            .put("lowMemMode", true)
            .put("executionProvider", engine.providerLabel)
            .put("authRequired", authRequired)
            .put("authOk", authOk)
            .put("node", "android-native")
            .put("deviceId", deviceId)
            .put("caps", caps)
            .put("version", BuildConfig.VERSION_NAME)
            .put("models", engine.modelStatus())
        return json(200, body)
    }

    private fun readJson(session: IHTTPSession): JSONObject {
        val len = session.headers["content-length"]?.trim()?.toLongOrNull() ?: 0L
        if (len <= 0) return JSONObject()
        if (len > maxBodyBytes) throw IllegalArgumentException("请求体过大")
        val data = ByteArray(len.toInt())
        var off = 0
        val ins = session.inputStream
        while (off < data.size) {
            val n = ins.read(data, off, data.size - off)
            if (n < 0) break
            off += n
        }
        val text = String(data, 0, off, Charsets.UTF_8)
        return JSONObject(text)
    }

    private fun authorized(session: IHTTPSession): Boolean {
        if (expectedToken.isNullOrEmpty()) return true
        val provided = session.headers["x-worker-token"]?.trim().orEmpty()
        return provided == expectedToken
    }

    private fun unauthorized(): Response =
        json(401, JSONObject().put("error", "unauthorized: worker token mismatch"))

    private fun json(status: Int, body: JSONObject): Response =
        newFixedLengthResponse(
            Response.Status.lookup(status) ?: Response.Status.OK,
            "application/json",
            body.toString()
        )
}
