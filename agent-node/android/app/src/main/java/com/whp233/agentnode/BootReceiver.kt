package com.whp233.agentnode

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import androidx.core.content.ContextCompat

/** 开机 / 应用更新后，如果已配对且开了「开机自启动」，把常驻服务拉起来。 */
class BootReceiver : BroadcastReceiver() {
    override fun onReceive(ctx: Context, intent: Intent) {
        if (!Prefs.bootStart(ctx)) return
        if (Prefs.pair(ctx) == null) return
        try {
            ContextCompat.startForegroundService(ctx, Intent(ctx, NodeService::class.java))
        } catch (_: Exception) { }
    }
}
