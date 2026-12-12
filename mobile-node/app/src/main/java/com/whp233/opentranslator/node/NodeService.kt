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
 * 常驻计算节点服务：托管 HTTP 服务（[NodeHttpServer]），前台通知保活。
 * M0 只开放 /health；detect/inpaint/crops 在 M1-M3 补齐。
 */
class NodeService : Service() {

    private var server: NodeHttpServer? = null

    override fun onCreate() {
        super.onCreate()
        createChannel()
        startNodeForeground()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        // 每次启动指令都按最新配置重建 HTTP 服务（改配对码/监听模式/扫码配对后无需手动重启）
        server?.stop()
        server = null
        val token = NodePrefs.getToken(this)
        val localhostOnly = NodePrefs.isLocalhostOnly(this)
        server = NodeHttpServer(
            port = 8765,
            localhostOnly = localhostOnly,
            expectedToken = if (localhostOnly) null else token,
            filesDir = filesDir,
            deviceId = NodePrefs.getDeviceId(this)
        )
        try {
            server?.start(NanoHTTPD.SOCKET_READ_TIMEOUT, false)
            Log.i(TAG, "node http server started on 8765, localhostOnly=$localhostOnly tokenSet=${!token.isNullOrEmpty()}")
        } catch (e: Exception) {
            Log.e(TAG, "http server start failed", e)
        }
        return START_STICKY
    }

    override fun onDestroy() {
        server?.stop()
        server = null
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
        val text = if (paired != null) {
            "已连接「${paired.name}」· 8765 端口待命"
        } else {
            "未配对：打开 App 扫码连接电脑 · 8765"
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
