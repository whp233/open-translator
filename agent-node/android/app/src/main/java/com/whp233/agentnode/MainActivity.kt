package com.whp233.agentnode

import android.Manifest
import android.app.Activity
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.PowerManager
import android.provider.Settings
import androidx.activity.ComponentActivity
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.compose.setContent
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.SwitchDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.Fill
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.content.ContextCompat
import kotlinx.coroutines.delay
import org.json.JSONObject
import java.util.Locale

// FilmRo\ 暖纸主题色板（与 OT 工作台 / OT 计算节点 v6 同源）
private val Paper = Color(0xFFF4F3EF)
private val Card = Color(0xFFFFFFFF)
private val Soft = Color(0xFFEDEBE5)
private val Ink = Color(0xFF141413)
private val Muted = Color(0xFF807E76)
private val Subtle = Color(0xFFB3B0A7)
private val Line = Color(0xFFE3E1DA)
private val Peach = Color(0xFFC2612F)
private val PeachBg = Color(0xFFF8E9DC)
private val Sage = Color(0xFF2E7D52)
private val Danger = Color(0xFFB4432F)

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContent {
            MaterialTheme(
                colorScheme = lightColorScheme(
                    primary = Ink, onPrimary = Paper, background = Paper, onBackground = Ink,
                    surface = Card, onSurface = Ink, outline = Line,
                ),
            ) {
                Surface(modifier = Modifier.fillMaxSize(), color = Paper, contentColor = Ink) {
                    App()
                }
            }
        }
    }
}

@Composable
private fun App() {
    val ctx = LocalContext.current
    val st by NodeState.state.collectAsState()
    var tab by remember { mutableIntStateOf(0) }
    var notice by remember { mutableStateOf<String?>(null) }

    val scanner = rememberLauncherForActivityResult(ActivityResultContracts.StartActivityForResult()) { res ->
        if (res.resultCode == Activity.RESULT_OK) {
            val text = res.data?.getStringExtra(ScanActivity.EXTRA_QR_TEXT)
            if (!text.isNullOrBlank()) notice = pairFromQr(ctx, text)
        }
    }

    LaunchedEffect(Unit) {
        if (Prefs.pair(ctx) != null) {
            try { ContextCompat.startForegroundService(ctx, Intent(ctx, NodeService::class.java)) } catch (_: Exception) { }
        }
    }

    Box(Modifier.fillMaxSize().background(Paper)) {
        Box(Modifier.fillMaxSize().statusBarsPadding()) {
            when (tab) {
                0 -> NodeScreen(st, onScan = { scanner.launch(Intent(ctx, ScanActivity::class.java)) }, onOpenLogs = { tab = 1 }, onRefresh = { restartService(ctx) })
                1 -> LogsScreen(st, onBack = { tab = 0 })
                else -> SettingsScreen(st, onScan = { scanner.launch(Intent(ctx, ScanActivity::class.java)) }, onUnpair = {
                    Prefs.clearPair(ctx)
                    ctx.stopService(Intent(ctx, NodeService::class.java))
                    NodeState.update { UiState(device = it.device, android = it.android, cores = it.cores) }
                    tab = 0
                })
            }
        }

        // 底部悬浮胶囊导航（FilmRo\ 风格）
        Dock(tab, onTab = { tab = it }, modifier = Modifier.align(Alignment.BottomCenter).navigationBarsPadding().padding(bottom = 14.dp))

        notice?.let { msg ->
            LaunchedEffect(msg) { delay(3200); if (notice == msg) notice = null }
            Box(
                Modifier.align(Alignment.BottomCenter).navigationBarsPadding().padding(bottom = 98.dp)
                    .clip(RoundedCornerShape(999.dp)).background(Ink).padding(horizontal = 18.dp, vertical = 10.dp),
            ) {
                Text(msg, color = Paper, fontSize = 12.sp)
            }
        }
    }
}

// ───────────────────────────── 节点页 ─────────────────────────────

