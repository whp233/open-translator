package com.whp233.opentranslator.node

import android.os.Build
import fi.iki.elonen.NanoHTTPD
import org.json.JSONObject
import java.io.File
import java.util.concurrent.Executors

/**
 * 与 Termux Python worker 同协议的 HTTP 服务。
 *
 * 接口（与 PC 侧 vision-client.js 约定一致）：
 * - GET  /health   匿名可访问，返回 authRequired/authOk（M0 已实现）
 * - POST /detect   M2：CTD 切框（未实现时返回 501，PC 侧会报错提示，不会静默误用）
 * - POST /inpaint  M3：LaMa 修图
 * - POST /crops    M1：按框裁切原图送 OCR
 * - POST /unload   释放两个模型会话（M2/M3 后有效，当前为 no-op 成功）
 *
 * 鉴权：局域网模式下校验 X-Worker-Token；localhost-only 模式不校验。
 * 串行执行：detect/inpaint/crops 共用单线程池，对齐 Python 版 ENGINE._lock 语义，
 * 避免手机上两个大模型同时驻留内存。
 */
class NodeHttpServer(
    port: Int,
    localhostOnly: Boolean = true,
    private val expectedToken: String? = null,
    private val filesDir: File,
    private val deviceId: String = "",
    private val engine: NodeEngine = NodeEngine(filesDir)
) : NanoHTTPD(if (localhostOnly) "127.0.0.1" else "0.0.0.0", port) {

    private val serial = Executors.newSingleThreadExecutor { r ->
        Thread(r, "ot-node-serial").apply { isDaemon = true }
    }

    override fun stop() {
        serial.shutdownNow()
        super.stop()
    }

    override fun serve(session: IHTTPSession): Response {
        val uri = session.uri.removeSuffix("/")
        return try {
            when {
                session.method == Method.GET && uri == "/health" -> health(session)
                session.method == Method.POST && uri == "/unload" -> {
                    if (!authorized(session)) return unauthorized()
                    serial.submit { engine.unload() }
                    json(200, JSONObject().put("ok", true))
                }
                session.method == Method.POST && uri == "/detect" -> {
                    if (!authorized(session)) return unauthorized()
                    notImplemented("detect", "M2")
                }
                session.method == Method.POST && uri == "/inpaint" -> {
                    if (!authorized(session)) return unauthorized()
                    notImplemented("inpaint", "M3")
                }
                session.method == Method.POST && uri == "/crops" -> {
                    if (!authorized(session)) return unauthorized()
                    notImplemented("crops", "M1")
                }
                else -> json(404, JSONObject().put("error", "Not Found"))
            }
        } catch (e: Exception) {
            json(500, JSONObject().put("error", e.message ?: e.javaClass.simpleName))
        }
    }

    private fun health(session: IHTTPSession): Response {
        val provided = session.headers["x-worker-token"]?.trim().orEmpty()
        val authRequired = !expectedToken.isNullOrEmpty()
        val authOk = !authRequired || provided == expectedToken
        val body = JSONObject()
            .put("ok", true)
            .put("platform", "android")
            .put("machine", "arm64-v8a")
            .put("androidSdk", Build.VERSION.SDK_INT)
            .put("device", "${Build.MANUFACTURER} ${Build.MODEL}")
            .put("lowMemMode", true)
            .put("executionProvider", "CPUExecutionProvider")
            .put("authRequired", authRequired)
            .put("authOk", authOk)
            .put("node", "android-native")
            .put("deviceId", deviceId)
            // 能力清单：电脑端据此决定能否把对应任务派给本节点（M0 仅健康检查）
            .put("caps", org.json.JSONArray().put("health"))
            .put("version", BuildConfig.VERSION_NAME)
            .put("models", engine.modelStatus())
        return json(200, body)
    }

    private fun authorized(session: IHTTPSession): Boolean {
        if (expectedToken.isNullOrEmpty()) return true
        val provided = session.headers["x-worker-token"]?.trim().orEmpty()
        return provided == expectedToken
    }

    private fun unauthorized(): Response =
        json(401, JSONObject().put("error", "unauthorized: worker token mismatch"))

    private fun notImplemented(name: String, milestone: String): Response =
        json(501, JSONObject()
            .put("error", "not implemented yet (milestone $milestone)")
            .put("endpoint", name))

    private fun json(status: Int, body: JSONObject): Response =
        newFixedLengthResponse(
            Response.Status.lookup(status) ?: Response.Status.OK,
            "application/json",
            body.toString()
        )
}
