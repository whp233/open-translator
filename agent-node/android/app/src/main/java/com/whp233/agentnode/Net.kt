package com.whp233.agentnode

import org.json.JSONObject
import java.io.File
import java.io.IOException
import java.net.HttpURLConnection
import java.net.SocketTimeoutException
import java.net.URL
import java.net.URLEncoder

/** 手机端协议客户端：短连接 + 长轮询（HttpURLConnection，无第三方网络库）。 */
class NodeApi(val baseUrl: String, private val token: String) {

    private fun enc(s: String): String = URLEncoder.encode(s, "UTF-8")

    private fun open(path: String, method: String, readTimeoutMs: Int): HttpURLConnection {
        val c = URL(baseUrl + path).openConnection() as HttpURLConnection
        c.requestMethod = method
        c.connectTimeout = 2500
        c.readTimeout = readTimeoutMs
        c.useCaches = false
        c.setRequestProperty("X-Node-Token", token)
        c.setRequestProperty("Accept", "application/json")
        c.setRequestProperty("Connection", "keep-alive")
        return c
    }

    private fun textOf(c: HttpURLConnection): String {
        val code = c.responseCode
        val ins = if (code in 200..299) c.inputStream else c.errorStream
        val text = ins?.bufferedReader(Charsets.UTF_8)?.use { it.readText() } ?: ""
        if (code !in 200..299) throw IOException("HTTP " + code + " " + text.take(100))
        return text
    }

    private fun post(path: String, body: JSONObject, readTimeoutMs: Int): String {
        val c = open(path, "POST", readTimeoutMs)
        val bytes = body.toString().toByteArray(Charsets.UTF_8)
        c.doOutput = true
        c.setRequestProperty("Content-Type", "application/json; charset=utf-8")
        c.setFixedLengthStreamingMode(bytes.size)
        c.outputStream.use { it.write(bytes) }
        return textOf(c)
    }

    fun hello(body: JSONObject): JSONObject = JSONObject(post("/v1/hello", body, 6000))

    /** 长轮询：返回 null 表示这一轮没有任务（正常）；网络异常向上抛。 */
    fun poll(nodeId: String, waitSec: Int): JSONObject? {
        val c = open("/v1/poll?nodeId=" + enc(nodeId) + "&wait=" + waitSec, "GET", (waitSec + 12) * 1000)
        return try {
            JSONObject(textOf(c))
        } catch (e: SocketTimeoutException) {
            null
        }
    }

    /** 上报进度；返回 true 表示电脑端要求取消。网络错误不打断任务。 */
    fun event(jobId: String, type: String, data: String): Boolean {
        return try {
            val s = post("/v1/event", JSONObject().put("jobId", jobId).put("type", type).put("data", data), 6000)
            JSONObject(s).optBoolean("cancel", false)
        } catch (_: Exception) {
            false
        }
    }

    fun result(body: JSONObject): Boolean {
        return try {
            post("/v1/result", body, 15000)
            true
        } catch (_: Exception) {
            false
        }
    }

    fun cancelRequested(jobId: String): Boolean {
        return try {
            val c = open("/v1/job-cancel?jobId=" + enc(jobId), "GET", 3000)
            JSONObject(textOf(c)).optBoolean("cancel", false)
        } catch (_: Exception) {
            false
        }
    }

    fun putArtifact(jobId: String, name: String, bytes: ByteArray): JSONObject {
        val c = open("/v1/artifact?jobId=" + enc(jobId) + "&name=" + enc(name), "PUT", 60000)
        c.doOutput = true
        c.setRequestProperty("Content-Type", "application/octet-stream")
        c.setFixedLengthStreamingMode(bytes.size)
        c.outputStream.use { it.write(bytes) }
        return JSONObject(textOf(c))
    }

    fun getBlobTo(blobId: String, out: File): Long {
        val c = open("/v1/blob?id=" + enc(blobId), "GET", 120000)
        if (c.responseCode !in 200..299) throw IOException("HTTP " + c.responseCode)
        var total = 0L
        c.inputStream.use { ins ->
            out.outputStream().use { os ->
                val buf = ByteArray(64 * 1024)
                while (true) {
                    val n = ins.read(buf)
                    if (n < 0) break
                    os.write(buf, 0, n)
                    total += n
                }
            }
        }
        return total
    }
}
