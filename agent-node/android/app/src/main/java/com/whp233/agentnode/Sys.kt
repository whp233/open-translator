package com.whp233.agentnode

import android.app.ActivityManager
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.os.BatteryManager
import android.os.Build
import android.os.Environment
import android.os.StatFs
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.net.NetworkInterface

object Sys {
    fun deviceName(): String {
        val m = Build.MANUFACTURER.orEmpty().trim()
        val model = Build.MODEL.orEmpty().trim()
        val name = if (model.startsWith(m, ignoreCase = true)) model else (m + " " + model).trim()
        return name.ifBlank { "Android" }
    }

    fun batteryLevel(ctx: Context): Int {
        val bm = ctx.getSystemService(Context.BATTERY_SERVICE) as? BatteryManager ?: return -1
        val v = bm.getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY)
        return if (v in 0..100) v else -1
    }

    fun isCharging(ctx: Context): Boolean {
        val i = ctx.registerReceiver(null, IntentFilter(Intent.ACTION_BATTERY_CHANGED)) ?: return false
        val status = i.getIntExtra(BatteryManager.EXTRA_STATUS, -1)
        return status == BatteryManager.BATTERY_STATUS_CHARGING ||
            status == BatteryManager.BATTERY_STATUS_FULL ||
            i.getIntExtra(BatteryManager.EXTRA_PLUGGED, 0) != 0
    }

    fun tempC(ctx: Context): Float? {
        val i = ctx.registerReceiver(null, IntentFilter(Intent.ACTION_BATTERY_CHANGED)) ?: return null
        val t = i.getIntExtra(BatteryManager.EXTRA_TEMPERATURE, 0)
        return if (t > 0) t / 10f else null
    }

    fun memTotalMb(ctx: Context): Long {
        val am = ctx.getSystemService(Context.ACTIVITY_SERVICE) as? ActivityManager ?: return 0
        val mi = ActivityManager.MemoryInfo()
        am.getMemoryInfo(mi)
        return mi.totalMem / (1024 * 1024)
    }

    fun memAvailMb(ctx: Context): Long {
        val am = ctx.getSystemService(Context.ACTIVITY_SERVICE) as? ActivityManager ?: return 0
        val mi = ActivityManager.MemoryInfo()
        am.getMemoryInfo(mi)
        return mi.availMem / (1024 * 1024)
    }

    fun ipv4(): String? {
        try {
            val ifs = NetworkInterface.getNetworkInterfaces() ?: return null
            for (nif in ifs) {
                if (!nif.isUp || nif.isLoopback) continue
                for (addr in nif.inetAddresses) {
                    val host = addr.hostAddress ?: continue
                    if (!addr.isLoopbackAddress && host.contains(".") && !host.startsWith("169.254.")) return host
                }
            }
        } catch (_: Exception) { }
        return null
    }

    fun cpuInfo(): JSONObject {
        val out = JSONObject()
        try {
            val text = File("/proc/cpuinfo").readText()
            for (line in text.lineSequence()) {
                if (line.startsWith("Hardware")) out.put("hardware", line.substringAfter(":").trim())
                if (line.startsWith("Processor") && !out.has("processor")) out.put("processor", line.substringAfter(":").trim())
            }
        } catch (_: Exception) { }
        try {
            val f = File("/sys/devices/system/cpu/cpu0/cpufreq/cpuinfo_max_freq")
            if (f.exists()) out.put("maxFreqMhz", f.readText().trim().toLongOrNull()?.div(1000) ?: 0)
        } catch (_: Exception) { }
        try { out.put("loadavg", File("/proc/loadavg").readText().trim().split(" ").take(3).joinToString(" ")) } catch (_: Exception) { }
        return out
    }

    fun info(ctx: Context): JSONObject {
        val caps = JSONArray().put("sh").put("sysinfo").put("bench").put("js").put("fetch").put("put").put("get")
        val temp = tempC(ctx)
        return JSONObject()
            .put("device", deviceName())
            .put("android", Build.VERSION.RELEASE + " (API " + Build.VERSION.SDK_INT + ")")
            .put("cores", Runtime.getRuntime().availableProcessors())
            .put("memMb", memTotalMb(ctx))
            .put("appVersion", BuildConfig.VERSION_NAME)
            .put("caps", caps)
            .put("battery", batteryLevel(ctx))
            .put("charging", isCharging(ctx))
            .put("tempC", if (temp == null) JSONObject.NULL else temp.toDouble())
    }

    fun sysinfo(ctx: Context): JSONObject {
        val out = info(ctx)
        out.put("sdk", Build.VERSION.SDK_INT)
        out.put("abis", Build.SUPPORTED_ABIS.joinToString(","))
        out.put("memAvailMb", memAvailMb(ctx))
        out.put("ip", ipv4() ?: JSONObject.NULL)
        out.put("uptimeSec", android.os.SystemClock.elapsedRealtime() / 1000)
        try {
            val sf = StatFs(Environment.getDataDirectory().path)
            out.put("storageTotalMb", sf.totalBytes / (1024 * 1024))
            out.put("storageFreeMb", sf.availableBytes / (1024 * 1024))
        } catch (_: Exception) { }
        out.put("cpu", cpuInfo())
        return out
    }
}
