package com.whp233.agentnode

import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.update

data class JobView(
    val id: String,
    val tool: String,
    val status: String, // running / done / failed
    val ms: Long?,
    val preview: String,
    val at: Long,
    val exit: Int? = null,
)

data class UiState(
    val paired: Boolean = false,
    val serverName: String? = null,
    val online: Boolean = false,
    val lastSeenAt: Long? = null,
    val latencyMs: Int? = null,
    val device: String = "",
    val android: String = "",
    val cores: Int = 0,
    val battery: Int? = null,
    val charging: Boolean = false,
    val tempC: Float? = null,
    val current: JobView? = null,
    val recent: List<JobView> = emptyList(),
    val logs: List<String> = emptyList(),
    val jobsDone: Int = 0,
    val lastError: String? = null,
)

/** 进程内单一状态源：Service 写，Compose 读（StateFlow 跨线程安全）。 */
object NodeState {
    val state = MutableStateFlow(UiState())
    fun update(block: (UiState) -> UiState) { state.update(block) }
    fun log(line: String) {
        val stamp = java.text.SimpleDateFormat("HH:mm:ss", java.util.Locale.US).format(java.util.Date())
        state.update { s -> s.copy(logs = (s.logs + (stamp + " " + line)).takeLast(240)) }
    }
}
