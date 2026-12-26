package com.whp233.agentnode

import android.content.Context
import android.content.SharedPreferences
import java.util.UUID

/** 配对与设置：手机只记「电脑地址候选列表 + 令牌」，换手机/重扫覆盖。 */
object Prefs {
    private const val NAME = "agent_node_prefs"

    private fun p(ctx: Context): SharedPreferences = ctx.getSharedPreferences(NAME, Context.MODE_PRIVATE)

    fun nodeId(ctx: Context): String {
        val existing = p(ctx).getString("node_id", null)
        if (!existing.isNullOrBlank()) return existing
        val id = UUID.randomUUID().toString().replace("-", "").take(16)
        p(ctx).edit().putString("node_id", id).apply()
        return id
    }

    data class Pair(val urls: List<String>, val token: String, val serverName: String)

    fun pair(ctx: Context): Pair? {
        val urls = p(ctx).getString("urls", null) ?: return null
        val token = p(ctx).getString("token", null) ?: return null
        val list = urls.split("|").filter { it.isNotBlank() }
        if (list.isEmpty()) return null
        return Pair(list, token, p(ctx).getString("server_name", null) ?: "PC")
    }

    fun setPair(ctx: Context, urls: List<String>, token: String, serverName: String) {
        p(ctx).edit()
            .putString("urls", urls.joinToString("|"))
            .putString("token", token)
            .putString("server_name", serverName)
            .putLong("paired_at", System.currentTimeMillis())
            .apply()
    }

    fun clearPair(ctx: Context) {
        p(ctx).edit().remove("urls").remove("token").remove("server_name").apply()
    }

    fun pairedAt(ctx: Context): Long = p(ctx).getLong("paired_at", 0L)

    fun allowShell(ctx: Context): Boolean = p(ctx).getBoolean("allow_shell", true)
    fun setAllowShell(ctx: Context, v: Boolean) = p(ctx).edit().putBoolean("allow_shell", v).apply()

    fun chargeOnly(ctx: Context): Boolean = p(ctx).getBoolean("charge_only", false)
    fun setChargeOnly(ctx: Context, v: Boolean) = p(ctx).edit().putBoolean("charge_only", v).apply()

    fun bootStart(ctx: Context): Boolean = p(ctx).getBoolean("boot_start", true)
    fun setBootStart(ctx: Context, v: Boolean) = p(ctx).edit().putBoolean("boot_start", v).apply()
}
