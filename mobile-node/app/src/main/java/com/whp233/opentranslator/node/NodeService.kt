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
        val token = NodePrefs.getToken(this)
        val localhostOnly = NodePrefs.isLocalhostOnly(this)
        server = NodeHttpServer(
            port = 8765,
            localhostOnly = localhostOnly,
            expectedToken = if (localhostOnly) null else token,
            filesDir = filesDir
        )
        try {
            server?.start(NanoHTTPD.SOCKET_READ_TIMEOUT, false)
        } catch (e: Exception) {
            Log.e(TAG, "http server start failed", e)
        }
        Log.i(TAG, "node http server started on 8765, localhostOnly=$localhostOnly tokenSet=${!token.isNullOrEmpty()}")
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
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
        return Notification.Builder(this, CHANNEL_ID)
            .setContentTitle("OT 计算节点运行中")
            .setContentText("等待 PC 工作台连接（8765）")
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
