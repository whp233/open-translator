package com.whp233.agentnode

import android.content.Context
import android.os.SystemClock
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import org.mozilla.javascript.BaseFunction
import org.mozilla.javascript.Context as RhinoContext
import org.mozilla.javascript.ContextFactory
import org.mozilla.javascript.RhinoException
import org.mozilla.javascript.Scriptable
import org.mozilla.javascript.ScriptableObject
import org.mozilla.javascript.Undefined
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.InputStream
import java.io.InputStreamReader
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import kotlin.concurrent.thread

class JobCanceled : Exception("canceled")
class JobTimedOut : Exception("timeout")

/**
 * 手机端工具执行器。工具清单（与 broker/README 的协议一致）：
 *   sh      在 App 私有工作区跑 /system/bin/sh（toybox），流式回传 stdout/stderr
 *   sysinfo 设备信息（CPU/内存/电量/温度/网络/存储）
 *   bench   固定基准：SHA-256 吞吐 + 长整型循环
 *   js      Rhino 跑一段 JS（带超时与指令数看门狗），可读 input
 *   fetch   手机侧发 HTTP 请求（可保存到工作区）
 *   put/get 与电脑互传文件（put 由电脑 push 触发，get 由电脑 pull 触发）
 */
class ToolRunner(private val ctx: Context, private val api: NodeApi, private val jobId: String) {
    private val workspace: File by lazy { File(ctx.filesDir, "workspace").apply { mkdirs() } }

    suspend fun run(tool: String, args: JSONObject, timeoutSec: Int): JSONObject = withContext(Dispatchers.IO) {
        val startedAt = SystemClock.elapsedRealtime()
        var ok = false
        var exitCode = 0
        var error: String? = null
        var stdout = ""
        var stderr = ""
        val artifacts = JSONArray()
        try {
            when (tool) {
                "sh" -> {
                    val r = runSh(args, timeoutSec)
                    ok = r.exit == 0
                    exitCode = r.exit
                    stdout = r.stdout
                    stderr = r.stderr
                }
                "sysinfo" -> { stdout = Sys.sysinfo(ctx).toString(2); ok = true }
                "bench" -> { stdout = runBench(args); ok = true }
                "js" -> { stdout = runJs(args, timeoutSec); ok = true }
                "fetch" -> { stdout = runFetch(args); ok = true }
                "put" -> { stdout = runPut(args); ok = true }
                "get" -> {
                    val meta = runGet(args)
                    artifacts.put(meta)
                    stdout = meta.toString()
                    ok = true
                }
                else -> { ok = false; exitCode = 127; error = "unknown_tool" }
            }
        } catch (e: JobCanceled) {
            ok = false; error = "canceled"; exitCode = 130
        } catch (e: JobTimedOut) {
            ok = false; error = "timeout"; exitCode = 124
        } catch (e: Exception) {
            ok = false; error = (e.message ?: e.javaClass.simpleName); exitCode = 1
        }
        val out = JSONObject()
            .put("jobId", jobId)
            .put("ok", ok)
            .put("exitCode", exitCode)
            .put("stdout", stdout)
            .put("stderr", stderr)
            .put("artifacts", artifacts)
            .put("durationMs", SystemClock.elapsedRealtime() - startedAt)
        if (error != null) out.put("error", error)
        out
    }

    // ── sh ──

    private data class ShResult(val exit: Int, val stdout: String, val stderr: String)

