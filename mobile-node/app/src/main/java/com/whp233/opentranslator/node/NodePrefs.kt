package com.whp233.opentranslator.node

import android.content.Context
import android.content.SharedPreferences
import java.util.UUID

/** 节点配置：配对码、监听范围、设备身份与已配对电脑信息。 */
object NodePrefs {
    private const val NAME = "ot_node_prefs"
    private const val KEY_TOKEN = "worker_token"
    private const val KEY_LOCALHOST_ONLY = "localhost_only"
    private const val KEY_DEVICE_ID = "device_id"
    private const val KEY_PAIRED_NAME = "paired_name"
    private const val KEY_PAIRED_LAN_URL = "paired_lan_url"
    private const val KEY_LAN_TOKEN = "lan_token"
    private const val KEY_HOST_MODE = "host_mode"
    private const val KEY_HOST_TOKEN = "host_token"

    private fun prefs(ctx: Context): SharedPreferences =
        ctx.getSharedPreferences(NAME, Context.MODE_PRIVATE)

    fun getToken(ctx: Context): String? =
        prefs(ctx).getString(KEY_TOKEN, null)?.takeIf { it.isNotBlank() }

    fun setToken(ctx: Context, token: String?) {
        prefs(ctx).edit().apply {
            if (token.isNullOrBlank()) remove(KEY_TOKEN) else putString(KEY_TOKEN, token.trim())
        }.apply()
    }

    /** true=仅绑 127.0.0.1（USB 模式，免配对码）；false=绑 0.0.0.0（局域网，必须配对码） */
    fun isLocalhostOnly(ctx: Context): Boolean =
        prefs(ctx).getBoolean(KEY_LOCALHOST_ONLY, true)

    fun setLocalhostOnly(ctx: Context, v: Boolean) {
        prefs(ctx).edit().putBoolean(KEY_LOCALHOST_ONLY, v).apply()
    }

    /** 持久设备 ID：电脑端注册表按它 upsert，重复扫码不会产生重复节点。 */
    fun getDeviceId(ctx: Context): String {
        val existing = prefs(ctx).getString(KEY_DEVICE_ID, null)
        if (!existing.isNullOrBlank()) return existing
        val generated = UUID.randomUUID().toString()
        prefs(ctx).edit().putString(KEY_DEVICE_ID, generated).apply()
        return generated
    }

    data class Paired(val name: String, val lanUrl: String, val lanToken: String)

    fun getPaired(ctx: Context): Paired? {
        val p = prefs(ctx)
        val name = p.getString(KEY_PAIRED_NAME, null)?.takeIf { it.isNotBlank() } ?: return null
        val lanUrl = p.getString(KEY_PAIRED_LAN_URL, null)?.takeIf { it.isNotBlank() } ?: return null
        val lanToken = p.getString(KEY_LAN_TOKEN, null)?.takeIf { it.isNotBlank() } ?: return null
        return Paired(name, lanUrl, lanToken)
    }

    fun setPaired(ctx: Context, name: String, lanUrl: String, lanToken: String) {
        prefs(ctx).edit()
            .putString(KEY_PAIRED_NAME, name)
            .putString(KEY_PAIRED_LAN_URL, lanUrl)
            .putString(KEY_LAN_TOKEN, lanToken)
            .apply()
    }

    fun clearPaired(ctx: Context) {
        prefs(ctx).edit()
            .remove(KEY_PAIRED_NAME)
            .remove(KEY_PAIRED_LAN_URL)
            .remove(KEY_LAN_TOKEN)
            .apply()
    }

    /** 手机主机模式（P1）：true 时 NodeService 额外在 3210 托管前端与工程 API（手机当后端）。 */
    fun isHostMode(ctx: Context): Boolean =
        prefs(ctx).getBoolean(KEY_HOST_MODE, false)

    fun setHostMode(ctx: Context, v: Boolean) {
        prefs(ctx).edit().putBoolean(KEY_HOST_MODE, v).apply()
    }

    /** 主机数据面令牌（P3 鉴权用，头名 X-Host-Token）；P1 骨架期可为空（局域网自用免鉴权）。 */
    fun getHostToken(ctx: Context): String? =
        prefs(ctx).getString(KEY_HOST_TOKEN, null)?.takeIf { it.isNotBlank() }

    fun setHostToken(ctx: Context, token: String?) {
        prefs(ctx).edit().apply {
            if (token.isNullOrBlank()) remove(KEY_HOST_TOKEN) else putString(KEY_HOST_TOKEN, token.trim())
        }.apply()
    }
}
