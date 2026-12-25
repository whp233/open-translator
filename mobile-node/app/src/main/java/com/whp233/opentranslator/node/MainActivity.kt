package com.whp233.opentranslator.node

import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.compose.setContent
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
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
 * FilmRo\l 极简风格 · 手机算力节点（ADR-16 懒人接入）：
 * 未配对（居中极简桥接图 + 扫码配对）→ 配对成功并自动同步模型 → 运行中（地址/端点/模型/重置配对）。
 * 全程 0 次手输地址或令牌；仅保留 /health /detect /inpaint 三端点，不触碰 API Key。
 */
@Immutable
private data class OtPalette(
    val bg: Color,
    val surface: Color,
    val soft: Color,
    val border: Color,
    val ink: Color,
    val muted: Color,
    val subtle: Color,
    val sageBg: Color,
    val sage: Color,
    val peachBg: Color,
    val peach: Color,
    val isDark: Boolean,
)

private val OtLight = OtPalette(
    bg = Color(0xFFF6F5F1),
    surface = Color(0xFFFFFFFF),
    soft = Color(0xFFEFEDE7),
    border = Color(0x18171717),
    ink = Color(0xFF171717),
    muted = Color(0xFF76746C),
    subtle = Color(0xFFA19F96),
    sageBg = Color(0xFFE7F3EC),
    sage = Color(0xFF1F7446),
    peachBg = Color(0xFFF7ECE4),
    peach = Color(0xFFC15E32),
    isDark = false,
)

private val OtDark = OtPalette(
    bg = Color(0xFF111110),
    surface = Color(0xFF1A1A18),
    soft = Color(0xFF242320),
    border = Color(0x1CFFFFFF),
    ink = Color(0xFFF3F2EE),
    muted = Color(0xFF9C9A92),
    subtle = Color(0xFF6E6C64),
    sageBg = Color(0x282EB872),
    sage = Color(0xFF63D398),
    peachBg = Color(0x2ED97747),
    peach = Color(0xFFEE976E),
    isDark = true,
)

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContent {
            val systemDark = isSystemInDarkTheme()
            var forceDark by remember { mutableStateOf<Boolean?>(null) }
            val useDark = forceDark ?: systemDark
            val palette = if (useDark) OtDark else OtLight
            val scheme = if (useDark) {
                darkColorScheme(
                    primary = palette.ink,
                    onPrimary = palette.bg,
                    background = palette.bg,
                    onBackground = palette.ink,
                    surface = palette.surface,
                    onSurface = palette.ink,
                    outline = palette.border,
                )
            } else {
                lightColorScheme(
                    primary = palette.ink,
                    onPrimary = palette.bg,
                    background = palette.bg,
                    onBackground = palette.ink,
                    surface = palette.surface,
                    onSurface = palette.ink,
                    outline = palette.border,
                )
            }
            MaterialTheme(colorScheme = scheme) {
                Surface(modifier = Modifier.fillMaxSize(), color = palette.bg, contentColor = palette.ink) {
                    NodeScreen(
                        palette = palette,
                        onToggleTheme = { forceDark = !useDark },
                    )
                }
            }
        }
    }
}