    private suspend fun runSh(args: JSONObject, timeoutSec: Int): ShResult {
        val cmd = args.optString("cmd", "")
        if (cmd.isBlank()) throw IllegalArgumentException("cmd required")
        val ws = workspace.canonicalFile
        val dir = File(ws, args.optString("cwd", "")).canonicalFile
        if (dir != ws && !dir.path.startsWith(ws.path + File.separator)) throw IllegalArgumentException("cwd escapes workspace")
        if (!dir.exists()) dir.mkdirs()

        val pb = ProcessBuilder("/system/bin/sh", "-c", cmd)
        pb.directory(dir)
        pb.redirectErrorStream(false)
        val env = pb.environment()
        env["PATH"] = "/system/bin:/system/xbin:/product/bin:/apex/com.android.runtime/bin"
        env["HOME"] = ws.absolutePath
        env["TMPDIR"] = ctx.cacheDir.absolutePath
        val p = pb.start()

        val queue = LinkedBlockingQueue<Pair<String, String>>()
        val tOut = thread(name = "an-stdout") { pump(p.inputStream, "stdout", queue) }
        val tErr = thread(name = "an-stderr") { pump(p.errorStream, "stderr", queue) }

        val sbOut = StringBuilder()
        val sbErr = StringBuilder()
        val pending = StringBuilder()
        var pendingType = "stdout"
        val deadline = SystemClock.elapsedRealtime() + timeoutSec * 1000L
        var exit: Int? = null
        var lastEmit = 0L
        var lastCancel = 0L
        var canceled = false
        var timedOut = false

        while (exit == null) {
            var ev = queue.poll(50, TimeUnit.MILLISECONDS)
            while (ev != null) {
                val kind = ev.first
                val s = ev.second
                val sb = if (kind == "stdout") sbOut else sbErr
                if (sb.length < 380000) sb.append(s)
                if (pending.isNotEmpty() && pendingType != kind) {
                    if (emit(pendingType, pending.toString())) canceled = true
                    pending.setLength(0)
                }
                pendingType = kind
                pending.append(s)
                ev = queue.poll()
            }
            val now = SystemClock.elapsedRealtime()
            if (pending.isNotEmpty() && (now - lastEmit > 200 || pending.length > 16000)) {
                if (emit(pendingType, pending.toString())) canceled = true
                pending.setLength(0)
                lastEmit = now
            }
            if (p.waitFor(10, TimeUnit.MILLISECONDS)) {
                exit = p.exitValue()
                break
            }
            if (now > deadline) {
                timedOut = true
                p.destroyForcibly()
                p.waitFor(1200, TimeUnit.MILLISECONDS)
                exit = if (p.isAlive) -1 else p.exitValue()
                break
            }
            if (now - lastCancel > 700) {
                lastCancel = now
                if (api.cancelRequested(jobId)) {
                    canceled = true
                    p.destroyForcibly()
                    p.waitFor(1200, TimeUnit.MILLISECONDS)
                    exit = if (p.isAlive) -1 else p.exitValue()
                    break
                }
            }
        }

        tOut.join(500)
        tErr.join(500)
        // 把队列里残留的输出冲干净
        while (true) {
            val ev = queue.poll() ?: break
            val sb = if (ev.first == "stdout") sbOut else sbErr
            if (sb.length < 380000) sb.append(ev.second)
            pendingType = ev.first
            pending.append(ev.second)
        }
        if (pending.isNotEmpty()) emit(pendingType, pending.toString())

        if (canceled) throw JobCanceled()
        if (timedOut) throw JobTimedOut()
        return ShResult(exit ?: -1, sbOut.toString(), sbErr.toString())
    }

    private fun pump(ins: InputStream, kind: String, queue: LinkedBlockingQueue<Pair<String, String>>) {
        try {
            InputStreamReader(ins, Charsets.UTF_8).use { r ->
                val buf = CharArray(4096)
                while (true) {
                    val n = r.read(buf)
                    if (n < 0) break
                    if (n > 0) queue.put(kind to String(buf, 0, n))
                }
            }
        } catch (_: Exception) { }
    }

    private suspend fun emit(type: String, data: String): Boolean {
        if (data.isEmpty()) return false
        return api.event(jobId, type, data)
    }

    // ── bench ──

    private suspend fun runBench(args: JSONObject): String {
        val seconds = args.optInt("seconds", 4).coerceIn(1, 30)
        val buf = ByteArray(1 shl 20) { (it and 0x7f).toByte() }
        val md = MessageDigest.getInstance("SHA-256")
        var hashed = 0L
        var t = System.nanoTime()
        val shaEnd = t + seconds * 450_000_000L
        while (System.nanoTime() < shaEnd) {
            md.update(buf)
            hashed += buf.size
        }
        var elapsed = (System.nanoTime() - t) / 1e9
        val shaMbps = (hashed / 1e6) / maxOf(elapsed, 0.001)

        var acc = 1125899906842597L
        var ops = 0L
        t = System.nanoTime()
        val loopEnd = t + seconds * 450_000_000L
        var lastCancel = SystemClock.elapsedRealtime()
        while (System.nanoTime() < loopEnd) {
            var i = 0
            while (i < 200000) {
                acc = acc * 6364136223846793005L + 1442695040888963407L
                i++
            }
            ops += 200000
            val nowMs = SystemClock.elapsedRealtime()
            if (nowMs - lastCancel > 600) {
                lastCancel = nowMs
                if (api.cancelRequested(jobId)) throw JobCanceled()
            }
        }
        elapsed = (System.nanoTime() - t) / 1e9
        val loopMops = (ops / 1e6) / maxOf(elapsed, 0.001)
        return JSONObject()
            .put("seconds", seconds)
            .put("cores", Runtime.getRuntime().availableProcessors())
            .put("sha256Mbps", round1(shaMbps))
            .put("loopMops", round1(loopMops))
            .put("checksum", acc)
            .toString(2)
    }

    private fun round1(v: Double): Double = Math.round(v * 10.0) / 10.0

    // ── js（Rhino，带超时看门狗）──

