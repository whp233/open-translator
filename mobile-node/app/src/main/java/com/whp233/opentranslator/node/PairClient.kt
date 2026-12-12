package com.whp233.opentranslator.node

import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.Inet4Address
import java.net.NetworkInterface
import java.net.URL
import java.security.SecureRandom

/**
 * 扫码配对客户端：解析电脑端「生成配对二维码」的 payload，
 * 向电脑局域网配对网关逐 IP 尝试 claim，拿到节点注册结果与模型下载令牌。
 * 所有网络调用均为阻塞式，调用方放在 Dispatchers.IO 执行。
 */
object PairClient {

    data class QrPayload(val ips: List<String>, val port: Int, val secret: String, val serverHint: String)

    data class ClaimResult(val serverName: String, val lanUrl: String, val lanToken: String)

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
     * 逐 IP 尝试注册（二维码里可能带多块网卡地址，如 v2ray 虚拟网卡），
     * 第一个 200 即胜出；全部失败返回 null。
     */
    fun claim(payload: QrPayload, node: JSONObject): ClaimResult? {
        for (ip in payload.ips) {
            val base = "http://$ip:${payload.port}"
            try {
                val conn = (URL("$base/pair/claim").openConnection() as HttpURLConnection).apply {
                    requestMethod = "POST"
                    connectTimeout = 4000
                    readTimeout = 8000
                    doOutput = true
                    setRequestProperty("Content-Type", "application/json; charset=utf-8")
                }
                try {
                    val body = JSONObject().put("secret", payload.secret).put("node", node).toString()
                    conn.outputStream.use { it.write(body.toByteArray(Charsets.UTF_8)) }
                    if (conn.responseCode == 200) {
                        val resp = conn.inputStream.bufferedReader(Charsets.UTF_8).readText()
                        val obj = JSONObject(resp)
                        if (obj.optBoolean("ok")) {
                            return ClaimResult(
                                serverName = obj.optString("serverName", "电脑"),
                                lanUrl = base,
                                lanToken = obj.optString("lanToken"),
                            )
                        }
                    }
                } finally {
                    conn.disconnect()
                }
            } catch (e: Exception) {
                // 该地址不可达，尝试下一个
            }
        }
        return null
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

    /** 与电脑端 Python worker 相同字符表的 6 位配对码（去掉易混字符）。 */
    fun randomToken(): String {
        val alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
        val rnd = SecureRandom()
        return (1..6).map { alphabet[rnd.nextInt(alphabet.length)] }.joinToString("")
    }
}