@Composable
private fun NodeScreen(
    palette: OtPalette,
    onToggleTheme: () -> Unit,
) {
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    var paired by remember { mutableStateOf(NodePrefs.getPaired(ctx)) }
    var alive by remember { mutableStateOf(false) }
    var status by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf<String?>(null) }
    var downloading by remember { mutableStateOf(false) }
    var dlName by remember { mutableStateOf("") }
    var dlPct by remember { mutableIntStateOf(0) }
    var dlNote by remember { mutableStateOf("") }
    var models by remember { mutableStateOf(scanModels(ctx)) }
    var linkMode by remember { mutableStateOf("lan") }
    val ipText = remember { PairClient.selfIpv4() ?: "未连 Wi-Fi" }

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
        dlPct = 0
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
                withContext(Dispatchers.IO) {
                    ModelSync.notifyDone(paired?.baseUrl ?: "", paired?.modelToken ?: "")
                }
                downloading = false
                models = scanModels(ctx)
                onDone(if (count > 0) "模型已就绪（$count 个）" else "模型已是最新")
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
                status = "非 OT 配对二维码，请扫电脑端「连接手机」二维码"
                return@launch
            }
            val ip = PairClient.selfIpv4()
            if (ip == null) {
                busy = null
                status = "请先连接与电脑同一 Wi-Fi"
                return@launch
            }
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
                status = "配对被拒绝：${e.serverError}"
                return@launch
            }
            busy = null
            if (claim == null) {
                status = "连不上电脑：请确认同一 Wi-Fi、弹窗开启且防火墙放行 Node.js"
                return@launch
            }
            NodePrefs.setPaired(ctx, claim.serverName, claim.baseUrl, claim.modelToken)
            paired = NodePrefs.getPaired(ctx)
            startNode()
            status = "已连接「${claim.serverName}」"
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
            setPrompt("对准电脑端「连接手机」二维码")
            setBeepEnabled(false)
            setOrientationLocked(false)
        }
        scanLauncher.launch(options)
    }

    val stateLabel = when {
        busy != null -> "PAIRING"
        downloading -> "SYNCING"
        alive -> "ONLINE"
        else -> "STANDBY"
    }
    val dotColor = when {
        alive -> palette.sage
        busy != null || downloading -> palette.peach
        else -> palette.subtle
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .statusBarsPadding()
            .navigationBarsPadding()
            .verticalScroll(rememberScrollState())
            .padding(horizontal = 20.dp, vertical = 14.dp),
    ) {
        // ── 极简顶栏 ──
        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.SpaceBetween,
        ) {
            Text(
                buildAnnotatedString {
                    withStyle(SpanStyle(fontWeight = FontWeight.Bold, color = palette.ink)) { append("Open") }
                    withStyle(SpanStyle(fontWeight = FontWeight.Normal, color = palette.muted)) { append("Trans ") }
                    withStyle(SpanStyle(fontFamily = FontFamily.Monospace, color = palette.subtle, fontSize = 15.sp)) {
                        append("\\\\")
                    }
                },
                fontSize = 21.sp,
                letterSpacing = (-0.5).sp,
            )
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                StatusPill(label = stateLabel, dotColor = dotColor, palette = palette)
                Box(
                    modifier = Modifier
                        .size(34.dp)
                        .clip(CircleShape)
                        .background(palette.surface)
                        .border(1.dp, palette.border, CircleShape)
                        .clickable { onToggleTheme() },
                    contentAlignment = Alignment.Center,
                ) {
                    Text(
                        if (palette.isDark) "☀" else "☾",
                        color = palette.muted,
                        fontSize = 14.sp,
                    )
                }
            }
        }

        Spacer(Modifier.height(18.dp))

        // ── 主卡片 ──
        Surface(
            modifier = Modifier.fillMaxWidth(),
            shape = RoundedCornerShape(28.dp),
            color = palette.surface,
            border = BorderStroke(1.dp, palette.border),
        ) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 20.dp, vertical = 24.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(7.dp)) {
                        Box(Modifier.size(7.dp).clip(CircleShape).background(dotColor))
                        Text(
                            text = when {
                                alive && paired != null -> "ONLINE · ${paired!!.serverName}"
                                paired != null -> "STOPPED · ${paired!!.serverName}"
                                else -> "STANDBY · 未配对"
                            },
                            color = palette.muted,
                            fontFamily = FontFamily.Monospace,
                            fontSize = 11.sp,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                    Text(
                        text = if (linkMode == "lan") ":8765" else "ADB",
                        color = palette.subtle,
                        fontFamily = FontFamily.Monospace,
                        fontSize = 11.sp,
                    )
                }

                if (paired == null) {
                    // ── 未配对：极简居中桥接图 + 单一主按钮 ──
                    Spacer(Modifier.height(26.dp))
                    UsbBridgeIllustration(
                        strokeColor = palette.ink,
                        pulseColor = if (busy != null) palette.peach else palette.subtle,
                    )
                    Spacer(Modifier.height(18.dp))
                    Text(
                        text = if (linkMode == "lan") "LAN DIRECT · STANDBY" else "USB ADB · FALLBACK",
                        fontFamily = FontFamily.Monospace,
                        fontSize = 11.sp,
                        letterSpacing = 1.4.sp,
                        color = palette.muted,
                    )
                    Spacer(Modifier.height(18.dp))
                    ModeSelectorRow(
                        idx = "01",
                        name = "LAN",
                        proto = "HTTP :8765",
                        selected = linkMode == "lan",
                        palette = palette,
                        onClick = { linkMode = "lan" },
                    )
                    Spacer(Modifier.height(6.dp))
                    ModeSelectorRow(
                        idx = "02",
                        name = "USB",
                        proto = "ADB FORWARD",
                        selected = linkMode == "usb",
                        palette = palette,
                        onClick = { linkMode = "usb" },
                    )
                    Spacer(Modifier.height(22.dp))
                    Button(
                        onClick = { openScanner() },
                        enabled = busy == null,
                        shape = RoundedCornerShape(999.dp),
                        colors = ButtonDefaults.buttonColors(
                            containerColor = palette.ink,
                            contentColor = palette.bg,
                        ),
                        modifier = Modifier
                            .fillMaxWidth()
                            .height(50.dp),
                    ) {
                        Text(
                            busy ?: "扫码连接电脑",
                            fontSize = 14.sp,
                            fontWeight = FontWeight.SemiBold,
                        )
                    }
                } else {
                    // ── 已配对：设备卡片 + 三端点状态 + 启停控制 ──
                    Spacer(Modifier.height(18.dp))
                    Surface(
                        modifier = Modifier.fillMaxWidth(),
                        shape = RoundedCornerShape(18.dp),
                        color = palette.soft,
                    ) {
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(horizontal = 16.dp, vertical = 14.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.SpaceBetween,
                        ) {
                            Column(modifier = Modifier.weight(1f)) {
                                Text(
                                    "${Build.MANUFACTURER} ${Build.MODEL}",
                                    fontSize = 14.sp,
                                    fontWeight = FontWeight.SemiBold,
                                    color = palette.ink,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                )
                                Spacer(Modifier.height(2.dp))
                                Text(
                                    "http://$ipText:8765",
                                    fontFamily = FontFamily.Monospace,
                                    fontSize = 11.sp,
                                    color = palette.muted,
                                )
                            }
                            StatusPill(
                                label = if (alive) "READY" else "IDLE",
                                dotColor = if (alive) palette.sage else palette.subtle,
                                palette = palette,
                            )
                        }
                    }

                    Spacer(Modifier.height(12.dp))
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        EndpointCard("/health", alive, palette, Modifier.weight(1f))
                        EndpointCard("/detect", alive && models.ctd, palette, Modifier.weight(1f))
                        EndpointCard("/inpaint", alive && models.lama, palette, Modifier.weight(1f))
                    }

                    Spacer(Modifier.height(14.dp))
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        Button(
                            onClick = { startNode(); status = "节点已启动" },
                            shape = RoundedCornerShape(999.dp),
                            colors = ButtonDefaults.buttonColors(
                                containerColor = palette.ink,
                                contentColor = palette.bg,
                            ),
                            modifier = Modifier.weight(1f).height(46.dp),
                        ) {
                            Text(if (alive) "重启节点" else "启动节点", fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
                        }
                        OutlinedButton(
                            onClick = { stopNode(); status = "节点已停止" },
                            shape = RoundedCornerShape(999.dp),
                            border = BorderStroke(1.dp, palette.border),
                            modifier = Modifier.weight(1f).height(46.dp),
                        ) {
                            Text("停止节点", color = palette.ink, fontSize = 13.sp, fontWeight = FontWeight.Medium)
                        }
                    }
                }

                Spacer(Modifier.height(22.dp))
                HorizontalDivider(color = palette.border)
                Spacer(Modifier.height(16.dp))

                // ── 模型状态栏（两屏共用） ──
                ModelProgressRow(
                    label = "CTD · 90MB",
                    ready = models.ctd,
                    progress = if (downloading && dlName.contains("ctd", ignoreCase = true)) dlPct / 100f else if (models.ctd) 1f else 0f,
                    palette = palette,
                )
                Spacer(Modifier.height(10.dp))
                ModelProgressRow(
                    label = "LaMa · 198MB",
                    ready = models.lama,
                    progress = if (downloading && dlName.contains("lama", ignoreCase = true)) dlPct / 100f else if (models.lama) 1f else 0f,
                    palette = palette,
                )

                if (paired != null) {
                    Spacer(Modifier.height(14.dp))
                    OutlinedButton(
                        onClick = { downloadModels { msg -> status = msg } },
                        enabled = !downloading,
                        shape = RoundedCornerShape(999.dp),
                        border = BorderStroke(1.dp, palette.border),
                        modifier = Modifier.fillMaxWidth().height(42.dp),
                    ) {
                        Text(
                            if (downloading) "同步中 $dlName $dlPct% ${if (dlNote.isNotBlank()) "· $dlNote" else ""}"
                            else "同步 / 补齐模型",
                            color = palette.ink,
                            fontSize = 12.sp,
                            fontWeight = FontWeight.Medium,
                        )
                    }
                    Spacer(Modifier.height(6.dp))
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                    ) {
                        TextButton(onClick = { openScanner() }) {
                            Text("重新扫码换电脑", color = palette.muted, fontSize = 12.sp)
                        }
                        TextButton(onClick = {
                            stopNode()
                            NodePrefs.clearPaired(ctx)
                            paired = null
                            status = "已解除配对并停止节点"
                        }) {
                            Text("忘记电脑", color = palette.peach, fontSize = 12.sp)
                        }
                    }
                }
            }
        }

        if (status.isNotBlank()) {
            Spacer(Modifier.height(12.dp))
            Surface(
                modifier = Modifier.fillMaxWidth(),
                shape = RoundedCornerShape(16.dp),
                color = palette.peachBg,
            ) {
                Text(
                    text = status,
                    color = palette.peach,
                    fontSize = 12.sp,
                    modifier = Modifier.padding(horizontal = 14.dp, vertical = 10.dp),
                )
            }
        }

        Spacer(Modifier.height(18.dp))
        Text(
            text = "v${BuildConfig.VERSION_NAME} · /health · /detect · /inpaint",
            fontFamily = FontFamily.Monospace,
            fontSize = 11.sp,
            color = palette.subtle,
            modifier = Modifier.align(Alignment.CenterHorizontally),
        )
    }
}

