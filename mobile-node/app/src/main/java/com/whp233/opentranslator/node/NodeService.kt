package com.whp233.opentranslator.node

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.Service
import android.content.Intent
import android.os.Build
import android.os.IBinder
import android.util.Log
import fi.iki.elonen.NanoHTTPD

/**
 * 常驻服务：推理节点口（[NodeHttpServer] 8765）+ 可选手机主机口（[HostServer] 3210），前台通知保活。
 * M2/M3：/detect /inpaint /crops 已接入 ONNX Runtime。
 * 手机主机模式（P1）：3210 同端口托管前端静态与工程 API，PC 浏览器打开手机 IP 即为工作台。
 */
class NodeService : Service() {

    private var server: NodeHttpServer? = null
    private var hostServer: HostServer? = null
    private var sharedEngine: NodeEngine? = null

    override fun onCreate() {
        super.onCreate()
        createChannel()
        startNodeForeground()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        // 每次启动指令都按最新配置重建 HTTP 服务（改配对码/监听模式/扫码配对后无需手动重启）
        hostServer?.stop()
        hostServer = null
        server?.stop()
        server = null
        // 推理引擎单例：节点口与主机口共用同一 NodeEngine（含串行锁与空闲卸载），避免双会话同驻内存。
        val engine = sharedEngine ?: NodeEngine(filesDir).also { sharedEngine = it }
        val token = NodePrefs.getToken(this)
        val localhostOnly = NodePrefs.isLocalhostOnly(this)
        server = NodeHttpServer(
            port = 8765,
            localhostOnly = localhostOnly,
            expectedToken = if (localhostOnly) null else token,
            filesDir = filesDir,
            deviceId = NodePrefs.getDeviceId(this),
            engine = engine
        )
        try {
            server?.start(60_000, false)
            Log.i(TAG, "node http server started on 8765, localhostOnly=$localhostOnly tokenSet=${!token.isNullOrEmpty()}")
        } catch (e: Exception) {
            Log.e(TAG, "http server start failed", e)
        }
        // 手机主机口（可选）：同进程托管前端与 API；失败不拖累推理节点口。
        if (NodePrefs.isHostMode(this)) {
            hostServer = HostServer(
                port = HostServer.HOST_PORT,
                appContext = applicationContext,
                filesDir = filesDir,
                deviceId = NodePrefs.getDeviceId(this),
                engine = engine
            )
            try {
                hostServer?.start(60_000, false)
                Log.i(TAG, "phone host started on ${HostServer.HOST_PORT}")
            } catch (e: Exception) {
                Log.e(TAG, "phone host start failed", e)
                try { hostServer?.stop() } catch (_: Throwable) {}
                hostServer = null
            }
        }
        return START_STICKY
    }

    override fun onDestroy() {
        try { hostServer?.stop() } catch (_: Throwable) {}
        hostServer = null
        server?.stop()
        server = null
        try { sharedEngine?.shutdown() } catch (_: Throwable) {}
        sharedEngine = null
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null

    private fun startNodeForeground() {
        val notif = buildNotification()
        if (Build.VERSION.SDK_INT >= 29) {
            startForeground(
                NOTIF_ID, notif,
                android.content.pm.ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC
            )
        } else {
            startForeground(NOTIF_ID, notif)
        }
    }

    private fun createChannel() {
        val mgr = getSystemService(NotificationManager::class.java) ?: return
        if (mgr.getNotificationChannel(CHANNEL_ID) == null) {
            val ch = NotificationChannel(CHANNEL_ID, "OT 计算节点", NotificationManager.IMPORTANCE_LOW)
            ch.description = "汉化工作台手机计算节点运行状态"
            mgr.createNotificationChannel(ch)
        }
    }

    private fun buildNotification(): Notification {
        val paired = NodePrefs.getPaired(this)
        val hostMode = NodePrefs.isHostMode(this)
        val ip = PairClient.selfIpv4()
        val text = when {
            hostMode -> "手机主机运行中 · 在电脑浏览器打开 http://${ip ?: "手机IP"}:${HostServer.HOST_PORT} 即是工作台"
            paired != null -> "已连接「${paired.name}」· 8765 端口待命"
            else -> "未配对：打开 App 扫码连接电脑 · 8765"
        }
        return Notification.Builder(this, CHANNEL_ID)
            .setContentTitle("OT 计算节点运行中")
            .setContentText(text)
            .setSmallIcon(android.R.drawable.stat_sys_upload_done)
            .setOngoing(true)
            .build()
    }

    companion object {
        private const val TAG = "OTNode"
        private const val CHANNEL_ID = "ot_node"
        private const val NOTIF_ID = 1001
    }
}
