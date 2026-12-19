package com.whp233.opentranslator.node

import org.json.JSONArray
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.Inet4Address
import java.net.NetworkInterface
import java.net.URL
import java.security.SecureRandom

/**
 * 扫码配对客户端：解析电脑端「连接手机（扫码配对）」二维码 payload，
 * 向电脑的临时配对通道逐 IP 尝试 claim，拿到模型下载令牌（modelToken）与模型清单。
 * 所有网络调用均为阻塞式，调用方放在 Dispatchers.IO 执行。
 */
object PairClient {

    data class ModelEntry(
        val name: String,
        val label: String,
        val approxMB: Int,
        val exists: Boolean,
        val size: Long,
        val sha256: String,
    )

    data class QrPayload(val ips: List<String>, val port: Int, val secret: String, val serverHint: String)

    data class ClaimResult(
        val serverName: String,
        val baseUrl: String,
        val modelToken: String,
        val models: List<ModelEntry>,
    )

    /** 服务器以非 200 明确拒绝了配对（二维码过期 / 配对码不匹配等），原文透传以便区分网络问题。 */
    class PairClaimException(
        val serverError: String,
        val statusCode: Int,
    ) : Exception("服务器拒绝配对（HTTP $statusCode）：$serverError")

    fun parseQr(text: String): QrPayload? = try {
        val root = JSONObject(text)
        if (root.optInt("v") != 1 || root.optString("t") != "ot-pair") {
            null
        } else {
            val arr = root.optJSONArray("ips")
            val ips = ArrayList<String>()
            if (arr != null) for (i in 0 until arr.length()) ips.add(arr.getString(i))
            val secret = root.optString("secret")
            val port = root.optInt("port", 0)
            if (ips.isEmpty() || secret.length < 16 || port !in 1..65535) null
            else QrPayload(ips, port, secret, root.optString("name"))
        }
    } catch (e: Exception) {
        null
    }

    /**
     * 逐 IP 尝试注册（二维码里可能带多块网卡地址；末尾的 127.0.0.1 是 adb reverse 的 USB 兜底），
     * 第一个 200 且 ok=true 即胜出。某地址被服务器明确拒绝时记下原文并继续试其他地址；
     * 全部连接级失败才返回 null 交由 UI 提示网络/防火墙问题。
     */
    fun claim(payload: QrPayload, node: JSONObject): ClaimResult? {
        var firstRefusal: PairClaimException? = null
        for (ip in payload.ips) {
            val base = "http://$ip:${payload.port}"
            try {
                val conn = (URL("$base/pair/claim").openConnection() as HttpURLConnection).apply {
                    requestMethod = "POST"
                    connectTimeout = 4000
                    readTimeout = 10000
                    doOutput = true
                    setRequestProperty("Content-Type", "application/json; charset=utf-8")
                }
                try {
                    val body = JSONObject().put("secret", payload.secret).put("node", node).toString()
                    conn.outputStream.use { it.write(body.toByteArray(Charsets.UTF_8)) }
                    val code = conn.responseCode
                    if (code == 200) {
                        val resp = conn.inputStream.bufferedReader(Charsets.UTF_8).readText()
                        val obj = JSONObject(resp)
                        if (obj.optBoolean("ok")) {
                            return ClaimResult(
                                serverName = obj.optString("serverName", "电脑"),
                                baseUrl = base,
                                modelToken = obj.optString("modelToken"),
                                models = parseModels(obj.optJSONArray("models")),
                            )
                        }
                        if (firstRefusal == null) {
                            firstRefusal = PairClaimException(
                                obj.optString("error", "服务器返回的响应无法识别").ifBlank { "服务器返回的响应无法识别" },
                                code
                            )
                        }
                    } else {
                        val errBody = readErrorStream(conn)
                        if (firstRefusal == null) {
                            firstRefusal = PairClaimException(parseError(errBody, "服务器拒绝配对（HTTP $code）"), code)
                        }
                    }
                } finally {
                    conn.disconnect()
                }
            } catch (e: Exception) {
                // 连接级失败或响应不可解析，尝试下一个地址
            }
        }
        if (firstRefusal != null) throw firstRefusal
        return null
    }

    private fun parseModels(arr: JSONArray?): List<ModelEntry> {
        if (arr == null) return emptyList()
        val out = ArrayList<ModelEntry>()
        for (i in 0 until arr.length()) {
            val o = arr.optJSONObject(i) ?: continue
            val name = o.optString("name")
            if (name.isBlank()) continue
            out.add(ModelEntry(
                name = name,
                label = o.optString("label", name),
                approxMB = o.optInt("approxMB", 0),
                exists = o.optBoolean("exists", false),
                size = o.optLong("size", 0),
                sha256 = o.optString("sha256", ""),
            ))
        }
        return out
    }

    private fun readErrorStream(conn: HttpURLConnection): String = try {
        (conn.errorStream ?: conn.inputStream)?.bufferedReader(Charsets.UTF_8)?.readText().orEmpty()
    } catch (e: Exception) {
        ""
    }

    /** 电脑通道拒绝时回 {"error":"…"}；解析不到就把整段原文带回去。 */
    private fun parseError(bodyText: String, fallback: String): String {
        if (bodyText.isBlank()) return fallback
        return try {
            JSONObject(bodyText).optString("error").ifBlank { bodyText.trim() }
        } catch (e: Exception) {
            bodyText.trim()
        }
    }

    /** 手机在局域网中的 IPv4；没有 Wi-Fi/热点时返回 null。 */
    fun selfIpv4(): String? = try {
        NetworkInterface.getNetworkInterfaces().toList()
            .flatMap { it.inetAddresses.toList() }
            .filterIsInstance<Inet4Address>()
            .firstOrNull { !it.isLoopbackAddress }
            ?.hostAddress
    } catch (e: Exception) {
        null
    }

    /**
     * 本机推理令牌（X-Worker-Token）：12 位、去掉易混字符。
     * 电脑端配对校验要求至少 8 位，且两端只保存、不进 URL。
     */
    fun randomToken(): String {
        val alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
        val rnd = SecureRandom()
        return (1..12).map { alphabet[rnd.nextInt(alphabet.length)] }.joinToString("")
    }
}
