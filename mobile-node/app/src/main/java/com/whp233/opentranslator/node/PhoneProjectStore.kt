package com.whp233.opentranslator.node

import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.UUID
import java.util.concurrent.locks.ReentrantLock
import kotlin.concurrent.withLock

/**
 * 手机主机版工程存储：与 PC 端 `src/storage/project-store.js` 同盘上结构与同契约。
 *
 * 目录：filesDir/projects/<projId>/project.json + raw|auto|paint|mask/
 * ID 规则：proj_<base36 时间>_<6位随机>、p_<base36>_<4位随机>（与 PC 版同格式，互迁零改名）。
 * 原子写：写临时文件再 rename；每工程一把锁（PC 版 _withLock 等价）。
 *
 * 本文件只做存储层（无 HTTP、无推理），`HostServer` 调用它拼 API。
 */
class PhoneProjectStore(private val rootDir: File) {

    private val locks = HashMap<String, ReentrantLock>()
    private val locksGuard = Any()

    private fun lockFor(id: String): ReentrantLock = synchronized(locksGuard) {
        locks.getOrPut(id) { ReentrantLock() }
    }

    private fun <T> withLock(key: String, fn: () -> T): T = lockFor(key).withLock(fn)

    private fun safeId(id: String?): String =
        (id ?: "").filter { it.isLetterOrDigit() || it == '_' || it == '-' }

    fun projectDir(projectId: String): File {
        val clean = safeId(projectId)
        require(clean.isNotEmpty()) { "无效的工程 ID" }
        return File(rootDir, clean)
    }