@Composable
private fun NodeScreen(st: UiState, onScan: () -> Unit, onOpenLogs: () -> Unit, onRefresh: () -> Unit) {
    Column(
        modifier = Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(bottom = 112.dp),
    ) {
        Row(
            modifier = Modifier.fillMaxWidth().padding(start = 22.dp, end = 18.dp, top = 12.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.SpaceBetween,
        ) {
            Wordmark(46)
            Row(horizontalArrangement = Arrangement.spacedBy(10.dp), verticalAlignment = Alignment.CenterVertically) {
                RoundIcon("↻", onRefresh)
                RoundIcon(">_", onOpenLogs)
            }
        }
        Column(Modifier.padding(horizontal = 22.dp)) {
            if (!st.paired) StandbyBody(st, onScan) else OnlineBody(st)
        }
    }
}

@Composable
private fun Wordmark(size: Int = 46) {
    Row(verticalAlignment = Alignment.Bottom) {
        Text("AgentNo", fontSize = size.sp, fontWeight = FontWeight.Black, color = Ink, letterSpacing = (-2.4).sp, lineHeight = (size + 4).sp)
        Text("\\", fontSize = (size - 3).sp, fontWeight = FontWeight.Light, color = Ink, letterSpacing = (-2).sp, lineHeight = (size + 4).sp)
    }
}

@Composable
private fun RoundIcon(label: String, onClick: () -> Unit) {
    Box(
        modifier = Modifier.size(42.dp).shadow(8.dp, CircleShape, clip = false).clip(CircleShape).background(Card).clickable(onClick = onClick),
        contentAlignment = Alignment.Center,
    ) {
        Text(label, fontSize = if (label.length > 1) 12.sp else 17.sp, color = Ink, fontFamily = FontFamily.Monospace, fontWeight = FontWeight.Medium)
    }
}

@Composable
private fun StatusLine(dot: Color, text: String, modifier: Modifier = Modifier) {
    Row(modifier, verticalAlignment = Alignment.CenterVertically) {
        Box(Modifier.size(7.dp).clip(CircleShape).background(dot))
        Spacer(Modifier.width(8.dp))
        Text(text, fontFamily = FontFamily.Monospace, fontSize = 12.sp, letterSpacing = 1.5.sp, color = Muted, fontWeight = FontWeight.Medium)
    }
}

@Composable
private fun StandbyBody(st: UiState, onScan: () -> Unit) {
    Spacer(Modifier.height(12.dp))
    StatusLine(Subtle, "STANDBY")
    Spacer(Modifier.height(26.dp))
    Box(Modifier.fillMaxWidth().height(210.dp), contentAlignment = Alignment.Center) {
        Canvas(Modifier.size(200.dp)) {
            val w = size.width
            val h = size.height
            val cx = w / 2f
            val cy = h / 2f
            drawCircle(color = PeachBg, radius = w * 0.46f, center = Offset(cx, cy))
            val pw = w * 0.30f
            val ph = h * 0.56f
            drawRoundRect(
                color = Ink,
                topLeft = Offset(cx - pw / 2f, cy - ph / 2f),
                size = Size(pw, ph),
                cornerRadius = CornerRadius(pw * 0.26f, pw * 0.26f),
                style = Stroke(width = 5f, cap = StrokeCap.Round, join = StrokeJoin.Round),
            )
            val q = pw * 0.46f
            val qx = cx - q / 2f
            val qy = cy - q / 2f
            val cell = q * 0.52f
            drawRect(color = Ink, topLeft = Offset(qx, qy), size = Size(cell, cell))
            drawRect(color = Ink, topLeft = Offset(qx + q * 0.48f, qy), size = Size(cell, cell))
            drawRect(color = Ink, topLeft = Offset(qx, qy + q * 0.48f), size = Size(cell, cell))
            drawRect(color = Peach, topLeft = Offset(qx + q * 0.48f, qy + q * 0.48f), size = Size(cell, cell), style = Stroke(width = 4f))
        }
    }
    Column(Modifier.fillMaxWidth(), horizontalAlignment = Alignment.CenterHorizontally) {
        Text("SCAN TO PAIR", fontSize = 21.sp, fontWeight = FontWeight.Bold, letterSpacing = 1.6.sp, color = Ink, fontFamily = FontFamily.Monospace)
        Spacer(Modifier.height(8.dp))
        Text("把手机变成电脑 Agent 的远程执行节点", fontSize = 13.sp, color = Muted)
        Spacer(Modifier.height(28.dp))
        StepRow("01", "电脑终端运行", "agent-node pair")
        Spacer(Modifier.height(12.dp))
        StepRow("02", "扫描终端里的二维码", "同一 Wi-Fi 即可")
        Spacer(Modifier.height(30.dp))
        BigPill("扫码配对", onClick = onScan)
        if (st.lastError != null) {
            Spacer(Modifier.height(14.dp))
            Text(st.lastError, fontSize = 11.sp, color = Danger, fontFamily = FontFamily.Monospace)
        }
    }
}

@Composable
private fun StepRow(idx: String, label: String, mono: String) {
    Row(verticalAlignment = Alignment.CenterVertically) {
        Text(idx, fontFamily = FontFamily.Monospace, fontSize = 11.sp, color = Subtle)
        Spacer(Modifier.width(14.dp))
        Text(label, fontSize = 14.sp, fontWeight = FontWeight.SemiBold, color = Ink)
        Spacer(Modifier.width(10.dp))
        Text(mono, fontFamily = FontFamily.Monospace, fontSize = 11.sp, color = Muted)
    }
}

@Composable
private fun BigPill(text: String, onClick: () -> Unit, dark: Boolean = true) {
    Box(
        modifier = Modifier.width(240.dp).height(56.dp).clip(RoundedCornerShape(999.dp)).background(if (dark) Ink else Card).clickable(onClick = onClick),
        contentAlignment = Alignment.Center,
    ) {
        Text(text, color = if (dark) Paper else Ink, fontSize = 16.sp, fontWeight = FontWeight.SemiBold, letterSpacing = 0.6.sp)
    }
}

@Composable
private fun OnlineBody(st: UiState) {
    StatusLine(
        dot = if (st.online) Sage else Peach,
        text = (if (st.online) "ONLINE" else "CONNECTING") + " · " + (st.serverName ?: "PC"),
    )
    Spacer(Modifier.height(16.dp))
    HeroCard(st)
    Spacer(Modifier.height(18.dp))
    Column(Modifier.fillMaxWidth(), horizontalAlignment = Alignment.CenterHorizontally) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Box(Modifier.size(6.dp).clip(CircleShape).background(Ink))
            Spacer(Modifier.width(7.dp))
            Text(st.device.ifBlank { "Android" }, fontSize = 17.sp, fontWeight = FontWeight.Bold, color = Ink)
        }
        Spacer(Modifier.height(7.dp))
        val cur = st.current
        Text(
            text = (if (cur != null) "RUNNING " + cur.tool else "WAITING FOR JOBS") + " · " + (st.latencyMs?.let { "PC " + it + "ms" } ?: "—"),
            fontFamily = FontFamily.Monospace, fontSize = 11.sp, letterSpacing = 1.3.sp, color = Muted,
        )
        if (!st.online) {
            Spacer(Modifier.height(6.dp))
            Text(st.lastError ?: "正在连接电脑…", fontSize = 11.sp, color = Muted, fontFamily = FontFamily.Monospace)
        }
    }
    Spacer(Modifier.height(28.dp))
    TaskSection(st)
}

