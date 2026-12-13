package com.whp233.opentranslator.node

import android.content.Context
import android.content.res.AssetManager
import android.os.Build
import fi.iki.elonen.NanoHTTPD
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayInputStream
import java.io.File
import java.security.MessageDigest
import kotlin.math.max
import kotlin.math.min

/**
 * 手机主机：与 PC Node 服务同端口 3210、同源托管前端与 API（手机当后端 · 电脑浏览器当前端）。
 *
 * 已接入：
 * - GET / 与静态资源（APK assets 的 web/，构建时由根 web/ 打包；assets/web 为兜底拷贝）
 * - GET /api/health：返回 host 字段与本地推理能力，告诉前端这是手机主机
 * - 工程全集：list/create/get/save(PUT)/rename(PATCH)/delete、pages 增删/排序、layer PUT、reset、files 读取
 *   （全部经 [PhoneProjectStore]，与 PC `src/storage/project-store.js` 同契约）
 * - 云端：/api/ocr、/api/ocr-collage、/api/ocr-bubbles、/api/translate、
 *   /api/extract-glossary、/api/models（经 [PhoneDeepSeekClient]，与 PC 端同口径）
 * - 本地推理直调：/api/worker/detect|inpaint|health 直连本机 [NodeEngine]（主机模式无调度选路，
 *   返回 servedBy=手机本机、queueMs=0、computeMs=实测、failover=[] 兼容前端展示）
 *
 * 尚未接入（P3/P4）：数据面鉴权 X-Host-Token、NPU 路线。签名一致性走 CI 固定 keystore（见计划）。
 * 鉴权在 P3 前临时开放（局域网自用验收），正式对外前必须先开 X-Host-Token。
 *
 * 注意：与 NodeHttpServer(8765) 的分工——8765 是「PC 主机模式」下的纯推理节点口；
 * 3210 是「手机主机模式」入口。两者可同时开，互不影响。
 */
