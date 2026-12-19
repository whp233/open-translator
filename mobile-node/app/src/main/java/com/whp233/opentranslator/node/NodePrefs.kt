package com.whp233.opentranslator.node

import android.content.Context
import android.content.SharedPreferences
import java.util.UUID

/** 节点配置：本机推理令牌、设备身份与已配对电脑信息（单节点，重扫覆盖）。 */
object NodePrefs {
    private const val NAME = "ot_node_prefs"
    private const val KEY_TOKEN = "worker_token"
    private const val KEY_DEVICE_ID = "device_id"
    private const val KEY_PAIRED_NAME = "paired_name"
    private const val KEY_PAIRED_BASE_URL = "paired_base_url"
    private const val KEY_MODEL_TOKEN = "model_token"

    private fun prefs(ctx: Context): SharedPreferences =
        ctx.getSharedPreferences(NAME, Context.MODE_PRIVATE)

    fun getToken(ctx: Context): String? =
        prefs(ctx).getString(KEY_TOKEN, null)?.takeIf { it.isNotBlank() }

    fun setToken(ctx: Context, token: String?) {
        prefs(ctx).edit().apply {
            if (token.isNullOrBlank()) remove(KEY_TOKEN) else putString(KEY_TOKEN, token.trim())
        }.apply()
    }

    /** 持久设备 ID：电脑端节点记录按它识别，重复扫码不会误判成新设备。 */
    fun getDeviceId(ctx: Context): String {
        val existing = prefs(ctx).getString(KEY_DEVICE_ID, null)
        if (!existing.isNullOrBlank()) return existing
        val generated = UUID.randomUUID().toString()
        prefs(ctx).edit().putString(KEY_DEVICE_ID, generated).apply()
        return generated
    }

    data class Paired(val serverName: String, val baseUrl: String, val modelToken: String)

    fun getPaired(ctx: Context): Paired? {
        val p = prefs(ctx)
        val name = p.getString(KEY_PAIRED_NAME, null)?.takeIf { it.isNotBlank() } ?: return null
        val baseUrl = p.getString(KEY_PAIRED_BASE_URL, null)?.takeIf { it.isNotBlank() } ?: return null
        return Paired(name, baseUrl, p.getString(KEY_MODEL_TOKEN, null).orEmpty())
    }

    fun setPaired(ctx: Context, serverName: String, baseUrl: String, modelToken: String) {
        prefs(ctx).edit()
            .putString(KEY_PAIRED_NAME, serverName)
            .putString(KEY_PAIRED_BASE_URL, baseUrl)
            .putString(KEY_MODEL_TOKEN, modelToken)
            .apply()
    }

    fun clearPaired(ctx: Context) {
        prefs(ctx).edit()
            .remove(KEY_PAIRED_NAME)
            .remove(KEY_PAIRED_BASE_URL)
            .remove(KEY_MODEL_TOKEN)
            .apply()
    }
}