@Composable
private fun HeroCard(st: UiState) {
    val transition = rememberInfiniteTransition(label = "pulse")
    val pulse by transition.animateFloat(
        initialValue = 0.15f, targetValue = 0.9f,
        animationSpec = infiniteRepeatable(tween(1200, easing = LinearEasing), RepeatMode.Reverse),
        label = "pulseAlpha",
    )
    Box(
        Modifier.fillMaxWidth().height(230.dp).clip(RoundedCornerShape(30.dp)).background(Card).border(1.dp, Line, RoundedCornerShape(30.dp)),
    ) {
        Canvas(Modifier.fillMaxSize()) {
            val w = size.width
            val h = size.height
            val cx = w / 2f
            val cy = h / 2f
            drawCircle(color = Soft, radius = h * 0.40f, center = Offset(cx, cy))
            drawCircle(color = Paper, radius = h * 0.31f, center = Offset(cx, cy))
            if (st.online) {
                drawCircle(color = Peach.copy(alpha = pulse), radius = h * 0.45f, center = Offset(cx, cy), style = Stroke(width = 3f))
            }
            val pw = h * 0.21f
            val ph = h * 0.46f
            drawRoundRect(
                color = Ink,
                topLeft = Offset(cx - pw / 2f, cy - ph / 2f),
                size = Size(pw, ph),
                cornerRadius = CornerRadius(pw * 0.26f, pw * 0.26f),
                style = Stroke(width = 5f, cap = StrokeCap.Round, join = StrokeJoin.Round),
            )
            val s = pw * 0.26f
            for (i in 0..1) {
                for (j in 0..1) {
                    val tl = Offset(cx - s - s * 0.12f + i * s * 1.1f, cy - s - s * 0.12f + j * s * 1.1f)
                    if (i + j == 1) drawRect(color = Peach, topLeft = tl, size = Size(s * 0.9f, s * 0.9f), style = Stroke(width = 4f))
                    else drawRect(color = Ink, topLeft = tl, size = Size(s * 0.9f, s * 0.9f), style = Fill)
                }
            }
        }
        Text(
            "NODE 01", Modifier.align(Alignment.TopStart).padding(18.dp),
            fontFamily = FontFamily.Monospace, fontSize = 10.sp, letterSpacing = 1.4.sp, color = Subtle,
        )
        Row(Modifier.align(Alignment.TopEnd).padding(18.dp), verticalAlignment = Alignment.CenterVertically) {
            Text((st.battery?.let { it.toString() } ?: "--") + "%", fontFamily = FontFamily.Monospace, fontSize = 11.sp, color = Ink, fontWeight = FontWeight.Medium)
            if (st.charging) Text(" ⚡", fontSize = 11.sp, color = Peach)
        }
        Row(Modifier.align(Alignment.BottomStart).padding(18.dp), verticalAlignment = Alignment.CenterVertically) {
            Text(if (st.online) "● " else "○ ", color = if (st.online) Sage else Subtle, fontSize = 11.sp)
            val cores = if (st.cores > 0) st.cores.toString() + " CORES" else "NODE"
            Text(
                cores + (st.tempC?.let { " · " + it.toInt() + "°C" } ?: ""),
                fontFamily = FontFamily.Monospace, fontSize = 10.sp, letterSpacing = 1.2.sp, color = Muted,
            )
        }
        Text(
            if (st.android.isBlank()) "ANDROID" else st.android.uppercase(Locale.US),
            Modifier.align(Alignment.BottomEnd).padding(18.dp),
            fontFamily = FontFamily.Monospace, fontSize = 10.sp, letterSpacing = 1.2.sp, color = Subtle,
        )
    }
}

