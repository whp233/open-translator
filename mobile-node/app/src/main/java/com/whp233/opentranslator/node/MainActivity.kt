package com.whp233.opentranslator.node

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.provider.Settings
import androidx.activity.ComponentActivity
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
import androidx.compose.material3.TextField
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.unit.dp
import androidx.core.content.ContextCompat
import java.net.Inet4Address
import java.net.NetworkInterface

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
    val ctx = androidx.compose.ui.platform.LocalContext.current
    var token by remember { mutableStateOf(NodePrefs.getToken(ctx) ?: "") }
    var localhostOnly by remember { mutableStateOf(NodePrefs.isLocalhostOnly(ctx)) }
    var running by remember { mutableStateOf(false) }
    var status by remember { mutableStateOf("节点未启动") }
    val ipText = remember { localIpText() }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .verticalScroll(rememberScrollState())
            .padding(20.dp)
    ) {
        Text("OT 计算节点", style = MaterialTheme.typography.headlineSmall)
        Spacer(Modifier.height(6.dp))
        Text(
            "与电脑端汉化工作台同协议：8765 端口 · " +
                if (localhostOnly) "仅本机（USB 转发）" else "局域网 $ipText",
            style = MaterialTheme.typography.bodyMedium
        )
        Spacer(Modifier.height(16.dp))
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
        Spacer(Modifier.height(10.dp))
        TextField(
            value = token,
            onValueChange = { token = it },
            label = { Text("配对码（局域网模式必填，与电脑端设置一致）") },
            singleLine = true,
            modifier = Modifier.fillMaxWidth()
        )
        Spacer(Modifier.height(10.dp))
        Button(
            onClick = {
                NodePrefs.setToken(ctx, token.takeIf { it.isNotBlank() })
                onStart()
                running = true
                status = "节点运行中。改配对码/监听模式后请重启节点。"
            },
            modifier = Modifier.fillMaxWidth()
        ) { Text(if (running) "重启节点" else "启动节点") }
        Spacer(Modifier.height(8.dp))
        OutlinedButton(
            onClick = {
                onStop()
                running = false
                status = "节点未启动"
            },
            modifier = Modifier.fillMaxWidth()
        ) { Text("停止节点") }
        Spacer(Modifier.height(16.dp))
        Text(status, style = MaterialTheme.typography.bodyMedium)
        Spacer(Modifier.height(6.dp))
        Text(
            "电脑端设置 → 视觉节点地址：\n" +
                if (localhostOnly) "http://127.0.0.1:8765（USB：adb forward tcp:8765 tcp:8765）"
                else "http://$ipText:8765",
            style = MaterialTheme.typography.bodySmall,
            fontFamily = FontFamily.Monospace
        )
        Spacer(Modifier.height(16.dp))
        OutlinedButton(onClick = onOpenInstallPermission, modifier = Modifier.fillMaxWidth()) {
            Text("允许安装更新（自更新需要）")
        }
        Spacer(Modifier.height(8.dp))
        Text(
            "M0 里程碑：仅 /health 可用；切图 / 切框 / 修图随后接入。",
            style = MaterialTheme.typography.bodySmall
        )
    }
}

private fun localIpText(): String {
    return try {
        NetworkInterface.getNetworkInterfaces().toList()
            .flatMap { it.inetAddresses.toList() }
            .firstOrNull { it is Inet4Address && !it.isLoopbackAddress }
            ?.hostAddress ?: "未连网"
    } catch (e: Exception) {
        "未连网"
    }
}