@Composable
private fun StatusPill(label: String, dotColor: Color, palette: OtPalette) {
    Row(
        modifier = Modifier
            .clip(RoundedCornerShape(999.dp))
            .background(palette.surface)
            .border(1.dp, palette.border, RoundedCornerShape(999.dp))
            .padding(horizontal = 10.dp, vertical = 5.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        Box(Modifier.size(6.dp).clip(CircleShape).background(dotColor))
        Text(
            label,
            fontFamily = FontFamily.Monospace,
            fontSize = 10.sp,
            letterSpacing = 0.6.sp,
            color = palette.muted,
        )
    }
}

@Composable
private fun ModeSelectorRow(
    idx: String,
    name: String,
    proto: String,
    selected: Boolean,
    palette: OtPalette,
    onClick: () -> Unit,
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(14.dp))
            .background(if (selected) palette.soft else Color.Transparent)
            .border(1.dp, if (selected) palette.border else Color.Transparent, RoundedCornerShape(14.dp))
            .clickable(onClick = onClick)
            .padding(horizontal = 14.dp, vertical = 11.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(idx, fontFamily = FontFamily.Monospace, fontSize = 11.sp, color = palette.subtle)
        Spacer(Modifier.width(12.dp))
        Text(name, fontSize = 13.sp, fontWeight = FontWeight.SemiBold, color = palette.ink)
        Spacer(Modifier.weight(1f))
        Text(proto, fontFamily = FontFamily.Monospace, fontSize = 11.sp, color = palette.muted)
    }
}

