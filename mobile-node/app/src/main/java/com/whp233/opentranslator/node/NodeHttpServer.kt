package com.whp233.opentranslator.node

import android.os.Build
import fi.iki.elonen.NanoHTTPD
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.nio.charset.StandardCharsets
import java.security.MessageDigest

/**
 * 手机视觉算力节点 HTTP 服务（单节点懒人版 v1）。
 *
 * 只保留三个无状态张量端点（ADR-16）：
 * - GET  /health  匿名可访问，返回 authRequired/authOk 与真实能力清单
 * - POST /detect  CTD 切框（ONNX，返回 boxes + 掩码 PNG dataUrl）
 * - POST /inpaint LaMa 修图（纯色气泡直接填色，复杂背景跑 ONNX）
 *
 * 鉴权：局域网模式必带 X-Worker-Token（12 位推理令牌，配对时生成）。
 * 串行执行：NodeEngine 内部用一把锁串行化，避免两个大模型同时驻留内存。
 *
 * CORS：电脑页面（http://127.0.0.1:3210 / localhost）直连时跨源调用 /detect、/inpaint；
 * 响应带 Access-Control-Allow-Origin（按请求 Origin 回显，仅 http/https 本机或局域网来源）。
 * NanoHTTPD 2.3.1 对 OPTIONS 直接回 404，这里在 serve() 里拦截成 204 预检响应。
 */
class NodeHttpServer(
    port: Int,
    localhostOnly: Boolean = false,
    private val expectedToken: String? = null,
    private val filesDir: File,
    private val deviceId: String = "",
    private val engine: NodeEngine = NodeEngine(filesDir)
) : NanoHTTPD(if (localhostOnly) "127.0.0.1" else "0.0.0.0", port) {

    private val maxBodyBytes = 64L * 1024 * 1024

    override fun stop() {
        // 先停 HTTP 服务断绝新请求，再关引擎；顺序反了会有请求在引擎关后再建会话泄漏，且同端口重启可能绑不上。
        try { super.stop() } catch (_: Throwable) {}
        try { engine.shutdown() } catch (_: Throwable) {}
    }

    override fun serve(session: IHTTPSession): Response {
        val uri = session.uri.removeSuffix("/")
        val origin = session.headers["origin"]
        // CORS 预检：Chromium 私有网络访问（公网页面 → 局域网）也会带 Access-Control-Request-Private-Network
        if (session.method == Method.OPTIONS) {
            val pre = newFixedLengthResponse(Response.Status.NO_CONTENT, "text/plain", "")
            addCors(pre, origin, session.headers["access-control-request-private-network"])
            return pre
        }
        try {
            val resp: Response = dispatch(session, uri)
            addCors(resp, origin, null)
            return resp
        } catch (e: Exception) {
            val message = e.message ?: e.javaClass.simpleName
            val status = when {
                message.startsWith("image too large:") || message == "请求体过大" -> 413
                e is IllegalArgumentException -> 400
                else -> 500
            }
            val errResp = json(status, JSONObject().put("error", message))
            addCors(errResp, origin, null)
            return errResp
        }
    }

    private fun dispatch(session: IHTTPSession, uri: String): Response {
        if (session.method == Method.GET && uri == "/health") return health(session)
        if (session.method == Method.POST && (uri == "/detect" || uri == "/inpaint")) {
            if (!authorized(session)) return unauthorized()
            val body = readJson(session)
            if (uri == "/detect") {
                val img = ImageOps.decodeDataUrl(body.getString("imageBase64"))
                val out = engine.detect(
                    img,
                    body.optDouble("confThreshold", 0.38).toFloat().coerceIn(0f, 1f),
                    body.optInt("maskDilate", 3).coerceIn(0, 32),
                    body.optBoolean("denoiseScreentone", false)
                )
                return json(200, out)
            }
            val img = ImageOps.decodeDataUrl(body.getString("imageBase64"))
            val mask = ImageOps.decodeMaskDataUrl(body.optString("maskBase64", ""), img.w, img.h)
            val out = engine.inpaint(
                img, mask, parseBoxes(body.optJSONArray("boxes")),
                body.optInt("padPx", 96).coerceIn(0, 512),
                body.optInt("dilatePx", 2).coerceIn(0, 32)
            )
            return json(200, out)
        }
        return json(404, JSONObject().put("error", "Not Found"))
    }

    /** 仅允许 http/https 来源回显 Origin；其余（无 Origin / 非法 scheme）不加头。 */
    private fun addCors(resp: Response, origin: String?, requestPrivateNetwork: String?) {
        val o = origin?.trim().orEmpty()
        if (o.startsWith("http://") || o.startsWith("https://")) {
            resp.addHeader("Access-Control-Allow-Origin", o)
            resp.addHeader("Vary", "Origin")
            resp.addHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
            resp.addHeader("Access-Control-Allow-Headers", "Content-Type, X-Worker-Token")
            resp.addHeader("Access-Control-Max-Age", "600")
            if (!requestPrivateNetwork.isNullOrBlank()) {
                resp.addHeader("Access-Control-Allow-Private-Network", "true")
            }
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
        val authed = !authRequired || constantTimeEquals(provided, expectedToken ?: "")
        val body = JSONObject()
            .put("ok", true)
            .put("node", "android-native")
            .put("authRequired", authRequired)
        if (!authed) {
            // 未鉴权只回最小信息：不回报猜测结果（authOk 预言机），不泄漏 deviceId/路径/机型/已装模型。
            return json(200, body)
        }
        val caps = JSONArray()
        engine.caps().forEach { caps.put(it) }
        body.put("platform", "android")
            .put("machine", "arm64-v8a")
            .put("androidSdk", Build.VERSION.SDK_INT)
            .put("device", "${Build.MANUFACTURER} ${Build.MODEL}")
            .put("lowMemMode", true)
            .put("executionProvider", engine.providerLabel)
            .put("authOk", authed)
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
        return constantTimeEquals(provided, expectedToken)
    }

    /** 常量时间比较：避免按前缀逐字符猜测命中的时序侧信道。 */
    private fun constantTimeEquals(provided: String, expected: String): Boolean =
        MessageDigest.isEqual(
            provided.toByteArray(StandardCharsets.UTF_8),
            expected.toByteArray(StandardCharsets.UTF_8)
        )

    private fun unauthorized(): Response =
        json(401, JSONObject().put("error", "unauthorized: worker token mismatch"))

    private fun json(status: Int, body: JSONObject): Response =
        newFixedLengthResponse(
            Response.Status.lookup(status) ?: Response.Status.OK,
            "application/json",
            body.toString()
        )
}