class HostServer(
    port: Int = HOST_PORT,
    private val appContext: Context,
    private val filesDir: File,
    private val deviceId: String = "",
    private val engine: NodeEngine? = null,
) : NanoHTTPD("0.0.0.0", port) {

    private val assets: AssetManager get() = appContext.assets
    private val projectsRoot: File get() = File(filesDir, "projects").apply { mkdirs() }
    private val store = PhoneProjectStore(projectsRoot)

    private data class Route(val method: Method, val regex: Regex, val handler: (IHTTPSession, MatchResult) -> Response)

    // 路由表：顺序即优先级。与 PC 端 src/server.js 的契约一一对应（P2 先落工程/文件面，OCR/翻译在 P2 后半接云）。
    private val routes: List<Route> = listOf(
        Route(Method.GET, Regex("""^/api/health$""")) { _, _ -> health() },
        Route(Method.GET, Regex("""^/api/projects$""")) { _, _ -> json(200, JSONObject().put("projects", store.listProjects())) },
        Route(Method.POST, Regex("""^/api/projects$""")) { s, _ ->
            val body = readJson(s)
            json(201, JSONObject().put("project", store.createProject(body.optString("name"))))
        },
        Route(Method.GET, Regex("""^/api/projects/([^/]+)$""")) { _, m ->
            json(200, JSONObject().put("project", store.getProject(urlDec(m.groupValues[1]))))
        },
        Route(Method.PUT, Regex("""^/api/projects/([^/]+)$""")) { s, m ->
            val id = urlDec(m.groupValues[1])
            val body = readJson(s).put("id", id)
            json(200, JSONObject().put("project", store.saveProject(body)))
        },
        Route(Method.PATCH, Regex("""^/api/projects/([^/]+)$""")) { s, m ->
            val body = readJson(s)
            json(200, JSONObject().put("project", store.renameProject(urlDec(m.groupValues[1]), body.optString("name"))))
        },
        Route(Method.DELETE, Regex("""^/api/projects/([^/]+)$""")) { _, m ->
            json(200, store.deleteProject(urlDec(m.groupValues[1])))
        },
        Route(Method.PUT, Regex("""^/api/projects/([^/]+)/pages/order$""")) { s, m ->
            val body = readJson(s)
            val ids = ArrayList<String>()
            body.optJSONArray("pageIds")?.let { arr -> for (i in 0 until arr.length()) ids.add(arr.optString(i)) }
            json(200, JSONObject().put("project", store.reorderPages(urlDec(m.groupValues[1]), ids)))
        },
        Route(Method.POST, Regex("""^/api/projects/([^/]+)/pages$""")) { s, m ->
            val body = readJson(s)
            val page = store.addPageFromDataUrl(
                urlDec(m.groupValues[1]),
                body.optString("filename").ifEmpty { null },
                body.optString("dataUrl"),
                body.optInt("width", 0),
                body.optInt("height", 0)
            )
            json(201, JSONObject().put("page", page))
        },
        Route(Method.DELETE, Regex("""^/api/projects/([^/]+)/pages/([^/]+)$""")) { _, m ->
            json(200, store.deletePage(urlDec(m.groupValues[1]), urlDec(m.groupValues[2])))
        },
        Route(Method.PUT, Regex("""^/api/projects/([^/]+)/pages/([^/]+)/(paint|auto-inpaint|mask)$""")) { s, m ->
            val layer = if (m.groupValues[3] == "auto-inpaint") "auto" else m.groupValues[3]
            val body = readJson(s)
            json(200, store.saveLayerPng(urlDec(m.groupValues[1]), urlDec(m.groupValues[2]), layer, body.optString("dataUrl")))
        },
        Route(Method.POST, Regex("""^/api/projects/([^/]+)/pages/([^/]+)/reset$""")) { _, m ->
            json(200, store.resetPage(urlDec(m.groupValues[1]), urlDec(m.groupValues[2])))
        },
        Route(Method.GET, Regex("""^/api/projects/([^/]+)/files/(raw|auto|paint|mask)/([^/]+)$""")) { _, m ->
            val bytes = store.readProjectFile(urlDec(m.groupValues[1]), m.groupValues[2], urlDec(m.groupValues[3]))
            newFixedLengthResponse(Response.Status.OK, mimeFor(m.groupValues[3]), ByteArrayInputStream(bytes), bytes.size.toLong())
        },
        // ---- 云端（DeepSeek）----
        Route(Method.POST, Regex("""^/api/ocr$""")) { s, _ -> handleOcr(s) },
        Route(Method.POST, Regex("""^/api/ocr-collage$""")) { s, _ -> handleOcrCollage(s) },
        Route(Method.POST, Regex("""^/api/ocr-bubbles$""")) { s, _ -> handleOcrBubbles(s) },
        Route(Method.POST, Regex("""^/api/translate$""")) { s, _ -> handleTranslate(s) },
        Route(Method.POST, Regex("""^/api/extract-glossary$""")) { s, _ -> handleExtractGlossary(s) },
        Route(Method.GET, Regex("""^/api/models$""")) { s, _ -> handleModels(s) },
        // ---- 本地推理直调（主机模式）----
        Route(Method.GET, Regex("""^/api/worker/health$""")) { _, _ -> workerHealth() },
        Route(Method.POST, Regex("""^/api/worker/detect$""")) { s, _ -> handleWorkerDetect(s) },
        Route(Method.POST, Regex("""^/api/worker/inpaint$""")) { s, _ -> handleWorkerInpaint(s) },
        Route(Method.GET, Regex("""^/api/worker/(plan|stats)$""")) { s, m -> workerPlan(s, m.groupValues[1]) },
    )

    override fun serve(session: IHTTPSession): Response {
        val uri = session.uri.removeSuffix("/").ifEmpty { "/" }
        return try {
            for (r in routes) {
                if (r.method == session.method) {
                    val m = r.regex.matchEntire(uri)
                    if (m != null) return r.handler(session, m)
                }
            }
            if (session.method == Method.GET && !uri.startsWith("/api/")) {
                serveStatic(uri)
            } else {
                json(404, JSONObject().put("error", "Not Found"))
            }
        } catch (e: IllegalArgumentException) {
            json(400, JSONObject().put("error", e.message ?: "Bad Request"))
        } catch (e: IllegalStateException) {
            // 与 PC 端一致：找不到工程/页面为 404，其余 500
            val msg = e.message ?: ""
            val status = if (msg.contains("找不到")) 404 else 500
            json(status, JSONObject().put("error", msg.ifEmpty { e.javaClass.simpleName }))
        } catch (e: Exception) {
            json(500, JSONObject().put("error", e.message ?: e.javaClass.simpleName))
        }
    }

    private fun urlDec(s: String): String = try {
        java.net.URLDecoder.decode(s, "UTF-8")
    } catch (_: Exception) {
        s
    }

    private fun apiKeyOf(session: IHTTPSession): String =
        session.headers["x-deepseek-key"]?.trim().orEmpty()

    private fun baseUrlOf(body: JSONObject?, session: IHTTPSession): String {
        val fromBody = body?.optString("baseUrl")?.trim().orEmpty()
        if (fromBody.isNotEmpty()) return fromBody
        val fromQuery = queryParam(session, "baseUrl")
        if (fromQuery.isNotEmpty()) return fromQuery
        return "https://api.deepseek.com"
    }

    private fun queryParam(session: IHTTPSession, name: String): String {
        val uri = session.uri
        val q = uri.substringAfter("?", "")
        if (q.isEmpty()) return ""
        for (pair in q.split("&")) {
            val parts = pair.split("=", limit = 2)
            if (parts.isNotEmpty() && urlDec(parts[0]) == name) {
                return if (parts.size > 1) urlDec(parts[1]) else ""
            }
        }
        return ""
    }

    private fun findPage(project: JSONObject, pageId: String): JSONObject? {
        val pages = project.optJSONArray("pages") ?: return null
        for (i in 0 until pages.length()) {
            val p = pages.optJSONObject(i) ?: continue
            if (p.optString("id") == pageId) return p
        }
        return null
    }

    private fun parseBoxes(arr: JSONArray?): List<NodeEngine.BoxIn> {
        if (arr == null) return emptyList()
        val out = ArrayList<NodeEngine.BoxIn>()
        for (i in 0 until arr.length()) {
            val o = arr.optJSONObject(i) ?: continue
            out.add(NodeEngine.BoxIn(
                o.optDouble("x", 0.0).toFloat(),
                o.optDouble("y", 0.0).toFloat(),
                o.optDouble("w", 0.0).toFloat(),
                o.optDouble("h", 0.0).toFloat()
            ))
        }
        return out
    }

    private fun imageDataUrl(bytes: ByteArray, filename: String): String {
        val mime = mimeFor(filename)
        return "data:$mime;base64," + android.util.Base64.encodeToString(bytes, android.util.Base64.NO_WRAP)
    }

    private fun usageOrNull(u: JSONObject?): JSONObject? = u

    /** 把 served 的字段并入 out。不用 keys().forEach（Kotlin 对普通 Iterator 无扩展且易误用）。 */
    private fun mergeServed(out: JSONObject, served: JSONObject) {
        val it = served.keys()
        while (it.hasNext()) {
            val k = it.next()
            out.put(k, served.opt(k))
        }
    }

    // ------------------------------------------------------------ 云端 OCR / 翻译

    private fun handleOcr(session: IHTTPSession): Response {
        val body = readJson(session)
        val projectId = body.optString("projectId")
        val pageId = body.optString("pageId")
        val project = store.getProject(projectId)
        val page = findPage(project, pageId) ?: return json(404, JSONObject().put("error", "页面不存在"))
        val rawFile = page.optString("rawFile")
        val bytes = store.readProjectFile(projectId, "raw", rawFile)
        val purpose = body.optString("purpose").ifEmpty { "rich_layout_recognition" }
        val result = PhoneDeepSeekClient.runOcr(
            buffer = bytes,
            filename = page.optString("originalFilename").ifEmpty { rawFile },
            apiKey = apiKeyOf(session),
            baseUrl = baseUrlOf(body, session),
            purpose = purpose,
            imgWidth = page.optInt("width", 0),
            imgHeight = page.optInt("height", 0)
        )
        page.put("ocrRawText", result.rawText)
        page.put("boxes", result.boxes)
        val saved = store.saveProject(project)
        val savedPage = findPage(saved, pageId) ?: page
        val out = JSONObject()
            .put("id", result.id).put("purpose", result.purpose)
            .put("pageCount", result.pageCount).put("finishReason", result.finishReason)
            .put("rawText", result.rawText).put("boxes", result.boxes)
            .put("page", savedPage)
        result.usage?.let { out.put("usage", it) }
        return json(200, out)
    }

    private fun handleOcrCollage(session: IHTTPSession): Response {
        val body = readJson(session)
        val dataUrl = body.optString("collageDataUrl")
        val match = Regex("""^data:image/png;base64,(.+)$""", RegexOption.DOT_MATCHES_ALL).find(dataUrl)
            ?: return json(400, JSONObject().put("error", "拼图必须为 PNG Data URL"))
        val buffer = android.util.Base64.decode(match.groupValues[1], android.util.Base64.DEFAULT)
        val boxIds = ArrayList<String>()
        body.optJSONArray("boxIds")?.let { arr -> for (i in 0 until arr.length()) boxIds.add(arr.optString(i)) }
        val ocrRes = PhoneDeepSeekClient.runOcr(
            buffer = buffer, filename = "bubbles_collage.png",
            apiKey = apiKeyOf(session), baseUrl = baseUrlOf(body, session),
            purpose = "text_recognition"
        )
        val mapped = parseCollageItems(ocrRes.rawText, boxIds)
        val out = JSONObject().put("rawText", ocrRes.rawText).put("items", mapped)
        ocrRes.usage?.let { out.put("usage", it) }
        return json(200, out)
    }

    private fun handleOcrBubbles(session: IHTTPSession): Response {
        val body = readJson(session)
        val projectId = body.optString("projectId")
        val pageId = body.optString("pageId")
        val project = store.getProject(projectId)
        val page = findPage(project, pageId) ?: return json(404, JSONObject().put("error", "页面不存在"))
        val boxesArr = body.optJSONArray("boxes") ?: page.optJSONArray("boxes") ?: JSONArray()
        if (boxesArr.length() == 0) {
            return json(400, JSONObject().put("error", "本页没有气泡框，请先本地切框或手动画框"))
        }
        val targetSet = body.optJSONArray("boxIds")?.let { arr ->
            val s = HashSet<String>()
            for (i in 0 until arr.length()) s.add(arr.optString(i))
            if (s.isEmpty()) null else s
        }
        val targetIndices = ArrayList<Int>()
        for (i in 0 until boxesArr.length()) {
            val b = boxesArr.optJSONObject(i) ?: continue
            if (targetSet == null || b.optString("id") in targetSet) targetIndices.add(i)
        }
        if (targetIndices.isEmpty()) return json(400, JSONObject().put("error", "未找到要识别的目标气泡"))

        val eng = engine ?: return json(503, JSONObject().put("error", "本机推理引擎未就绪"))
        val rawBytes = store.readProjectFile(projectId, "raw", page.optString("rawFile"))
        val img = ImageOps.decodeDataUrl(imageDataUrl(rawBytes, page.optString("rawFile")))
        val targetBoxes = targetIndices.map { boxesArr.optJSONObject(it)!! }
        val cropBoxes = targetBoxes.map {
            NodeEngine.BoxIn(it.optDouble("x", 0.0).toFloat(), it.optDouble("y", 0.0).toFloat(),
                it.optDouble("w", 0.0).toFloat(), it.optDouble("h", 0.0).toFloat())
        }
        val t0 = System.currentTimeMillis()
        val crops = eng.crops(img, cropBoxes, 0.05f)
        val cropsMs = System.currentTimeMillis() - t0

        // 逐泡 OCR：与 PC 版同口径（窄高/宽扁双读择优，其余 text 优先空补 rich），并发上限 4。
        val apiKey = apiKeyOf(session)
        val baseUrl = baseUrlOf(body, session)
        val results = arrayOfNulls<JSONObject>(boxesArr.length())
        val usage = JSONObject().put("prompt_tokens", 0).put("completion_tokens", 0).put("total_tokens", 0)
        fun addUsage(u: JSONObject?) {
            if (u == null) return
            usage.put("prompt_tokens", usage.optInt("prompt_tokens") + u.optInt("prompt_tokens"))
            usage.put("completion_tokens", usage.optInt("completion_tokens") + u.optInt("completion_tokens"))
            usage.put("total_tokens", usage.optInt("total_tokens") + u.optInt("total_tokens"))
        }
        fun runOne(cropIdx: Int, globalIdx: Int) {
            val parts = ArrayList<JSONObject>()
            for (i in 0 until crops.length()) {
                val c = crops.optJSONObject(i) ?: continue
                if (c.optInt("index", -1) == cropIdx && c.optString("dataUrl").isNotEmpty()) parts.add(c)
            }
            parts.sortBy { it.optInt("sub", 0) }
            if (parts.isEmpty()) {
                results[globalIdx] = JSONObject().put("text", "").put("via", "skip")
                return
            }
            try {
                val texts = ArrayList<String>()
                var via = "text"
                for (crop in parts) {
                    val dataUrl = crop.optString("dataUrl")
                    val buf = android.util.Base64.decode(dataUrl.substringAfter(",", ""), android.util.Base64.DEFAULT)
                    val cw = max(1, crop.optInt("width", 0) - 48)
                    val ch = max(1, crop.optInt("height", 0) - 48)
                    val widePart = crop.optInt("width", 0) > 0 && crop.optInt("height", 0) > 0 && cw.toDouble() / ch > 1.15
                    val narrowPart = crop.optInt("width", 0) > 0 && crop.optInt("height", 0) > 0 && ch.toDouble() / cw >= 2.2
                    val filename = "bubble_${globalIdx + 1}.png"
                    var outText = ""
                    var outUsage: JSONObject? = null
                    if (widePart || narrowPart) {
                        var richText = ""; var richUsage: JSONObject? = null; var richErr = ""
                        var textText = ""; var textUsage: JSONObject? = null; var textErr = ""
                        // 窄高/宽扁泡：两路并发读（rich + text），按质量分择优（与 PC 版一致）
                        val threads = listOf("rich_layout_recognition", "text_recognition").map { purpose ->
                            Thread {
                                try {
                                    val r = PhoneDeepSeekClient.ocrSingle(buf, filename, apiKey, baseUrl, purpose)
                                    if (purpose == "rich_layout_recognition") { richText = r.text; richUsage = r.usage }
                                    else { textText = r.text; textUsage = r.usage }
                                } catch (e: Exception) {
                                    if (purpose == "rich_layout_recognition") richErr = e.message ?: "" else textErr = e.message ?: ""
                                }
                            }.apply { start() }
                        }
                        threads.forEach { it.join() }
                        addUsage(richUsage); addUsage(textUsage)
                        val richScore = PhoneDeepSeekClient.scoreOcrText(richText)
                        val textScore = PhoneDeepSeekClient.scoreOcrText(textText)
                        if (richScore >= textScore && richScore > 0) {
                            outText = richText; outUsage = richUsage; via = "rich"
                        } else if (textScore > 0) {
                            outText = textText; outUsage = textUsage; via = "text"
                        } else {
                            val errMsg = listOf(richErr, textErr).filter { it.isNotEmpty() }.joinToString("; ")
                            if (errMsg.isNotEmpty()) throw IllegalStateException("OCR 两路都失败：$errMsg")
                            outText = ""; via = "dual_empty"
                        }
                    } else {
                        val first = PhoneDeepSeekClient.ocrSingle(buf, filename, apiKey, baseUrl, "text_recognition")
                        outText = first.text; outUsage = first.usage
                        if (outText.isEmpty() || PhoneDeepSeekClient.looksFragmented(outText) || outText.trim().length <= 1) {
                            val rich = PhoneDeepSeekClient.ocrSingle(buf, filename, apiKey, baseUrl, "rich_layout_recognition")
                            if (rich.text.isNotEmpty() && !PhoneDeepSeekClient.looksFragmented(rich.text) &&
                                rich.text.trim().length >= outText.trim().length) {
                                outText = rich.text
                                outUsage = rich.usage
                                via = if (outText.isNotEmpty()) "rich_refrag" else "rich"
                            }
                        }
                    }
                    if (outUsage != null) addUsage(outUsage)
                    if (outText.isNotEmpty()) texts.add(outText)
                }
                results[globalIdx] = JSONObject().put("text", texts.joinToString("\n")).put("via", via)
            } catch (e: Exception) {
                results[globalIdx] = JSONObject().put("text", "").put("via", "error").put("error", e.message ?: e.javaClass.simpleName)
            }
        }
        // 并发池：上限 4（与 PC 默认 OT_OCR_CONCURRENCY=4 一致）
        val concurrency = min(4, targetIndices.size.coerceAtLeast(1))
        val work = java.util.concurrent.atomic.AtomicInteger(0)
        val workers = (0 until concurrency).map {
            Thread {
                while (true) {
                    val n = work.getAndIncrement()
                    if (n >= targetIndices.size) break
                    runOne(n, targetIndices[n])
                }
            }.apply { start() }
        }
        workers.forEach { it.join() }

        var filled = 0
        var updatedCount = 0
        val updatedBoxes = JSONArray()
        for (i in 0 until boxesArr.length()) {
            val src = boxesArr.optJSONObject(i) ?: JSONObject()
            val copy = JSONObject(src.toString())
            if (i in targetIndices) {
                val r = results[i]
                val text = r?.optString("text") ?: ""
                if (text.isNotEmpty()) {
                    if (copy.optString("originalText").trim().isEmpty()) filled++
                    copy.put("originalText", text)
                    updatedCount++
                }
            }
            updatedBoxes.put(copy)
        }
        val rawParts = ArrayList<String>()
        for (i in 0 until boxesArr.length()) {
            val b = updatedBoxes.optJSONObject(i)!!
            val r = results[i]
            val order = b.optInt("order", i + 1)
            if (b.optString("originalText").isNotEmpty()) {
                rawParts.add("=== BUBBLE $order ===\n${b.optString("originalText")}")
            } else {
                val why = r?.optString("error")?.takeIf { it.isNotEmpty() } ?: r?.optString("via")?.takeIf { it.isNotEmpty() } ?: "empty"
                rawParts.add("=== BUBBLE $order ===\n(未识别: $why)")
            }
        }
        val saved = store.updateProject(projectId) { proj ->
            val p = findPage(proj, pageId)
            p?.put("boxes", updatedBoxes)
            p?.put("ocrRawText", rawParts.joinToString("\n\n"))
        }
        val savedPage = findPage(saved, pageId)
        val resultsArr = JSONArray()
        targetIndices.forEach { idx ->
            val b = updatedBoxes.optJSONObject(idx)
            val r = results[idx] ?: JSONObject().put("text", "").put("via", "skip")
            resultsArr.put(JSONObject()
                .put("id", b?.optString("id") ?: "")
                .put("order", b?.optInt("order", idx + 1) ?: (idx + 1))
                .put("text", r.optString("text")).put("via", r.optString("via"))
                .put("error", r.optString("error")))
        }
        val out = JSONObject()
            .put("filled", filled).put("updated", updatedCount).put("total", targetIndices.size)
            .put("results", resultsArr)
            .put("page", savedPage ?: JSONObject())
            .put("servedBy", JSONObject().put("label", "手机本机").put("kind", "phone-host").put("url", "local"))
            .put("cropsRoute", "phone-host")
            .put("failover", JSONArray())
            .put("computeMs", cropsMs)
        if (usage.optInt("total_tokens") > 0) out.put("usage", usage)
        return json(200, out)
    }

    private fun handleTranslate(session: IHTTPSession): Response {
        val body = readJson(session)
        val targetIds = body.optJSONArray("targetIds")?.let { arr ->
            val list = ArrayList<String>()
            for (i in 0 until arr.length()) list.add(arr.optString(i))
            list.takeIf { it.isNotEmpty() }
        }
        val model = body.optString("model").ifEmpty { "deepseek-chat" }
        val result = PhoneDeepSeekClient.translateBoxes(
            boxes = body.optJSONArray("boxes") ?: JSONArray(),
            targetIds = targetIds,
            prevContext = body.optJSONArray("prevContext") ?: JSONArray(),
            glossary = body.optJSONArray("glossary") ?: JSONArray(),
            workContext = body.optString("workContext"),
            projectName = body.optString("projectName"),
            stylePrompt = body.optString("stylePrompt"),
            apiKey = apiKeyOf(session),
            baseUrl = baseUrlOf(body, session),
            model = model
        )
        return json(200, result)
    }

    private fun handleExtractGlossary(session: IHTTPSession): Response {
        val body = readJson(session)
        val samples = ArrayList<String>()
        body.optJSONArray("sampleTexts")?.let { arr -> for (i in 0 until arr.length()) samples.add(arr.optString(i)) }
        val model = body.optString("model").ifEmpty { "deepseek-chat" }
        val result = PhoneDeepSeekClient.extractGlossary(
            workContext = body.optString("workContext"),
            projectName = body.optString("projectName"),
            sampleTexts = samples,
            apiKey = apiKeyOf(session),
            baseUrl = baseUrlOf(body, session),
            model = model
        )
        return json(200, result)
    }

    private fun handleModels(session: IHTTPSession): Response {
        val result = PhoneDeepSeekClient.listModels(apiKeyOf(session), baseUrlOf(null, session))
        return json(200, result)
    }

    /** 与 PC 端 parseCollageOcrText 等价（子集：编号标记 + 空行分段；HTML 表格兜底在前端已有解析时保留）。 */
    private fun parseCollageItems(rawText: String, boxIds: List<String>): JSONArray {
        val raw = rawText
            .replace(Regex("""<[｜|]ref[｜|]>[\s\S]*?<[｜|]/ref[｜|]>\s*<[｜|]box[｜|]>[\s\S]*?<[｜|]/box[｜|]>"""), "\n")
            .replace("\r\n", "\n")
        if (raw.isBlank() || boxIds.isEmpty()) return JSONArray()
        val markerRegex = Regex("""(?m)(?:^|\n)\s*(?:={2,}\s*BUBBLE\s*#?(\d{1,3})\s*={2,}|BUBBLE\s*#?(\d{1,3})\b|[\[【]\s*#?(\d{1,3})\s*[\]】]|#\s*(\d{1,3})\b)\s*[:：]?\s*""")
        data class Hit(val num: Int, val start: Int, val contentStart: Int)
        val hits = markerRegex.findAll(raw).mapNotNull { m ->
            val num = listOf(1, 2, 3, 4).firstNotNullOfOrNull { m.groupValues.getOrNull(it)?.toIntOrNull() } ?: return@mapNotNull null
            if (num < 1 || num > boxIds.size) null else Hit(num, m.range.first, m.range.last + 1)
        }.toList()
        val byOrder = HashMap<Int, String>()
        if (hits.isNotEmpty()) {
            for ((i, cur) in hits.withIndex()) {
                val end = if (i + 1 < hits.size) hits[i + 1].start else raw.length
                val bodyText = raw.substring(cur.contentStart.coerceAtMost(raw.length), end).trim()
                val prev = byOrder[cur.num]
                if (prev == null || bodyText.length > prev.length) byOrder[cur.num] = bodyText
            }
        } else {
            val paras = raw.split(Regex("""\n{2,}""")).map { it.trim() }.filter { it.isNotEmpty() }
            paras.forEachIndexed { idx, p -> if (idx < boxIds.size) byOrder[idx + 1] = p }
        }
        val arr = JSONArray()
        boxIds.forEachIndexed { idx, id ->
            arr.put(JSONObject().put("id", id).put("order", idx + 1).put("text", byOrder[idx + 1] ?: ""))
        }
        return arr
    }

    // ------------------------------------------------------------ 本地推理直调

    private fun workerHealth(): Response {
        val eng = engine
        val caps = JSONArray()
        eng?.caps()?.forEach { caps.put(it) }
        val body = JSONObject()
            .put("ok", true)
            .put("platform", "android")
            .put("machine", "arm64-v8a")
            .put("androidSdk", Build.VERSION.SDK_INT)
            .put("device", "${Build.MANUFACTURER} ${Build.MODEL}")
            .put("lowMemMode", true)
            .put("executionProvider", eng?.providerLabel ?: "unknown")
            .put("authRequired", false)
            .put("authOk", true)
            .put("node", "android-native")
            .put("host", "phone-host")
            .put("deviceId", deviceId)
            .put("caps", caps)
            .put("version", BuildConfig.VERSION_NAME)
            .put("models", eng?.modelStatus() ?: JSONObject()
                .put("ctd", File(File(filesDir, "models"), "comictextdetector.pt.onnx").isFile)
                .put("lama", File(File(filesDir, "models"), "lama_large_512px.onnx").isFile))
        return json(200, body)
    }

    private fun servedByPhone(): JSONObject = JSONObject()
        .put("key", "phone-host").put("label", "手机本机").put("kind", "phone-host").put("url", "http://127.0.0.1:$NODE_PORT")

    private fun handleWorkerDetect(session: IHTTPSession): Response {
        val body = readJson(session)
        val projectId = body.optString("projectId")
        val pageId = body.optString("pageId")
        val project = store.getProject(projectId)
        val page = findPage(project, pageId) ?: return json(404, JSONObject().put("error", "页面不存在"))
        val eng = engine ?: return json(503, JSONObject().put("error", "本机推理引擎未就绪"))
        val rawBytes = store.readProjectFile(projectId, "raw", page.optString("rawFile"))
        val img = ImageOps.decodeDataUrl(imageDataUrl(rawBytes, page.optString("rawFile")))
        val conf = body.optDouble("confThreshold", 0.38).toFloat()
        val dilate = body.optInt("maskDilate", 3)
        val denoise = body.optBoolean("denoiseScreentone", false)
        val t0 = System.currentTimeMillis()
        val detected = eng.detect(img, conf, dilate, denoise)
        val computeMs = System.currentTimeMillis() - t0

        var maskFile: String? = page.optString("maskFile").takeIf { it.isNotEmpty() }
        val maskDataUrl = detected.optString("maskDataUrl")
        if (maskDataUrl.isNotEmpty()) {
            val savedMask = store.saveLayerPng(projectId, pageId, "mask", maskDataUrl)
            maskFile = savedMask.optString("maskFile")
        }
        val detectedBoxes = detected.optJSONArray("boxes") ?: JSONArray()
        val saved = store.updateProject(projectId) { proj ->
            val p = findPage(proj, pageId)
            if (p != null) {
                // 0 框不覆盖已有气泡（与前端/PC 端一致，避免误清译文）
                if (detectedBoxes.length() > 0 || (p.optJSONArray("boxes")?.length() ?: 0) == 0) {
                    p.put("boxes", detectedBoxes)
                }
                if (!maskFile.isNullOrEmpty()) p.put("maskFile", maskFile)
            }
        }
        val updatedPage = findPage(saved, pageId) ?: page
        val out = JSONObject(detected.toString())
            .put("page", updatedPage)
            .put("servedBy", servedByPhone())
            .put("failover", JSONArray())
            .put("queueMs", 0)
            .put("computeMs", computeMs)
        return json(200, out)
    }

    private fun handleWorkerInpaint(session: IHTTPSession): Response {
        val body = readJson(session)
        val projectId = body.optString("projectId")
        val pageId = body.optString("pageId")
        val project = store.getProject(projectId)
        val page = findPage(project, pageId) ?: return json(404, JSONObject().put("error", "页面不存在"))
        val eng = engine ?: return json(503, JSONObject().put("error", "本机推理引擎未就绪"))
        val rawBytes = store.readProjectFile(projectId, "raw", page.optString("rawFile"))
        val img = ImageOps.decodeDataUrl(imageDataUrl(rawBytes, page.optString("rawFile")))

        var maskBytes: ByteArray? = null
        val maskFile = page.optString("maskFile")
        if (maskFile.isNotEmpty()) {
            try { maskBytes = store.readProjectFile(projectId, "mask", maskFile) } catch (_: Exception) { /* 无掩码时走框内暗像素兜底 */ }
        }
        val mask = if (maskBytes != null) {
            ImageOps.decodeMaskDataUrl(imageDataUrl(maskBytes, maskFile), img.w, img.h)
        } else {
            ByteArray(img.w * img.h)
        }
        val allBoxes = body.optJSONArray("boxes") ?: page.optJSONArray("boxes") ?: JSONArray()
        val targetIds = body.optJSONArray("targetIds")?.let { arr ->
            val s = HashSet<String>()
            for (i in 0 until arr.length()) s.add(arr.optString(i))
            if (s.isEmpty()) null else s
        }
        val boxesToInpaint = ArrayList<NodeEngine.BoxIn>()
        for (i in 0 until allBoxes.length()) {
            val b = allBoxes.optJSONObject(i) ?: continue
            if (targetIds == null || b.optString("id") in targetIds) {
                boxesToInpaint.add(NodeEngine.BoxIn(
                    b.optDouble("x", 0.0).toFloat(), b.optDouble("y", 0.0).toFloat(),
                    b.optDouble("w", 0.0).toFloat(), b.optDouble("h", 0.0).toFloat()))
            }
        }
        val padPx = body.optInt("padPx", 96)
        val dilatePx = body.optInt("dilatePx", 2)
        val t0 = System.currentTimeMillis()
        val result = eng.inpaint(img, mask, boxesToInpaint, padPx, dilatePx)
        val computeMs = System.currentTimeMillis() - t0
        val served = JSONObject()
            .put("servedBy", servedByPhone()).put("failover", JSONArray())
            .put("queueMs", 0).put("computeMs", computeMs)

        if (targetIds != null) {
            val out = JSONObject(result.toString())
            mergeServed(out, served)
            out.put("partial", true)
            return json(200, out)
        }
        val savedAuto = store.saveLayerPng(projectId, pageId, "auto", result.optString("inpaintDataUrl"))
        val out = JSONObject(result.toString())
        mergeServed(out, served)
        out.put("autoInpaintFile", savedAuto.optString("autoInpaintFile"))
        return json(200, out)
    }

    private fun workerPlan(session: IHTTPSession, which: String): Response {
        val task = queryParam(session, "task").ifEmpty { "detect" }
        val eng = engine
        val planItem = JSONObject()
            .put("key", "phone-host").put("label", "手机本机").put("kind", "phone-host")
            .put("url", "http://127.0.0.1:$NODE_PORT")
            .put("scoreMs", 0).put("queue", 0).put("down", false).put("downForMs", 0)
            .put("stats", JSONObject.NULL)
        val caps = JSONArray()
        eng?.caps()?.forEach { caps.put(it) }
        val stats = JSONObject()
            .put("localWorkerUrl", "http://127.0.0.1:$NODE_PORT")
            .put("nodes", JSONObject().put("phone-host", JSONObject().put(task, JSONObject()
                .put("runs", 0).put("ok", 0).put("fail", 0)
                .put("p50", JSONObject.NULL).put("p95", JSONObject.NULL)
                .put("ewma", JSONObject.NULL).put("lastMs", JSONObject.NULL))))
        val out = JSONObject()
            .put("task", task)
            .put("plan", JSONArray().put(planItem))
            .put("stats", stats)
            .put("caps", caps)
            .put("which", which)
        return json(200, out)
    }

    private fun readJson(session: IHTTPSession): JSONObject {
        val len = session.headers["content-length"]?.trim()?.toLongOrNull() ?: 0L
        if (len <= 0L) return JSONObject()
        if (len > 64L * 1024 * 1024) throw IllegalArgumentException("请求体过大，超过 64MB 上限")
        val data = ByteArray(len.toInt())
        var off = 0
        val ins = session.inputStream
        while (off < data.size) {
            val n = ins.read(data, off, data.size - off)
            if (n < 0) break
            off += n
        }
        val text = String(data, 0, off, Charsets.UTF_8)
        return if (text.isBlank()) JSONObject() else JSONObject(text)
    }

    private fun health(): Response {
        val caps = JSONArray()
        engine?.caps()?.forEach { caps.put(it) }
        val body = JSONObject()
            .put("ok", true)
            .put("host", "phone-host")
            .put("platform", "android")
            .put("machine", "arm64-v8a")
            .put("androidSdk", Build.VERSION.SDK_INT)
            .put("device", "${Build.MANUFACTURER} ${Build.MODEL}")
            .put("soc", "Snapdragon 7s Gen 3 (SM7635)")
            .put("executionProvider", engine?.providerLabel ?: "unknown")
            .put("deviceId", deviceId)
            .put("caps", caps)
            .put("version", BuildConfig.VERSION_NAME)
            .put("models", engine?.modelStatus() ?: JSONObject()
                .put("ctd", File(File(filesDir, "models"), "comictextdetector.pt.onnx").isFile)
                .put("lama", File(File(filesDir, "models"), "lama_large_512px.onnx").isFile))
            .put("defaultWorkerUrl", "http://127.0.0.1:$NODE_PORT")
            .put("stage", "P2-projects-mvp")
        return json(200, body)
    }

    /** 与 ProjectStore.listProjects() 同契约：[{id,name,pageCount,updatedAt}] 按 updatedAt 降序。 */
    private fun listProjects(): Response {
        val list = ArrayList<JSONObject>()
        projectsRoot.listFiles()?.forEach { dir ->
            if (!dir.isDirectory) return@forEach
            val meta = File(dir, "project.json")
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
        return json(200, JSONObject().put("projects", arr))
    }

    private fun serveStatic(uri: String): Response {
        val rel = when (uri) {
            "/", "" -> "index.html"
            else -> uri.removePrefix("/").removePrefix("web/")
        }
        // 防目录穿越：只允许 assets/web 下的相对路径
        if (rel.contains("..") || rel.startsWith("/") || rel.contains("\\")) {
            return json(403, JSONObject().put("error", "Forbidden"))
        }
        // 双路径兼容：Gradle 把根 web/ 打到 assets 根（srcDirs 指向 ../../web），
        // 手工拷贝兜底在 assets/web/ 下。两种布局都可能命中，任一成功即可。
        val candidates = listOf(rel, "web/$rel").distinct()
        var bytes: ByteArray? = null
        var lastPath = candidates.last()
        for (assetPath in candidates) {
            lastPath = assetPath
            try {
                bytes = assets.open(assetPath).use { it.readBytes() }
                break
            } catch (_: Exception) {
                // 试下一个候选
            }
        }
        if (bytes == null) {
            return json(404, JSONObject().put("error", "Not Found: $lastPath"))
        }
        val mime = mimeFor(rel)
        return newFixedLengthResponse(Response.Status.OK, mime, ByteArrayInputStream(bytes), bytes.size.toLong())
    }

    private fun mimeFor(name: String): String = when {
        name.endsWith(".html") -> "text/html; charset=utf-8"
        name.endsWith(".css") -> "text/css; charset=utf-8"
        name.endsWith(".js") -> "text/javascript; charset=utf-8"
        name.endsWith(".json") -> "application/json; charset=utf-8"
        name.endsWith(".svg") -> "image/svg+xml"
        name.endsWith(".png") -> "image/png"
        name.endsWith(".webp") -> "image/webp"
        name.endsWith(".woff2") -> "font/woff2"
        name.endsWith(".woff") -> "font/woff"
        else -> "application/octet-stream"
    }

    private fun json(status: Int, body: JSONObject): Response =
        newFixedLengthResponse(
            Response.Status.lookup(status) ?: Response.Status.OK,
            "application/json; charset=utf-8",
            body.toString()
        )

    companion object {
        const val HOST_PORT = 3210
        const val NODE_PORT = 8765

        /** 常量时间比较工具（P3 鉴权复用）。 */
        fun constantTimeEquals(a: String, b: String): Boolean =
            MessageDigest.isEqual(a.toByteArray(Charsets.UTF_8), b.toByteArray(Charsets.UTF_8))
    }
}
