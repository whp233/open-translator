package com.whp233.opentranslator.node

import android.content.Context
import android.content.SharedPreferences

/** 节点配置：配对码与监听范围。M1 起在界面开放编辑。 */
object NodePrefs {
    private const val NAME = "ot_node_prefs"
    private const val KEY_TOKEN = "worker_token"
    private const val KEY_LOCALHOST_ONLY = "localhost_only"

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
}