    private fun nowIso(): String =
        SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.US).apply { timeZone = java.util.TimeZone.getTimeZone("UTC") }
            .format(Date())

    private fun readProject(projectId: String): JSONObject {
        val meta = File(projectDir(projectId), "project.json")
        check(meta.isFile) { "找不到工程: $projectId" }
        return JSONObject(meta.readText())
    }

    private fun writeProject(project: JSONObject): JSONObject {
        val dir = projectDir(project.getString("id"))
        dir.mkdirs()
        project.put("updatedAt", nowIso())
        val tmp = File(dir, "project.${UUID.randomUUID().toString().take(8)}.tmp")
        tmp.writeText(project.toString(2))
        val meta = File(dir, "project.json")
        check(tmp.renameTo(meta)) { "project.json 原子替换失败" }
        return project
    }

    fun ensureRoot() {
        rootDir.mkdirs()
    }

    fun listProjects(): JSONArray {
        ensureRoot()
        val list = ArrayList<JSONObject>()
        rootDir.listFiles()?.forEach { entry ->
            if (!entry.isDirectory) return@forEach
            val meta = File(entry, "project.json")
            if (!meta.isFile) return@forEach
            try {
                val data = JSONObject(meta.readText())
                val pages = data.optJSONArray("pages")
                list.add(
                    JSONObject()
                        .put("id", data.optString("id"))
                        .put("name", data.optString("name"))
                        .put("pageCount", pages?.length() ?: 0)
                        .put("updatedAt", data.optString("updatedAt"))
                )
            } catch (_: Exception) {
                // 忽略无效目录，与 PC 版一致
            }
        }
        list.sortByDescending { it.optString("updatedAt") }
        val arr = JSONArray()
        list.forEach { arr.put(it) }
        return arr
    }

    fun createProject(name: String?): JSONObject {
        ensureRoot()
        val id = "proj_${System.currentTimeMillis().toString(36)}_${UUID.randomUUID().toString().take(6)}"
        val dir = projectDir(id)
        listOf("raw", "auto", "paint", "mask").forEach { File(dir, it).mkdirs() }
        val now = nowIso()
        val project = JSONObject()
            .put("id", id)
            .put("name", name?.trim()?.takeIf { it.isNotEmpty() } ?: "未命名漫画工程")
            .put("createdAt", now)
            .put("updatedAt", now)
            .put("workContext", "")
            .put("glossary", JSONArray())
            .put("stylePrompt", "")
            .put("sfxMode", "translate")
            .put("pages", JSONArray())
        return withLock(id) { writeProject(project) }
    }

    fun getProject(projectId: String): JSONObject =
        withLock(safeId(projectId)) { readProject(projectId) }

    fun saveProject(project: JSONObject): JSONObject {
        val id = safeId(project.optString("id"))
        require(id.isNotEmpty()) { "无效的工程 ID" }
        val copy = JSONObject(project.toString()).put("id", id)
        return withLock(id) { writeProject(copy) }
    }

    fun renameProject(projectId: String, name: String): JSONObject {
        val trimmed = name.trim()
        require(trimmed.isNotEmpty()) { "工程名称不能为空" }
        return updateProject(projectId) { it.put("name", trimmed) }
    }

    fun updateProject(projectId: String, mutator: (JSONObject) -> Unit): JSONObject {
        val id = safeId(projectId)
        return withLock(id) {
            val project = readProject(id)
            mutator(project)
            writeProject(project)
        }
    }

    fun deleteProject(projectId: String): JSONObject {
        val id = safeId(projectId)
        return withLock(id) {
            val dir = projectDir(id)
            check(File(dir, "project.json").isFile) { "找不到工程: $projectId" }
            check(dir.deleteRecursively()) { "删除工程失败: $projectId" }
            JSONObject().put("deleted", true).put("id", id)
        }
    }

    fun addPageFromDataUrl(projectId: String, filename: String?, dataUrl: String, width: Int, height: Int): JSONObject {
        val match = Regex("""^data:([^;]+);base64,(.+)$""", RegexOption.DOT_MATCHES_ALL).find(dataUrl)
            ?: throw IllegalArgumentException("图片格式无效，需为 Base64 Data URL")
        val mime = match.groupValues[1]
        val bytes = android.util.Base64.decode(match.groupValues[2], android.util.Base64.DEFAULT)
        val ext = extFromMime(mime)
        val pageId = "p_${System.currentTimeMillis().toString(36)}_${UUID.randomUUID().toString().take(4)}"
        val storedName = "$pageId$ext"
        val cleanName = (filename ?: storedName).substringAfterLast('/').substringAfterLast('\\')

        return withLock(safeId(projectId)) {
            val project = readProject(projectId)
            val rawDir = File(projectDir(projectId), "raw").apply { mkdirs() }
            File(rawDir, storedName).writeBytes(bytes)
            val page = JSONObject()
                .put("id", pageId)
                .put("originalFilename", cleanName)
                .put("rawFile", storedName)
                .put("autoInpaintFile", JSONObject.NULL)
                .put("paintFile", JSONObject.NULL)
                .put("maskFile", JSONObject.NULL)
                .put("width", width)
                .put("height", height)
                .put("ocrRawText", "")
                .put("boxes", JSONArray())
            val pages = project.optJSONArray("pages") ?: JSONArray().also { project.put("pages", it) }
            pages.put(page)
            writeProject(project)
            page
        }
    }

    fun deletePage(projectId: String, pageId: String): JSONObject {
        return withLock(safeId(projectId)) {
            val project = readProject(projectId)
            val pages = project.optJSONArray("pages") ?: JSONArray()
            var idx = -1
            for (i in 0 until pages.length()) {
                if (pages.optJSONObject(i)?.optString("id") == pageId) { idx = i; break }
            }
            check(idx >= 0) { "找不到页面: $pageId" }
            val page = pages.getJSONObject(idx)
            pages.remove(idx)
            val dir = projectDir(projectId)
            val trashDir = File(dir, ".trash/del_${safeId(pageId)}_${System.currentTimeMillis()}").apply { mkdirs() }
            for ((field, folder) in listOf(
                "rawFile" to "raw", "autoInpaintFile" to "auto",
                "paintFile" to "paint", "maskFile" to "mask"
            )) {
                val name = page.optString(field)
                if (name.isEmpty() || name == "null") continue
                try {
                    File(File(dir, folder), name).renameTo(File(trashDir, name))
                } catch (_: Exception) {
                    // 缺失则跳过
                }
            }
            writeProject(project)
            JSONObject().put("deletedPageId", pageId).put("project", project)
        }
    }

    fun reorderPages(projectId: String, pageIds: List<String>): JSONObject =
        updateProject(projectId) { project ->
            val pages = project.optJSONArray("pages") ?: JSONArray()
            val byId = LinkedHashMap<String, JSONObject>()
            for (i in 0 until pages.length()) {
                val p = pages.optJSONObject(i) ?: continue
                byId[p.optString("id")] = p
            }
            val next = JSONArray()
            pageIds.forEach { pid -> byId.remove(pid)?.let { next.put(it) } }
            byId.values.forEach { next.put(it) }
            project.put("pages", next)
        }

    fun saveLayerPng(projectId: String, pageId: String, layerType: String, dataUrl: String): JSONObject {
        val (folder, field, suffix) = when (layerType) {
            "paint" -> Triple("paint", "paintFile", "paint")
            "auto" -> Triple("auto", "autoInpaintFile", "auto")
            "mask" -> Triple("mask", "maskFile", "mask")
            else -> throw IllegalArgumentException("不支持的图层类型: $layerType")
        }
        val match = Regex("""^data:image/png;base64,(.+)$""", RegexOption.DOT_MATCHES_ALL).find(dataUrl)
            ?: throw IllegalArgumentException("$layerType 图层必须为 PNG Base64 Data URL")
        val bytes = android.util.Base64.decode(match.groupValues[1], android.util.Base64.DEFAULT)

        return withLock(safeId(projectId)) {
            val project = readProject(projectId)
            val pages = project.optJSONArray("pages") ?: JSONArray()
            var page: JSONObject? = null
            for (i in 0 until pages.length()) {
                if (pages.optJSONObject(i)?.optString("id") == pageId) { page = pages.optJSONObject(i); break }
            }
            check(page != null) { "找不到页面: $pageId" }
            val targetDir = File(projectDir(projectId), folder).apply { mkdirs() }
            val fileName = "${safeId(pageId)}_${suffix}.png"
            File(targetDir, fileName).writeBytes(bytes)
            page!!.put(field, fileName)
            writeProject(project)
            JSONObject().put(field, fileName)
        }
    }

    fun resetPage(projectId: String, pageId: String): JSONObject {
        return withLock(safeId(projectId)) {
            val project = readProject(projectId)
            val pages = project.optJSONArray("pages") ?: JSONArray()
            var page: JSONObject? = null
            for (i in 0 until pages.length()) {
                if (pages.optJSONObject(i)?.optString("id") == pageId) { page = pages.optJSONObject(i); break }
            }
            check(page != null) { "找不到页面: $pageId" }
            val dir = projectDir(projectId)
            val trashDir = File(dir, ".trash/${safeId(pageId)}_${System.currentTimeMillis()}").apply { mkdirs() }
            val archived = JSONArray()
            for ((field, folder) in listOf(
                "autoInpaintFile" to "auto", "paintFile" to "paint", "maskFile" to "mask"
            )) {
                val name = page!!.optString(field)
                if (name.isNotEmpty() && name != "null") {
                    try {
                        if (File(File(dir, folder), name).renameTo(File(trashDir, name))) archived.put(name)
                    } catch (_: Exception) {
                        // 图层文件缺失则跳过
                    }
                }
                page!!.put(field, JSONObject.NULL)
            }
            page!!.put("boxes", JSONArray())
            page!!.put("ocrRawText", "")
            writeProject(project)
            JSONObject().put("page", page).put("archived", archived)
        }
    }

    fun readProjectFile(projectId: String, folder: String, filename: String): ByteArray {
        require(folder in listOf("raw", "auto", "paint", "mask")) { "不允许访问该目录" }
        val safeName = filename.substringAfterLast('/').substringAfterLast('\\')
        val f = File(File(projectDir(projectId), folder), safeName)
        check(f.isFile) { "找不到工程文件: $folder/$safeName" }
        return f.readBytes()
    }

    private fun extFromMime(mime: String): String = when {
        mime.contains("png", ignoreCase = true) -> ".png"
        mime.contains("webp", ignoreCase = true) -> ".webp"
        mime.contains("gif", ignoreCase = true) -> ".gif"
        else -> ".jpg"
    }
}
