package com.whp233.opentranslator.node

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.activity.ComponentActivity
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TextField
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.unit.dp
import androidx.core.content.ContextCompat
import com.journeyapps.barcodescanner.ScanContract
import com.journeyapps.barcodescanner.ScanOptions
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.net.HttpURLConnection
import java.net.URL

class MainActivity : ComponentActivity() {

    override fun onCreate(savedInstanceState: android.os.Bundle?) {
        super.onCreate(savedInstanceState)
        setContent {
            MaterialTheme {
                NodeScreen(
                    onStart = {
                        ContextCompat.startForegroundService(
                            this,
                            Intent(this, NodeService::class.java)
                        )
                    },
                    onStop = { stopService(Intent(this, NodeService::class.java)) },
                    onOpenInstallPermission = {
                        startActivity(
                            Intent(
                                Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                                Uri.parse("package:$packageName")
                            )
                        )
                    }
                )
            }
        }
    }
}

@Composable
private fun NodeScreen(onStart: () -> Unit, onStop: () -> Unit, onOpenInstallPermission: () -> Unit) {
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    var token by remember { mutableStateOf(NodePrefs.getToken(ctx) ?: "") }
    var localhostOnly by remember { mutableStateOf(NodePrefs.isLocalhostOnly(ctx)) }
    var hostMode by remember { mutableStateOf(NodePrefs.isHostMode(ctx)) }
    var paired by remember { mutableStateOf(NodePrefs.getPaired(ctx)) }
    var alive by remember { mutableStateOf(false) }
    var status by remember { mutableStateOf("节点未启动") }
    var busy by remember { mutableStateOf<String?>(null) }
    var showManual by remember { mutableStateOf(false) }
    var modelState by remember { mutableStateOf(scanModels(ctx)) }
    var dlName by remember { mutableStateOf<String?>(null) }
    var dlPct by remember { mutableStateOf(0) }
    val ipText = remember { PairClient.selfIpv4() ?: "未连网" }

    // 自探活：直接打本机 8765 /health，真实反映服务是否在跑
    LaunchedEffect(Unit) {
        while (true) {
            val ok = withContext(Dispatchers.IO) { selfHealthOk() }
            alive = ok
            delay(2500)
        }
    }

    fun doClaimAndStart(contents: String) {
        scope.launch {
            busy = "正在配对…"
            val payload = PairClient.parseQr(contents)
            if (payload == null) {
                busy = null
                status = "这不是 OT 配对二维码，请对准电脑端设置里的二维码"
                return@launch
            }
            val ip = PairClient.selfIpv4()
            if (ip == null) {
                busy = null
                status = "手机没有连上 Wi-Fi/局域网，无法配对"
                return@launch
            }
            if (token.isBlank()) {
                token = PairClient.randomToken()
                NodePrefs.setToken(ctx, token)
            }
            NodePrefs.setLocalhostOnly(ctx, false)
            localhostOnly = false
            val nodeInfo = JSONObject()
                .put("id", NodePrefs.getDeviceId(ctx))
                .put("ip", ip)
                .put("port", 8765)
                .put("token", token)
                .put("device", "${Build.MANUFACTURER} ${Build.MODEL}")
                .put("version", BuildConfig.VERSION_NAME)
                .put("caps", run {
                    val arr = JSONArray().put("health").put("crops")
                    if (modelState.ctd) arr.put("detect")
                    if (modelState.lama) arr.put("inpaint")
                    arr
                })
            val claim = withContext(Dispatchers.IO) { PairClient.claim(payload, nodeInfo) }
            busy = null
            if (claim == null) {
                status = "配对失败：连不上电脑。检查：①手机与电脑同一 Wi-Fi ②电脑端已点「生成配对二维码」" +
                    " ③Windows 防火墙放行 Node.js 的局域网入站（首次会弹窗，选允许）"
            } else {
                NodePrefs.setPaired(ctx, claim.serverName, claim.lanUrl, claim.lanToken)
                paired = NodePrefs.getPaired(ctx)
                onStart()
                status = "已连接「${claim.serverName}」，节点已启动"
            }
        }
    }

    val scanLauncher = rememberLauncherForActivityResult(ScanContract()) { result ->
        val contents = result?.contents
        if (!contents.isNullOrBlank()) doClaimAndStart(contents)
    }

    fun startDownload() {
        val p = paired
        if (p == null) {
            status = "先扫码连接电脑，模型从电脑局域网直传（不耗外网流量）"
            return
        }
        if (dlName != null) return
        scope.launch {
            try {
                val downloaded = withContext(Dispatchers.IO) {
                    ModelSync.syncAll(ctx, p) { name, pct ->
                        dlName = name
                        dlPct = pct
                    }
                }
                dlName = null
                modelState = scanModels(ctx)
                status = if (downloaded > 0) "模型下载完成，切框/修图推理已就绪" else "模型已是最新，无需下载"
            } catch (e: Exception) {
                dlName = null
                modelState = scanModels(ctx)
                status = "模型下载失败：${e.message ?: e.javaClass.simpleName}"
            }
        }
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .verticalScroll(rememberScrollState())
            .padding(20.dp)
    ) {
        Text("OT 计算节点", style = MaterialTheme.typography.headlineSmall)
        Spacer(Modifier.height(10.dp))

        // 连接状态卡
        Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.fillMaxWidth()) {
            Text(
                if (alive) "●" else "○",
                color = if (alive) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.outline
            )
            Spacer(Modifier.height(0.dp))
            Text(
                buildString {
                    if (alive) append(" 节点运行中") else append(" 节点未运行")
                    append(" · ")
                    append(paired?.let { "已连接「${it.name}」" } ?: "未配对电脑")
                },
                style = MaterialTheme.typography.bodyMedium
            )
        }
        Spacer(Modifier.height(12.dp))

        // 主入口：扫码连接电脑
        Button(
            onClick = {
                val options = ScanOptions().apply {
                    setDesiredBarcodeFormats(ScanOptions.QR_CODE)
                    setPrompt("对准电脑端「设置 → 手机节点」里的配对二维码")
                    setBeepEnabled(false)
                    setOrientationLocked(false)
                }
                scanLauncher.launch(options)
            },
            modifier = Modifier.fillMaxWidth()
        ) { Text(if (paired == null) "📷 扫码连接电脑" else "📷 重新扫码配对") }

        Spacer(Modifier.height(8.dp))
        Row(verticalAlignment = Alignment.CenterVertically) {
            Button(
                onClick = {
                    NodePrefs.setToken(ctx, token.takeIf { it.isNotBlank() })
                    NodePrefs.setLocalhostOnly(ctx, localhostOnly)
                    onStart()
                    status = "节点已启动"
                },
                modifier = Modifier.weight(1f)
            ) { Text(if (alive) "重启节点" else "启动节点") }
            Spacer(Modifier.height(0.dp))
            OutlinedButton(
                onClick = {
                    onStop()
                    status = "节点已停止"
                },
                modifier = Modifier.weight(1f)
            ) { Text("停止节点") }
        }

        Spacer(Modifier.height(10.dp))
        busy?.let {
            Text(it, style = MaterialTheme.typography.bodyMedium)
            Spacer(Modifier.height(4.dp))
        }
        Text(status, style = MaterialTheme.typography.bodyMedium)

        Spacer(Modifier.height(12.dp))
        Text(
            "本机地址：\n" +
                if (localhostOnly) "http://127.0.0.1:8765（USB：adb forward tcp:8765 tcp:8765）"
                else "http://$ipText:8765\n配对码：${token.ifBlank { "（未设置，局域网模式必填）" }}",
            style = MaterialTheme.typography.bodySmall,
            fontFamily = FontFamily.Monospace
        )

        Spacer(Modifier.height(18.dp))
        Text("手机主机模式", style = MaterialTheme.typography.titleSmall)
        Spacer(Modifier.height(4.dp))
        Text(
            "打开后，手机在 3210 端口托管完整工作台：电脑浏览器开下面的地址即是前端，关掉电脑本地服务也能继续。",
            style = MaterialTheme.typography.bodySmall
        )
        Spacer(Modifier.height(6.dp))
        Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.fillMaxWidth()) {
            Text("启用手机主机（3210）", modifier = Modifier.weight(1f))
            Switch(
                checked = hostMode,
                onCheckedChange = {
                    hostMode = it
                    NodePrefs.setHostMode(ctx, it)
                    status = if (it) "手机主机已启用，点「重启节点」后在电脑浏览器打开 http://$ipText:${HostServer.HOST_PORT}"
                    else "手机主机已关闭，点「重启节点」生效"
                }
            )
        }
        if (hostMode) {
            Spacer(Modifier.height(4.dp))
            Text(
                "电脑浏览器：http://$ipText:${HostServer.HOST_PORT}",
                style = MaterialTheme.typography.bodyMedium,
                fontFamily = FontFamily.Monospace
            )
        }

        Spacer(Modifier.height(18.dp))
        Text("推理模型（可选，从电脑预下载）", style = MaterialTheme.typography.titleSmall)
        Spacer(Modifier.height(4.dp))
        Text(
            "不打包进 APK：CTD 切框 90MB + LaMa 修图 198MB，扫码配对后走局域网直传，" +
                "为 M2/M3 推理准备。当前版本推理端点尚未开放。",
            style = MaterialTheme.typography.bodySmall
        )
        Spacer(Modifier.height(8.dp))
        ModelRow("CTD 气泡检测", "90MB", modelState.ctd, dlName?.contains("comictextdetector") == true, dlPct)
        Spacer(Modifier.height(6.dp))
        ModelRow("LaMa 局部修图", "198MB", modelState.lama, dlName?.contains("lama") == true, dlPct)
        Spacer(Modifier.height(8.dp))
        OutlinedButton(
            onClick = { startDownload() },
            enabled = dlName == null,
            modifier = Modifier.fillMaxWidth()
        ) { Text(if (dlName != null) "下载中…" else "下载 / 补齐模型") }
        paired?.let {
            Spacer(Modifier.height(6.dp))
            Text("模型来源：${it.lanUrl}（配对电脑）", style = MaterialTheme.typography.bodySmall)
        }

        Spacer(Modifier.height(18.dp))
        TextButton(onClick = { showManual = !showManual }) {
            Text(if (showManual) "收起手动设置" else "手动设置（USB / Termux 对照）")
        }
        if (showManual) {
            Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.fillMaxWidth()) {
                Text("仅本机监听（USB 模式）", modifier = Modifier.weight(1f))
                Switch(
                    checked = localhostOnly,
                    onCheckedChange = {
                        localhostOnly = it
                        NodePrefs.setLocalhostOnly(ctx, it)
                    }
                )
            }
            Spacer(Modifier.height(6.dp))
            TextField(
                value = token,
                onValueChange = { token = it },
                label = { Text("配对码（与电脑端设置一致；扫码配对会自动生成）") },
                singleLine = true,
                modifier = Modifier.fillMaxWidth()
            )
            Spacer(Modifier.height(6.dp))
            Text(
                "改完点「重启节点」生效。手动模式适合 USB 转发或与 Termux 版对照排障。",
                style = MaterialTheme.typography.bodySmall
            )
        }
        paired?.let {
            TextButton(onClick = {
                NodePrefs.clearPaired(ctx)
                paired = null
                status = "已解除配对（节点仍可运行，重新扫码可再次配对）"
            }) { Text("解除配对") }
        }

        Spacer(Modifier.height(14.dp))
        OutlinedButton(onClick = onOpenInstallPermission, modifier = Modifier.fillMaxWidth()) {
            Text("允许安装更新（自更新需要）")
        }
        Spacer(Modifier.height(10.dp))
        Text(
            "v${BuildConfig.VERSION_NAME} · M1：扫码配对 + 节点注册 + 模型预下载；" +
                "推理端点（/crops /detect /inpaint）在 M2+ 开放。",
            style = MaterialTheme.typography.bodySmall
        )
    }
}

