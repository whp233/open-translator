package com.whp233.agentnode

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Bundle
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
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.RoundRect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.ClipOp
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.clipPath
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.content.ContextCompat
import com.google.zxing.BarcodeFormat
import com.google.zxing.ResultPoint
import com.journeyapps.barcodescanner.BarcodeCallback
import com.journeyapps.barcodescanner.BarcodeResult
import com.journeyapps.barcodescanner.BarcodeView
import com.journeyapps.barcodescanner.DefaultDecoderFactory

/**
 * 竖屏 FilmRo\l 极简扫码页：
 * 替换 ZXing 默认横屏红线 CaptureActivity，零新增依赖。
 */
class ScanActivity : ComponentActivity() {
    companion object {
        const val EXTRA_QR_TEXT = "extra_qr_text"
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContent {
            ScanScreen(
                onResult = { text ->
                    setResult(RESULT_OK, Intent().putExtra(EXTRA_QR_TEXT, text))
                    finish()
                },
                onClose = { finish() },
            )
        }
    }
}

@Composable
private fun ScanScreen(
    onResult: (String) -> Unit,
    onClose: () -> Unit,
) {
    val ctx = LocalContext.current
    var hasCamera by remember {
        mutableStateOf(
            ContextCompat.checkSelfPermission(ctx, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED
        )
    }
    var torchOn by remember { mutableStateOf(false) }
    var handled by remember { mutableStateOf(false) }
    var barcodeViewRef by remember { mutableStateOf<BarcodeView?>(null) }

    val permLauncher = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        hasCamera = granted
    }

    LaunchedEffect(Unit) {
        if (!hasCamera) permLauncher.launch(Manifest.permission.CAMERA)
    }

    DisposableEffect(Unit) {
        onDispose {
            barcodeViewRef?.pause()
        }
    }

    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(Color(0xFF0E0E0D)),
    ) {
        if (hasCamera) {
            AndroidView(
                modifier = Modifier.fillMaxSize(),
                factory = { context ->
                    BarcodeView(context).apply {
                        decoderFactory = DefaultDecoderFactory(listOf(BarcodeFormat.QR_CODE))
                        decodeContinuous(object : BarcodeCallback {
                            override fun barcodeResult(result: BarcodeResult?) {
                                val text = result?.text
                                if (!handled && !text.isNullOrBlank()) {
                                    handled = true
                                    pause()
                                    onResult(text)
                                }
                            }

                            override fun possibleResultPoints(resultPoints: List<ResultPoint>?) = Unit
                        })
                        resume()
                        barcodeViewRef = this
                    }
                },
                update = { view ->
                    view.setTorch(torchOn)
                },
            )

            ScannerOverlay()
        } else {
            Column(
                modifier = Modifier
                    .fillMaxSize()
                    .padding(32.dp),
                verticalArrangement = Arrangement.Center,
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                Text("需要相机权限来扫描配对二维码", color = Color(0xFFF3F2EE), fontSize = 14.sp)
                Spacer(Modifier.height(16.dp))
                Button(
                    onClick = { permLauncher.launch(Manifest.permission.CAMERA) },
                    shape = RoundedCornerShape(999.dp),
                    colors = ButtonDefaults.buttonColors(
                        containerColor = Color(0xFFF3F2EE),
                        contentColor = Color(0xFF141413),
                    ),
                ) {
                    Text("授予相机权限", fontWeight = FontWeight.SemiBold)
                }
            }
        }

        // ── 顶部极简操作栏 ──
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .statusBarsPadding()
                .padding(horizontal = 20.dp, vertical = 14.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.SpaceBetween,
        ) {
            CircleHudButton(label = "✕", active = false, onClick = onClose)
            Text(
                text = "AGENT NODE \\\\ SCAN",
                fontFamily = FontFamily.Monospace,
                fontSize = 11.sp,
                letterSpacing = 1.4.sp,
                color = Color(0xE6F3F2EE),
            )
            CircleHudButton(
                label = if (torchOn) "亮" else "灯",
                active = torchOn,
                onClick = { if (hasCamera) torchOn = !torchOn },
            )
        }

        // ── 底部极简提示胶囊 ──
        Box(
            modifier = Modifier
                .align(Alignment.BottomCenter)
                .navigationBarsPadding()
                .padding(bottom = 42.dp)
                .clip(RoundedCornerShape(999.dp))
                .background(Color(0x9E171717))
                .border(1.dp, Color(0x2EFFFFFF), RoundedCornerShape(999.dp))
                .padding(horizontal = 18.dp, vertical = 10.dp),
        ) {
            Text(
                text = "对准电脑端 agent-node pair 的二维码",
                color = Color(0xFFF3F2EE),
                fontSize = 13.sp,
                fontWeight = FontWeight.Medium,
            )
        }
    }
}

