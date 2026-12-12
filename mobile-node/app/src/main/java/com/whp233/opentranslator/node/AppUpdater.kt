package com.whp233.opentranslator.node

import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInstaller
import android.net.Uri
import android.os.Build
import android.util.Log
import androidx.core.content.FileProvider
import java.io.File
import java.io.FileOutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest

/**
 * A+C 更新策略（已定）：
 * - A 应用自更新：拉 version.json（versionCode/apkUrl/sha256），比对当前版本，
 *   下载新 APK → 校验 SHA256 → PackageInstaller 安装会话（用户点确认）。
 *   前提：CI 固定签名，禁止换签。
 * - C 模型热更：拉模型清单（见 ModelUpdater），模型不进 APK。
 *
 * M0 只落模块与纯逻辑（sha256、版本比较），下载/安装接线在 M4 完成并实测。
 */
object AppUpdater {
    private const val TAG = "OTUpdater"

    /** version.json 约定字段：versionCode(Int), versionName(String), apkUrl, apkSha256, notes */
    fun isNewer(remoteVersionCode: Int, currentVersionCode: Int): Boolean =
        remoteVersionCode > currentVersionCode

    fun sha256Hex(file: File): String {
        val md = MessageDigest.getInstance("SHA-256")
        file.inputStream().use { input ->
            val buf = ByteArray(64 * 1024)
            while (true) {
                val n = input.read(buf)
                if (n < 0) break
                md.update(buf, 0, n)
            }
        }
        return md.digest().joinToString("") { "%02x".format(it) }
    }

    fun verifySha256(file: File, expectedHex: String): Boolean =
        sha256Hex(file).equals(expectedHex.trim(), ignoreCase = true)

    /**
     * 通过 PackageInstaller 发起安装。需用户先在系统设置允许「安装未知应用」
     * （界面按钮跳转），且清单 APK 必须与已装应用同签名、同包名。
     */
    fun installApk(context: Context, apkFile: File, installResultAction: String) {
        val installer = context.packageManager.packageInstaller
        val params = PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL)
        val sessionId = installer.createSession(params)
        val session = installer.openSession(sessionId)
        try {
            apkFile.inputStream().use { input ->
                session.openWrite("ot-node.apk", 0, apkFile.length()).use { out ->
                    input.copyTo(out)
                    session.fsync(out)
                }
            }
            val intent = Intent(installResultAction).setPackage(context.packageName)
            val flags = if (Build.VERSION.SDK_INT >= 31) {
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_MUTABLE
            } else {
                PendingIntent.FLAG_UPDATE_CURRENT
            }
            val pending = PendingIntent.getBroadcast(context, 0, intent, flags)
            session.commit(pending.intentSender)
            Log.i(TAG, "install session committed: ${apkFile.name}")
        } finally {
            session.close()
        }
    }

    /** 普通 GET 下载到本地文件（模型下载复用同一网关函数，见 ModelUpdater；headers 用于 X-LAN-Token）。 */
    fun downloadTo(
        url: String,
        dest: File,
        headers: Map<String, String> = emptyMap(),
        onProgress: (Long, Long) -> Unit = { _, _ -> }
    ) {
        val conn = (URL(url).openConnection() as HttpURLConnection).apply {
            connectTimeout = 15_000
            readTimeout = 120_000
            instanceFollowRedirects = true
            headers.forEach { (k, v) -> setRequestProperty(k, v) }
        }
        try {
            check(conn.responseCode in 200..299) { "http ${conn.responseCode} for $url" }
            val total = conn.contentLengthLong.coerceAtLeast(-1L)
            var done = 0L
            conn.inputStream.use { input ->
                FileOutputStream(dest).use { out ->
                    val buf = ByteArray(128 * 1024)
                    while (true) {
                        val n = input.read(buf)
                        if (n < 0) break
                        out.write(buf, 0, n)
                        done += n
                        onProgress(done, total)
                    }
                }
            }
        } finally {
            conn.disconnect()
        }
    }

    fun apkUriForShare(context: Context, apkFile: File): Uri =
        FileProvider.getUriForFile(context, "${context.packageName}.files", apkFile)
}