@Composable
private fun ModelRow(label: String, sizeText: String, ready: Boolean, downloading: Boolean, pct: Int) {
    Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.fillMaxWidth()) {
        Text(
            if (ready) "✓" else if (downloading) "↓" else "·",
            color = if (ready) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.outline
        )
        Text(
            " $label（$sizeText）" + when {
                ready -> " · 已就绪"
                downloading -> " · 下载中 $pct%"
                else -> " · 未下载"
            },
            style = MaterialTheme.typography.bodySmall
        )
    }
}

private fun selfHealthOk(): Boolean = try {
    val conn = (URL("http://127.0.0.1:8765/health").openConnection() as HttpURLConnection).apply {
        connectTimeout = 600
        readTimeout = 900
    }
    try {
        conn.responseCode == 200
    } finally {
        conn.disconnect()
    }
} catch (e: Exception) {
    false
}

private data class ModelState(val ctd: Boolean, val lama: Boolean)

private fun scanModels(ctx: Context): ModelState {
    val dir = ModelUpdater.modelsDir(ctx.filesDir)
    fun present(name: String): Boolean {
        val f = File(dir, name)
        return f.isFile && f.length() > 0
    }
    return ModelState(
        ctd = present("comictextdetector.pt.onnx"),
        lama = present("lama_large_512px.onnx"),
    )
}