@Composable
private fun TaskSection(st: UiState) {
    var filter by remember { mutableStateOf("all") }
    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        Text("Tasks", fontSize = 23.sp, fontWeight = FontWeight.SemiBold, color = Ink)
        Spacer(Modifier.width(8.dp))
        Text(st.recent.size.toString(), fontFamily = FontFamily.Monospace, fontSize = 14.sp, color = Muted)
        Spacer(Modifier.weight(1f))
        Text("JOBS " + st.jobsDone, fontFamily = FontFamily.Monospace, fontSize = 10.sp, letterSpacing = 1.2.sp, color = Subtle)
    }
    Spacer(Modifier.height(10.dp))
    Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        for (f in listOf("all", "sh", "js", "bench")) {
            val active = filter == f
            Box(
                Modifier.clip(RoundedCornerShape(999.dp))
                    .background(if (active) Ink else Color.Transparent)
                    .border(1.dp, if (active) Ink else Line, RoundedCornerShape(999.dp))
                    .clickable { filter = f }
                    .padding(horizontal = 16.dp, vertical = 8.dp),
            ) {
                Text(f, fontFamily = FontFamily.Monospace, fontSize = 12.sp, color = if (active) Paper else Muted)
            }
        }
    }
    Spacer(Modifier.height(6.dp))
    st.current?.let { j ->
        Box(
            Modifier.fillMaxWidth().padding(vertical = 6.dp).clip(RoundedCornerShape(18.dp)).background(Ink)
                .padding(horizontal = 16.dp, vertical = 13.dp),
        ) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text("▶ ", color = Peach, fontSize = 12.sp)
                Text(j.tool, color = Paper, fontFamily = FontFamily.Monospace, fontSize = 12.sp)
                Spacer(Modifier.width(10.dp))
                Text(
                    j.preview.ifBlank { "…" }, color = Paper, fontSize = 12.sp, maxLines = 1,
                    overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f),
                )
            }
        }
    }
    val list = st.recent.filter { filter == "all" || it.tool == filter }
    if (list.isEmpty()) {
        Text(
            "NO TASKS YET · 等待电脑下发任务", Modifier.padding(vertical = 24.dp),
            fontFamily = FontFamily.Monospace, fontSize = 11.sp, letterSpacing = 1.1.sp, color = Subtle,
        )
    } else {
        for (j in list.take(12)) {
            JobRow(j)
            Box(Modifier.fillMaxWidth().height(1.dp).background(Line))
        }
    }
    Spacer(Modifier.height(20.dp))
}