    private suspend fun runJs(args: JSONObject, timeoutSec: Int): String {
        val code = args.optString("code", "")
        if (code.isBlank()) throw IllegalArgumentException("code required")
        val stdin = args.optString("stdin", "")
        val deadline = System.currentTimeMillis() + timeoutSec * 1000L
        val printed = StringBuilder()
        val factory = object : ContextFactory() {
            override fun makeContext(): RhinoContext {
                val c = super.makeContext()
                c.optimizationLevel = -1
                c.instructionObserverThreshold = 10000
                return c
            }

            override fun observeInstructionCount(cx: RhinoContext, instructionCount: Int) {
                if (System.currentTimeMillis() > deadline) throw JobTimedOut()
            }
        }
        val cx = factory.enterContext()
        try {
            val scope = cx.initStandardObjects()
            val printFn = object : BaseFunction() {
                override fun call(cx2: RhinoContext?, scope2: Scriptable?, thisObj: Scriptable?, args: Array<out Any>?): Any? {
                    val text = (args ?: emptyArray()).joinToString(" ") { RhinoContext.toString(it) }
                    if (printed.length < 60000) printed.append(text).append('\n')
                    return Undefined.instance
                }
            }
            ScriptableObject.putProperty(scope, "print", printFn)
            ScriptableObject.putProperty(scope, "input", stdin)
            val result = cx.evaluateString(scope, code, "job.js", 1, null)
            val rv: Any = if (result == null || result is Undefined) JSONObject.NULL else RhinoContext.toString(result)
            return JSONObject().put("result", rv).put("output", printed.toString()).toString()
        } catch (e: JobTimedOut) {
            throw e
        } catch (e: RhinoException) {
            throw IllegalStateException("js error: " + e.details())
        } finally {
            RhinoContext.exit()
        }
    }

    // ── fetch ──

    private fun runFetch(args: JSONObject): String {
        val urlStr = args.optString("url", "")
        if (urlStr.isBlank()) throw IllegalArgumentException("url required")
        val conn = URL(urlStr).openConnection() as HttpURLConnection
        conn.connectTimeout = 8000
        conn.readTimeout = 20000
        conn.instanceFollowRedirects = true
        conn.setRequestProperty("User-Agent", "AgentNode/" + BuildConfig.VERSION_NAME)
        val code = conn.responseCode
        val ctype = conn.contentType ?: ""
        val ins = if (code in 200..299) conn.inputStream else conn.errorStream
        val save = args.optString("save", "")
        if (save.isNotBlank()) {
            val f = resolve(save)
            f.parentFile?.mkdirs()
            val md = MessageDigest.getInstance("SHA-256")
            var total = 0L
            ins?.use { i ->
                f.outputStream().use { o ->
                    val b = ByteArray(65536)
                    while (true) {
                        val n = i.read(b)
                        if (n < 0) break
                        o.write(b, 0, n)
                        md.update(b, 0, n)
                        total += n
                    }
                }
            }
            return JSONObject().put("status", code).put("contentType", ctype).put("bytes", total).put("saved", save).put("sha256", hex(md.digest())).toString()
        }
        val max = 512 * 1024
        val buf = ByteArrayOutputStream()
        ins?.use { i ->
            val b = ByteArray(8192)
            while (buf.size() < max) {
                val n = i.read(b, 0, minOf(b.size, max - buf.size()))
                if (n < 0) break
                buf.write(b, 0, n)
            }
        }
        val bytes = buf.toByteArray()
        return JSONObject().put("status", code).put("contentType", ctype).put("bytes", bytes.size).put("truncated", buf.size() >= max).put("body", String(bytes, Charsets.UTF_8)).toString()
    }

    // ── put / get ──

    private fun runPut(args: JSONObject): String {
        val blobId = args.optString("blobId", "")
        if (blobId.isBlank()) throw IllegalArgumentException("blobId required")
        val dest = args.optString("dest", "upload.bin").ifBlank { "upload.bin" }
        val f = resolve(dest)
        f.parentFile?.mkdirs()
        val total = api.getBlobTo(blobId, f)
        return JSONObject().put("path", dest).put("bytes", total).toString()
    }

    private fun runGet(args: JSONObject): JSONObject {
        val rel = args.optString("path", "")
        if (rel.isBlank()) throw IllegalArgumentException("path required")
        val f = resolve(rel)
        if (!f.exists() || f.isDirectory) throw IllegalArgumentException("file not found: " + rel)
        val bytes = f.readBytes()
        api.putArtifact(jobId, f.name, bytes)
        return JSONObject().put("name", f.name).put("size", bytes.size).put("sha256", hex(MessageDigest.getInstance("SHA-256").digest(bytes)))
    }

    // ── 路径与哈希 ──

    private fun resolve(rel: String): File {
        val ws = workspace.canonicalFile
        val f = File(ws, rel).canonicalFile
        if (f != ws && !f.path.startsWith(ws.path + File.separator)) throw IllegalArgumentException("path escapes workspace: " + rel)
        return f
    }

    private fun hex(bytes: ByteArray): String {
        val sb = StringBuilder(bytes.size * 2)
        for (b in bytes) sb.append(String.format("%02x", b))
        return sb.toString()
    }
}