@Composable
private fun EndpointCard(
    path: String,
    ready: Boolean,
    palette: OtPalette,
    modifier: Modifier = Modifier,
) {
    Column(
        modifier = modifier
            .clip(RoundedCornerShape(14.dp))
            .background(if (ready) palette.sageBg else palette.bg)
            .border(1.dp, if (ready) Color.Transparent else palette.border, RoundedCornerShape(14.dp))
            .padding(vertical = 10.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Text(path, fontFamily = FontFamily.Monospace, fontSize = 11.sp, color = palette.ink)
        Spacer(Modifier.height(2.dp))
        Text(
            if (ready) "READY" else "IDLE",
            fontFamily = FontFamily.Monospace,
            fontSize = 10.sp,
            color = if (ready) palette.sage else palette.subtle,
        )
    }
}

@Composable
private fun ModelProgressRow(
    label: String,
    ready: Boolean,
    progress: Float,
    palette: OtPalette,
) {
    Column(modifier = Modifier.fillMaxWidth()) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
        ) {
            Text(label, fontFamily = FontFamily.Monospace, fontSize = 11.sp, color = palette.muted)
            Text(
                if (ready) "已就绪" else if (progress > 0f) "${(progress * 100).toInt()}%" else "未下载",
                fontFamily = FontFamily.Monospace,
                fontSize = 11.sp,
                fontWeight = FontWeight.SemiBold,
                color = if (ready) palette.sage else palette.ink,
            )
        }
        Spacer(Modifier.height(6.dp))
        LinearProgressIndicator(
            progress = { progress.coerceIn(0f, 1f) },
            modifier = Modifier.fillMaxWidth().height(4.dp).clip(RoundedCornerShape(99.dp)),
            color = if (ready) palette.sage else palette.ink,
            trackColor = palette.soft,
        )
    }
}