@Composable
private fun JobRow(j: JobView) {
    Row(Modifier.fillMaxWidth().padding(vertical = 13.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(j.id.takeLast(4), fontFamily = FontFamily.Monospace, fontSize = 11.sp, color = Subtle, modifier = Modifier.width(46.dp))
        Text(j.tool, fontFamily = FontFamily.Monospace, fontSize = 12.sp, color = Ink, fontWeight = FontWeight.Medium, modifier = Modifier.width(62.dp))
        Text(
            j.preview.ifBlank { "—" }, fontSize = 12.sp, color = Muted,
            maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f),
        )
        Spacer(Modifier.width(10.dp))
        Text(
            j.ms?.let { if (it >= 1000) String.format(Locale.US, "%.1fs", it / 1000.0) else it.toString() + "ms" } ?: "…",
            fontFamily = FontFamily.Monospace, fontSize = 11.sp, color = Muted,
        )
        Spacer(Modifier.width(10.dp))
        Text(
            if (j.status == "done") "✓" else if (j.status == "failed") "✗" else "·",
            fontSize = 13.sp,
            color = if (j.status == "done") Sage else if (j.status == "failed") Danger else Peach,
        )
    }
}

// ───────────────────────────── 日志页 ─────────────────────────────

@Composable
private fun LogsScreen(st: UiState, onBack: () -> Unit) {
    val listState = rememberLazyListState()
    LaunchedEffect(st.logs.size) {
        if (st.logs.isNotEmpty()) {
            runCatching { listState.animateScrollToItem(st.logs.size - 1) }
        }
    }
    Column(Modifier.fillMaxSize().padding(horizontal = 22.dp)) {
        Row(Modifier.fillMaxWidth().padding(top = 18.dp), verticalAlignment = Alignment.CenterVertically) {
            Text("Logs", fontSize = 34.sp, fontWeight = FontWeight.Black, letterSpacing = (-1).sp, color = Ink)
            Spacer(Modifier.width(12.dp))
            StatusLine(
                dot = if (st.current != null) Peach else if (st.online) Sage else Subtle,
                text = if (st.current != null) "RUNNING" else if (st.online) "LIVE" else "IDLE",
            )
            Spacer(Modifier.weight(1f))
            RoundIcon("←", onBack)
        }
        val last = st.recent.firstOrNull()
        Text(
            if (last != null) "#" + last.id + " · " + last.tool + " · " + (last.ms?.toString() ?: "-") + "ms · " + last.status.uppercase(Locale.US) else "NO JOBS YET",
            fontFamily = FontFamily.Monospace, fontSize = 10.sp, letterSpacing = 1.sp, color = Subtle,
            modifier = Modifier.padding(top = 8.dp, bottom = 12.dp),
        )
        Box(
            Modifier.fillMaxWidth().weight(1f).padding(bottom = 104.dp).clip(RoundedCornerShape(22.dp)).background(Card).border(1.dp, Line, RoundedCornerShape(22.dp)),
        ) {
            if (st.logs.isEmpty()) {
                Text("等待任务…", Modifier.align(Alignment.Center), fontFamily = FontFamily.Monospace, fontSize = 12.sp, color = Subtle)
            } else {
                LazyColumn(
                    state = listState,
                    contentPadding = PaddingValues(16.dp),
                    verticalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    items(st.logs) { line ->
                        Text(
                            line, fontFamily = FontFamily.Monospace, fontSize = 11.sp, lineHeight = 16.sp,
                            color = if (line.contains("✗") || line.contains("中断")) Danger else Ink,
                        )
                    }
                }
            }
        }
    }
}

// ───────────────────────────── 设置页 ─────────────────────────────