@Composable
private fun CircleHudButton(label: String, active: Boolean, onClick: () -> Unit) {
    Box(
        modifier = Modifier
            .size(40.dp)
            .clip(CircleShape)
            .background(if (active) Color(0xFFEE976E) else Color(0x8A171717))
            .border(1.dp, if (active) Color.Transparent else Color(0x2EFFFFFF), CircleShape)
            .clickable(onClick = onClick),
        contentAlignment = Alignment.Center,
    ) {
        Text(
            text = label,
            color = if (active) Color(0xFF141413) else Color(0xFFF3F2EE),
            fontSize = 14.sp,
            fontWeight = FontWeight.SemiBold,
        )
    }
}

@Composable
private fun ScannerOverlay() {
    val transition = rememberInfiniteTransition(label = "scanBeam")
    val beamProgress by transition.animateFloat(
        initialValue = 0f,
        targetValue = 1f,
        animationSpec = infiniteRepeatable(
            animation = tween(durationMillis = 2200, easing = LinearEasing),
            repeatMode = RepeatMode.Reverse,
        ),
        label = "beamY",
    )

    Canvas(modifier = Modifier.fillMaxSize()) {
        val boxSize = minOf(size.width * 0.66f, 260.dp.toPx())
        val left = (size.width - boxSize) / 2f
        val top = (size.height - boxSize) / 2f - 18.dp.toPx()
        val radius = 26.dp.toPx()

        val cutout = Path().apply {
            addRoundRect(
                RoundRect(
                    rect = Rect(left, top, left + boxSize, top + boxSize),
                    cornerRadius = CornerRadius(radius, radius),
                )
            )
        }

        // 柔和半透明暗幕（圆角矩形镂空）
        clipPath(cutout, clipOp = ClipOp.Difference) {
            drawRect(color = Color(0x8F0B0B0A))
        }

        // 细边取景框轮廓
        drawRoundRect(
            color = Color(0x40FFFFFF),
            topLeft = Offset(left, top),
            size = Size(boxSize, boxSize),
            cornerRadius = CornerRadius(radius, radius),
            style = androidx.compose.ui.graphics.drawscope.Stroke(width = 1.dp.toPx()),
        )

        // 四角柔和暖橙角标
        val cornerLen = 22.dp.toPx()
        val strokeW = 3.dp.toPx()
        val accent = Color(0xFFEE976E)
        val inset = 1.5.dp.toPx()
        // 左上
        drawLine(accent, Offset(left + radius * 0.6f, top + inset), Offset(left + radius * 0.6f + cornerLen, top + inset), strokeW, StrokeCap.Round)
        drawLine(accent, Offset(left + inset, top + radius * 0.6f), Offset(left + inset, top + radius * 0.6f + cornerLen), strokeW, StrokeCap.Round)
        // 右上
        drawLine(accent, Offset(left + boxSize - radius * 0.6f, top + inset), Offset(left + boxSize - radius * 0.6f - cornerLen, top + inset), strokeW, StrokeCap.Round)
        drawLine(accent, Offset(left + boxSize - inset, top + radius * 0.6f), Offset(left + boxSize - inset, top + radius * 0.6f + cornerLen), strokeW, StrokeCap.Round)
        // 左下
        drawLine(accent, Offset(left + radius * 0.6f, top + boxSize - inset), Offset(left + radius * 0.6f + cornerLen, top + boxSize - inset), strokeW, StrokeCap.Round)
        drawLine(accent, Offset(left + inset, top + boxSize - radius * 0.6f), Offset(left + inset, top + boxSize - radius * 0.6f - cornerLen), strokeW, StrokeCap.Round)
        // 右下
        drawLine(accent, Offset(left + boxSize - radius * 0.6f, top + boxSize - inset), Offset(left + boxSize - radius * 0.6f - cornerLen, top + boxSize - inset), strokeW, StrokeCap.Round)
        drawLine(accent, Offset(left + boxSize - inset, top + boxSize - radius * 0.6f), Offset(left + boxSize - inset, top + boxSize - radius * 0.6f - cornerLen), strokeW, StrokeCap.Round)

        // 平滑渐变扫描光带（替代丑陋的细红线）
        val beamY = top + 18.dp.toPx() + (boxSize - 36.dp.toPx()) * beamProgress
        val pad = 16.dp.toPx()
        drawLine(
            brush = Brush.horizontalGradient(
                colors = listOf(Color.Transparent, Color(0xFFEE976E), Color(0xFFF7ECE4), Color(0xFFEE976E), Color.Transparent),
                startX = left + pad,
                endX = left + boxSize - pad,
            ),
            start = Offset(left + pad, beamY),
            end = Offset(left + boxSize - pad, beamY),
            strokeWidth = 2.4.dp.toPx(),
            cap = StrokeCap.Round,
        )
    }
}