@Composable
private fun UsbBridgeIllustration(strokeColor: Color, pulseColor: Color) {
    Canvas(modifier = Modifier.size(width = 110.dp, height = 148.dp)) {
        val sx = size.width / 120f
        val sy = size.height / 164f
        val stroke = Stroke(width = 2.2.dp.toPx(), cap = StrokeCap.Round)

        // Plug tip
        drawRoundRect(
            color = strokeColor,
            topLeft = Offset(47 * sx, 14 * sy),
            size = Size(26 * sx, 18 * sy),
            cornerRadius = CornerRadius(3 * sx, 3 * sy),
            style = stroke,
        )
        // Plug body
        drawRoundRect(
            color = strokeColor,
            topLeft = Offset(40 * sx, 32 * sy),
            size = Size(40 * sx, 44 * sy),
            cornerRadius = CornerRadius(6 * sx, 6 * sy),
            style = stroke,
        )
        // Pulse dot inside body
        drawCircle(
            color = pulseColor,
            radius = 4 * sx,
            center = Offset(60 * sx, 54 * sy),
        )
        // Strain relief
        drawLine(strokeColor, Offset(46 * sx, 76 * sy), Offset(51 * sx, 94 * sy), strokeWidth = 2.dp.toPx())
        drawLine(strokeColor, Offset(74 * sx, 76 * sy), Offset(69 * sx, 94 * sy), strokeWidth = 2.dp.toPx())
        drawLine(strokeColor, Offset(51 * sx, 94 * sy), Offset(69 * sx, 94 * sy), strokeWidth = 2.dp.toPx())
        drawLine(strokeColor, Offset(51 * sx, 83 * sy), Offset(69 * sx, 83 * sy), strokeWidth = 1.6.dp.toPx())
        // Cable
        drawLine(strokeColor, Offset(55 * sx, 94 * sy), Offset(55 * sx, 152 * sy), strokeWidth = 2.dp.toPx())
        drawLine(strokeColor, Offset(65 * sx, 94 * sy), Offset(65 * sx, 152 * sy), strokeWidth = 2.dp.toPx())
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
} catch (_: Exception) {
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