@Composable
private fun SettingsScreen(st: UiState, onScan: () -> Unit, onUnpair: () -> Unit) {
    val ctx = LocalContext.current
    var allowShell by remember { mutableStateOf(Prefs.allowShell(ctx)) }
    var chargeOnly by remember { mutableStateOf(Prefs.chargeOnly(ctx)) }
    var bootStart by remember { mutableStateOf(Prefs.bootStart(ctx)) }
    val ignoringBattery by produceState(initialValue = isIgnoringBattery(ctx)) {
        while (true) {
            value = isIgnoringBattery(ctx)
            delay(1500)
        }
    }
    Column(
        Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(horizontal = 22.dp).padding(bottom = 112.dp),
    ) {
        Text("Settings", Modifier.padding(top = 18.dp), fontSize = 34.sp, fontWeight = FontWeight.Black, letterSpacing = (-1).sp, color = Ink)
        Text(
            "NODE " + (st.serverName ?: "—") + " · v" + BuildConfig.VERSION_NAME,
            Modifier.padding(top = 5.dp), fontFamily = FontFamily.Monospace, fontSize = 10.sp, letterSpacing = 1.3.sp, color = Subtle,
        )
        Spacer(Modifier.height(20.dp))
        SettingSwitch("允许 shell 执行", "关闭后只保留 sysinfo / bench / fetch / js", allowShell) {
            allowShell = it
            Prefs.setAllowShell(ctx, it)
        }
        SettingSwitch("仅充电时执行", "保护电池：没插电时拒绝任务（返回 not_charging）", chargeOnly) {
            chargeOnly = it
            Prefs.setChargeOnly(ctx, it)
        }
        SettingSwitch("开机自动启动", "重启手机后自动回到等待任务", bootStart) {
            bootStart = it
            Prefs.setBootStart(ctx, it)
        }
        Spacer(Modifier.height(10.dp))
        Text("KEEP ALIVE", fontFamily = FontFamily.Monospace, fontSize = 10.sp, letterSpacing = 1.4.sp, color = Subtle, modifier = Modifier.padding(bottom = 10.dp))
        Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            SmallPill(if (ignoringBattery) "电池优化已关闭 ✓" else "忽略电池优化", onClick = {
                try {
                    ctx.startActivity(Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:" + ctx.packageName)))
                } catch (_: Exception) {
                    try { ctx.startActivity(Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS)) } catch (_: Exception) { }
                }
            })
            SmallPill("应用电池设置", onClick = {
                try { ctx.startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + ctx.packageName))) } catch (_: Exception) { }
            })
        }
        Spacer(Modifier.height(12.dp))
        Text(
            "小米 / 华为 / OPPO / vivo 还需在系统设置里允许「自启动」，并把电池策略设为「不限制」——否则锁屏几分钟后进程会被系统杀掉。",
            fontSize = 11.sp, lineHeight = 17.sp, color = Muted,
        )
        Spacer(Modifier.height(24.dp))
        Text("PAIRING", fontFamily = FontFamily.Monospace, fontSize = 10.sp, letterSpacing = 1.4.sp, color = Subtle, modifier = Modifier.padding(bottom = 10.dp))
        Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            SmallPill("重新扫码配对", onClick = onScan)
            SmallPill("断开配对", danger = true, onClick = onUnpair)
        }
        Spacer(Modifier.height(28.dp))
        Text("AGENT NODE · FILMROL EDITION", fontFamily = FontFamily.Monospace, fontSize = 10.sp, letterSpacing = 1.3.sp, color = Subtle)
        Text(
            "工作区：应用私有目录 workspace/（push / pull 的落点）；日志与任务历史只存本机内存。",
            fontSize = 11.sp, lineHeight = 17.sp, color = Muted, modifier = Modifier.padding(top = 6.dp),
        )
    }
}

@Composable
private fun SettingSwitch(title: String, sub: String, checked: Boolean, onChange: (Boolean) -> Unit) {
    Row(Modifier.fillMaxWidth().padding(vertical = 12.dp), verticalAlignment = Alignment.CenterVertically) {
        Column(Modifier.weight(1f)) {
            Text(title, fontSize = 15.sp, fontWeight = FontWeight.Medium, color = Ink)
            Spacer(Modifier.height(3.dp))
            Text(sub, fontSize = 11.sp, lineHeight = 16.sp, color = Muted)
        }
        Spacer(Modifier.width(12.dp))
        Switch(
            checked = checked, onCheckedChange = onChange,
            colors = SwitchDefaults.colors(
                checkedThumbColor = Card, checkedTrackColor = Ink,
                uncheckedThumbColor = Card, uncheckedTrackColor = Color(0xFFD8D5CD), uncheckedBorderColor = Color.Transparent,
            ),
        )
    }
}

