package com.whp233.agentnode

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.net.wifi.WifiManager
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import android.os.SystemClock
import androidx.core.app.NotificationCompat
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject

/**
 * 常驻节点服务：
 *  - 前台服务（specialUse）：Android 15+ 的 dataSync 每天只有 6 小时，specialUse 才适合 24x7
 *  - WakeLock + WifiLock：锁屏后不断网
 *  - 循环：hello → 长轮询任务 → 执行 → 回传结果；任何网络异常退避重连
 */
class NodeService : Service() {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    @Volatile private var alive = true
    private var wakeLock: PowerManager.WakeLock? = null
    private var wifiLock: WifiManager.WifiLock? = null
    private var lastNotifText = ""

    override fun onCreate() {
        super.onCreate()
        createChannel()
        startForegroundCompat()
        acquireLocks()
        NodeState.update {
            it.copy(
                device = Sys.deviceName(),
                android = "Android " + Build.VERSION.RELEASE,
                cores = Runtime.getRuntime().availableProcessors(),
                battery = Sys.batteryLevel(this).takeIf { b -> b >= 0 },
                charging = Sys.isCharging(this),
                tempC = Sys.tempC(this),
            )
        }
        scope.launch { loop() }
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int = START_STICKY

    override fun onDestroy() {
        alive = false
        scope.cancel()
        releaseLocks()
        NodeState.update { it.copy(online = false, current = null) }
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null

    private fun startForegroundCompat() {
        val n = buildNotification("等待电脑任务")
        if (Build.VERSION.SDK_INT >= 34) {
            startForeground(NOTIF_ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE)
        } else {
            startForeground(NOTIF_ID, n)
        }
    }

    private fun acquireLocks() {
        try {
            val pm = getSystemService(Context.POWER_SERVICE) as PowerManager
            wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "AgentNode:wakelock").apply {
                setReferenceCounted(false)
                acquire()
            }
        } catch (_: Exception) { }
        try {
            val wm = applicationContext.getSystemService(Context.WIFI_SERVICE) as WifiManager
            @Suppress("DEPRECATION")
            wifiLock = wm.createWifiLock(WifiManager.WIFI_MODE_FULL_HIGH_PERF, "AgentNode:wifi").apply {
                setReferenceCounted(false)
                acquire()
            }
        } catch (_: Exception) { }
    }

    private fun releaseLocks() {
        try { wakeLock?.let { if (it.isHeld) it.release() } } catch (_: Exception) { }
        try { wifiLock?.let { if (it.isHeld) it.release() } } catch (_: Exception) { }
    }

    private fun buildHello(): JSONObject = JSONObject()
        .put("nodeId", Prefs.nodeId(this))
        .put("info", Sys.info(this))

    /** 依次尝试配对时保存的地址（局域网 IP × N + 主机名.local），第一个 hello 成功的胜出。 */
    private suspend fun connect(pair: Prefs.Pair): Triple<NodeApi, JSONObject, Int>? {
        for (url in pair.urls) {
            try {
                val api = NodeApi(url, pair.token)
                val t0 = SystemClock.elapsedRealtime()
                val hello = api.hello(buildHello())
                return Triple(api, hello, (SystemClock.elapsedRealtime() - t0).toInt())
            } catch (_: Exception) { }
        }
        return null
    }

    private suspend fun loop() {
        var backoff = 600L
        while (alive && scope.isActive) {
            val pair = Prefs.pair(this)
            if (pair == null) {
                NodeState.update { it.copy(paired = false, online = false) }
                delay(1200)
                continue
            }
            NodeState.update { it.copy(paired = true, serverName = pair.serverName) }
            val conn = connect(pair)
            if (conn == null) {
                if (Prefs.pair(this) == null) continue
                NodeState.update { it.copy(online = false, lastError = "连不上电脑（同一 Wi-Fi？broker 在跑？）") }
                setNotif("未连接 · 等待重连")
                delay(backoff)
                backoff = minOf(backoff * 2, 15000)
                continue
            }
            val (api, hello, latency) = conn
            backoff = 600
            NodeState.update {
                it.copy(
                    online = true,
                    latencyMs = latency,
                    lastError = null,
                    lastSeenAt = System.currentTimeMillis(),
                    serverName = hello.optString("serverName", pair.serverName),
                    battery = Sys.batteryLevel(this).takeIf { b -> b >= 0 },
                    charging = Sys.isCharging(this),
                    tempC = Sys.tempC(this),
                )
            }
            NodeState.log("已连接 " + hello.optString("serverName", pair.serverName) + " · 等待任务")
            setNotif("已连接 · 等待任务")
            try {
                while (alive && scope.isActive) {
                    val resp = api.poll(Prefs.nodeId(this), 25)
                    if (resp == null) continue
                    val job = resp.optJSONObject("job") ?: continue
                    executeJob(api, job)
                    NodeState.update {
                        it.copy(
                            lastSeenAt = System.currentTimeMillis(),
                            battery = Sys.batteryLevel(this).takeIf { b -> b >= 0 },
                            charging = Sys.isCharging(this),
                            tempC = Sys.tempC(this),
                        )
                    }
                }
            } catch (e: Exception) {
                if (!alive) break
                val msg = e.message ?: e.javaClass.simpleName
                NodeState.update { it.copy(online = false, lastError = "连接中断：" + msg) }
                NodeState.log("连接中断 " + msg)
                setNotif("未连接 · 等待重连")
                delay(backoff)
                backoff = minOf(backoff * 2, 15000)
            }
        }
    }

    private suspend fun executeJob(api: NodeApi, job: JSONObject) {
        val id = job.optString("id")
        val tool = job.optString("tool")
        val args = job.optJSONObject("args") ?: JSONObject()
        val timeoutSec = job.optInt("timeoutSec", 60).coerceIn(1, 1800)
        val preview = (if (tool == "sh") args.optString("cmd", "") else tool).replace("\n", " ").take(90)
        NodeState.update { it.copy(current = JobView(id, tool, "running", null, preview, System.currentTimeMillis())) }
        NodeState.log("▶ " + tool + "  " + preview)
        setNotif("执行中 · " + tool)

        val t0 = SystemClock.elapsedRealtime()
        var body = JSONObject()
        try {
            if (tool == "sh" && !Prefs.allowShell(this)) throw IllegalStateException("shell_disabled")
            if (Prefs.chargeOnly(this) && !Sys.isCharging(this)) throw IllegalStateException("not_charging")
            body = ToolRunner(this, api, id).run(tool, args, timeoutSec)
        } catch (e: Exception) {
            body = JSONObject()
                .put("jobId", id).put("ok", false).put("exitCode", 1).put("stdout", "").put("stderr", "")
                .put("artifacts", JSONArray()).put("error", e.message ?: e.javaClass.simpleName)
        }
        val ms = SystemClock.elapsedRealtime() - t0
        body.put("durationMs", ms)
        api.result(body)
        val ok = body.optBoolean("ok", false)
        val exit = body.optInt("exitCode", 0)
        NodeState.update { s ->
            s.copy(
                current = null,
                jobsDone = s.jobsDone + 1,
                recent = (listOf(JobView(id, tool, if (ok) "done" else "failed", ms, preview, System.currentTimeMillis(), exit)) + s.recent).take(40),
            )
        }
        NodeState.log((if (ok) "✓ " else "✗ ") + tool + "  " + ms + "ms" + (if (ok) "" else "  " + body.optString("error", "exit " + exit)))
        setNotif(if (ok) "已连接 · 上次 " + tool + " " + ms + "ms" else "已连接 · 上次失败")
    }

    // ── 通知 ──

    private fun buildNotification(text: String): Notification {
        val pi = PendingIntent.getActivity(
            this, 0, Intent(this, MainActivity::class.java),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        return NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_stat_node)
            .setContentTitle("Agent 节点运行中")
            .setContentText(text)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
            .setContentIntent(pi)
            .build()
    }

    private fun setNotif(text: String) {
        if (text == lastNotifText) return
        lastNotifText = text
        try {
            val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            nm.notify(NOTIF_ID, buildNotification(text))
        } catch (_: Exception) { }
    }

    private fun createChannel() {
        val nm = getSystemService(NotificationManager::class.java) ?: return
        if (nm.getNotificationChannel(CHANNEL_ID) == null) {
            val ch = NotificationChannel(CHANNEL_ID, "Agent 节点", NotificationManager.IMPORTANCE_LOW)
            ch.description = "手机执行节点运行状态"
            nm.createNotificationChannel(ch)
        }
    }

    companion object {
        const val NOTIF_ID = 1001
        const val CHANNEL_ID = "agent_node"
    }
}
