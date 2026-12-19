package com.whp233.opentranslator.node

import android.content.Context
import android.content.Intent
import android.os.Build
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
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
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

/**
 * 三屏状态机（ADR-16 懒人接入）：
 * 未配对（大按钮「扫码配对」）→ 配对成功并自动下模型 → 运行中（地址/模型/重置配对）。
 * 全程 0 次手输地址或令牌。电脑侧「连接手机」弹窗会自动回填主节点地址与令牌。
 */
class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: android.os.Bundle?) {
        super.onCreate(savedInstanceState)
        setContent { MaterialTheme { NodeScreen() } }
    }
}

@Composable
private fun NodeScreen() {
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    var paired by remember { mutableStateOf(NodePrefs.getPaired(ctx)) }
    var alive by remember { mutableStateOf(false) }
    var status by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf<String?>(null) }
    var downloading by remember { mutableStateOf(false) }
    var dlName by remember { mutableStateOf("") }
    var dlPct by remember { mutableStateOf(0) }
    var dlNote by remember { mutableStateOf("") }
    var models by remember { mutableStateOf(scanModels(ctx)) }
    val ipText = remember { PairClient.selfIpv4() ?: "未连上 Wi-Fi" }

    // 自探活：直接打本机 8765 /health，真实反映服务是否在跑
    LaunchedEffect(Unit) {
        while (true) {
            alive = withContext(Dispatchers.IO) { selfHealthOk() }
            delay(2500)
        }
    }

    fun startNode() {
        ContextCompat.startForegroundService(ctx, Intent(ctx, NodeService::class.java))
    }

    fun stopNode() {
        ctx.stopService(Intent(ctx, NodeService::class.java))
    }

    fun downloadModels(onDone: (String) -> Unit) {
        if (downloading) return
        downloading = true
        dlNote = "准备中"
        scope.launch {
            try {
                val count = withContext(Dispatchers.IO) {
                    ModelSync.syncAll(ctx) { name, pct, note ->
                        dlName = name
                        dlPct = pct
                        dlNote = note
                    }
                }
                withContext(Dispatchers.IO) { ModelSync.notifyDone(paired?.baseUrl ?: "", paired?.modelToken ?: "") }
                downloading = false
                models = scanModels(ctx)
                onDone(if (count > 0) "模型下载完成（$count 个），切框/修图已就绪" else "模型已是最新，无需下载")
            } catch (e: Exception) {
                downloading = false
                models = scanModels(ctx)
                onDone("模型下载失败：${e.message ?: e.javaClass.simpleName}")
            }
        }
    }

    fun doClaim(contents: String) {
        scope.launch {
            busy = "正在配对…"
            status = ""
            val payload = PairClient.parseQr(contents)
            if (payload == null) {
                busy = null
                status = "这不是 OT 配对二维码，请对准电脑端「设置 → 连接手机」里的二维码"
                return@launch
            }
            val ip = PairClient.selfIpv4()
            if (ip == null) {
                busy = null
                status = "手机没有连上 Wi-Fi/局域网，无法配对"
                return@launch
            }
            // 推理令牌：已有则沿用（重扫换电脑不换令牌），没有则生成 12 位
            val token = NodePrefs.getToken(ctx) ?: PairClient.randomToken().also { NodePrefs.setToken(ctx, it) }
            val m = scanModels(ctx)
            val caps = JSONArray().put("health")
            if (m.ctd) caps.put("detect")
            if (m.lama) caps.put("inpaint")
            val nodeInfo = JSONObject()
                .put("id", NodePrefs.getDeviceId(ctx))
                .put("ip", ip)
                .put("port", 8765)
                .put("token", token)
                .put("device", "${Build.MANUFACTURER} ${Build.MODEL}")
                .put("version", BuildConfig.VERSION_NAME)
                .put("caps", caps)
            val claim: PairClient.ClaimResult?
            try {
                claim = withContext(Dispatchers.IO) { PairClient.claim(payload, nodeInfo) }
            } catch (e: PairClient.PairClaimException) {
                busy = null
                status = "配对被拒绝：${e.serverError}。请在电脑端重新生成二维码后重新扫码。"
                return@launch
            }
            busy = null
            if (claim == null) {
                status = "配对失败：连不上电脑。检查：①手机与电脑同一 Wi-Fi ②电脑端点「连接手机」显示着二维码 " +
                    "③Windows 防火墙放行 Node.js 局域网入站（首次会弹窗，选允许）"
                return@launch
            }
            NodePrefs.setPaired(ctx, claim.serverName, claim.baseUrl, claim.modelToken)
            paired = NodePrefs.getPaired(ctx)
            startNode()
            status = "已连接「${claim.serverName}」，节点已启动"
            // 首次配对：自动把缺失/过期的模型从电脑临时通道拉过来（sha256 校验）
            downloadModels { msg -> status = msg }
        }
    }

    val scanLauncher = rememberLauncherForActivityResult(ScanContract()) { result ->
        val contents = result?.contents
        if (!contents.isNullOrBlank()) doClaim(contents)
    }

    fun openScanner() {
        val options = ScanOptions().apply {
            setDesiredBarcodeFormats(ScanOptions.QR_CODE)
            setPrompt("对准电脑端「设置 → 连接手机（扫码配对）」的二维码")
            setBeepEnabled(false)
            setOrientationLocked(false)
        }
        scanLauncher.launch(options)
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .verticalScroll(rememberScrollState())
            .padding(20.dp)
    ) {
        Text("OT 计算节点", style = MaterialTheme.typography.headlineSmall)
        Spacer(Modifier.height(10.dp))

        Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.fillMaxWidth()) {
            Text(
                if (alive) "●" else "○",
                color = if (alive) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.outline
            )
            Text(
                buildString {
                    append(" ")
                    append(if (alive) "节点运行中" else "节点未运行")
                    append(" · ")
                    append(paired?.let { "已连接「${it.serverName}」" } ?: "未配对电脑")
                },
                style = MaterialTheme.typography.bodyMedium
            )
        }
        Spacer(Modifier.height(12.dp))

        if (paired == null) {
            // ── 未配对：一个按钮 ──────────────────────────────────────────────
            Button(onClick = { openScanner() }, modifier = Modifier.fillMaxWidth(), enabled = busy == null) {
                Text(busy ?: "📷 扫码配对（对准电脑上的二维码）")
            }
            Spacer(Modifier.height(8.dp))
            Text(
                "在电脑工作台点「设置 → 连接手机（扫码配对）」，弹出二维码后扫它。" +
                    "配对成功后地址、令牌、模型全部自动配好，不用手输任何东西。",
                style = MaterialTheme.typography.bodySmall
            )
        } else {
            val p = paired!!
            Button(onClick = { startNode(); status = "节点已启动" }, modifier = Modifier.fillMaxWidth()) {
                Text(if (alive) "重启节点" else "启动节点")
            }
            Spacer(Modifier.height(8.dp))
            OutlinedButton(onClick = { stopNode(); status = "节点已停止" }, modifier = Modifier.fillMaxWidth()) {
                Text("停止节点")
            }

            Spacer(Modifier.height(14.dp))
            Text(
                "本机地址：http://$ipText:8765\n电脑「主节点地址」填它即可（通常已自动填好）",
                style = MaterialTheme.typography.bodySmall, fontFamily = FontFamily.Monospace
            )

            Spacer(Modifier.height(14.dp))
            Text("推理模型", style = MaterialTheme.typography.titleSmall)
            Spacer(Modifier.height(6.dp))
            ModelRow("CTD 气泡检测", "90MB", models.ctd)
            Spacer(Modifier.height(4.dp))
            ModelRow("LaMa 局部修图", "198MB", models.lama)
            Spacer(Modifier.height(8.dp))
            OutlinedButton(
                onClick = { downloadModels { msg -> status = msg } },
                enabled = !downloading,
                modifier = Modifier.fillMaxWidth()
            ) {
                Text(
                    when {
                        downloading -> "下载中… $dlName ${dlPct}% ${if (dlNote.isNotBlank()) "· $dlNote" else ""}"
                        else -> "下载 / 补齐模型（手机直连 hf-mirror）"
                    }
                )
            }
            Spacer(Modifier.height(4.dp))
            Text("模型来源：手机直连 hf-mirror.com（不依赖电脑通道）", style = MaterialTheme.typography.bodySmall)

            Spacer(Modifier.height(14.dp))
            OutlinedButton(onClick = { openScanner() }, modifier = Modifier.fillMaxWidth()) {
                Text("重新扫码配对（换电脑）")
            }
            TextButton(onClick = {
                stopNode()
                NodePrefs.clearPaired(ctx)
                paired = null
                status = "已解除配对并停止节点；重新扫码可再次连接"
            }) { Text("忘记电脑并停止节点") }
        }

        if (status.isNotBlank()) {
            Spacer(Modifier.height(12.dp))
            Text(status, style = MaterialTheme.typography.bodyMedium)
        }

        Spacer(Modifier.height(18.dp))
        Text(
            "v${BuildConfig.VERSION_NAME} · 手机只做切框（/detect）与修图（/inpaint）；" +
                "OCR / 翻译 / 排版都在电脑端完成。",
            style = MaterialTheme.typography.bodySmall
        )
    }
}

@Composable
private fun ModelRow(label: String, sizeText: String, ready: Boolean) {
    Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.fillMaxWidth()) {
        Text(
            if (ready) "✓" else "·",
            color = if (ready) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.outline
        )
        Text(
            " $label（$sizeText）" + if (ready) " · 已就绪" else " · 未下载",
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
    val dir = ModelSync.modelsDir(ctx)
    fun present(name: String): Boolean {
        val f = File(dir, name)
        return f.isFile && f.length() > 0
    }
    return ModelState(
        ctd = present("comictextdetector.pt.onnx"),
        lama = present("lama_large_512px.onnx"),
    )
}