@Composable
private fun SmallPill(text: String, danger: Boolean = false, onClick: () -> Unit) {
    Box(
        Modifier.clip(RoundedCornerShape(999.dp))
            .background(if (danger) Color(0xFFF7E4DE) else Card)
            .border(1.dp, if (danger) Color(0x33B4432F) else Line, RoundedCornerShape(999.dp))
            .clickable(onClick = onClick)
            .padding(horizontal = 16.dp, vertical = 11.dp),
    ) {
        Text(text, fontSize = 12.sp, fontWeight = FontWeight.Medium, color = if (danger) Danger else Ink)
    }
}

// ───────────────────────────── 底部胶囊导航 ─────────────────────────────

@Composable
private fun Dock(tab: Int, onTab: (Int) -> Unit, modifier: Modifier = Modifier) {
    Row(
        modifier = modifier.shadow(20.dp, RoundedCornerShape(999.dp), clip = false).clip(RoundedCornerShape(999.dp))
            .background(Color(0xF2FFFFFF)).border(1.dp, Line, RoundedCornerShape(999.dp)).padding(6.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(2.dp),
    ) {
        DockItem("节点", "◉", tab == 0) { onTab(0) }
        DockItem("日志", "≡", tab == 1) { onTab(1) }
        DockItem("设置", "⚙", tab == 2) { onTab(2) }
    }
}

@Composable
private fun DockItem(label: String, icon: String, active: Boolean, onClick: () -> Unit) {
    Row(
        modifier = Modifier.clip(RoundedCornerShape(999.dp)).background(if (active) PeachBg else Color.Transparent)
            .clickable(onClick = onClick).padding(horizontal = 15.dp, vertical = 11.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(icon, fontSize = 13.sp, color = if (active) Peach else Muted)
        Spacer(Modifier.width(5.dp))
        Text(label, fontSize = 12.sp, fontWeight = if (active) FontWeight.SemiBold else FontWeight.Normal, color = if (active) Peach else Muted)
    }
}

// ───────────────────────────── 帮助函数 ─────────────────────────────

private fun pairFromQr(ctx: Context, text: String): String {
    return try {
        val j = JSONObject(text)
        if (j.optString("t") != "agent-node") return "这不是 Agent 节点二维码（电脑上运行 agent-node pair）"
        val ips = j.optJSONArray("ips")
        val port = j.optInt("port", 8770)
        val token = j.optString("token", "")
        val name = j.optString("name", "PC").ifBlank { "PC" }
        if (token.isBlank()) return "二维码缺少令牌，请在电脑上重新运行 agent-node pair"
        val urls = ArrayList<String>()
        if (ips != null) {
            for (i in 0 until ips.length()) {
                val ip = ips.optString(i, "")
                if (ip.isNotBlank()) urls.add("http://" + ip + ":" + port)
            }
        }
        val host = name.trim()
        if (host.isNotEmpty() && !host.contains(" ")) urls.add("http://" + host + ".local:" + port)
        if (urls.isEmpty()) return "二维码里没有可用地址（电脑没连局域网？）"
        Prefs.setPair(ctx, urls, token, name)
        NodeState.update { UiState(paired = true, serverName = name, device = it.device, android = it.android, cores = it.cores) }
        try { ContextCompat.startForegroundService(ctx, Intent(ctx, NodeService::class.java)) } catch (_: Exception) { }
        "已配对「" + name + "」，正在连接…"
    } catch (e: Exception) {
        "二维码解析失败：" + (e.message ?: "格式不对")
    }
}

private fun restartService(ctx: Context) {
    ctx.stopService(Intent(ctx, NodeService::class.java))
    android.os.Handler(android.os.Looper.getMainLooper()).postDelayed({
        if (Prefs.pair(ctx) != null) {
            try { ContextCompat.startForegroundService(ctx, Intent(ctx, NodeService::class.java)) } catch (_: Exception) { }
        }
    }, 350)
}

private fun isIgnoringBattery(ctx: Context): Boolean {
    return try {
        val pm = ctx.getSystemService(Context.POWER_SERVICE) as PowerManager
        pm.isIgnoringBatteryOptimizations(ctx.packageName)
    } catch (_: Exception) {
        false
    }
}
