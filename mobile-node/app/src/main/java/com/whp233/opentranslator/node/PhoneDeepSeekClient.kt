package com.whp233.opentranslator.node

import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.util.UUID
import kotlin.math.max
import kotlin.math.min

/**
 * 手机主机版云端客户端：与 PC 端 `src/ocr/deepseek-ocr.js` + `src/translate/deepseek-chat.js` 等价。
 *
 * - OCR：POST {baseUrl}/v1/tools/ocr（multipart: purpose + file），429/5xx 重试 3 次；
 *   单图文本清洗（结构标签、表格幻觉、竖排逐字折叠、复读退化、数字垃圾行）与 PC 版同口径。
 * - 翻译/术语表/模型列表：POST/GET {baseUrl}/chat/completions 与 /models（OpenAI 兼容）。
 * - Key 只从请求头 X-DeepSeek-Key 或 Keystore 注入（由 HostServer 传入），本文件不落盘、不打印。
 *
 * 同步阻塞调用，调用方（NanoHTTPD 线程）直接执行即可；超时按 PC 版默认值。
 */
object PhoneDeepSeekClient {

    private const val DEFAULT_BASE = "https://api.deepseek.com"
    private const val DEFAULT_MODEL = "deepseek-chat"

    data class OcrSingleResult(val text: String, val usage: JSONObject?)

    data class OcrPageResult(
        val id: String, val purpose: String, val pageCount: Int,
        val finishReason: String, val usage: JSONObject?,
        val rawText: String, val boxes: JSONArray
    )

    private fun cleanBase(baseUrl: String?): String =
        (baseUrl?.trim()?.trimEnd('/')?.takeIf { it.isNotEmpty() }) ?: DEFAULT_BASE

    private fun guessMime(filename: String): String {
        val lower = filename.lowercase()
        return when {
            lower.endsWith(".png") -> "image/png"
            lower.endsWith(".jpg") || lower.endsWith(".jpeg") -> "image/jpeg"
            lower.endsWith(".webp") -> "image/webp"
            lower.endsWith(".gif") -> "image/gif"
            lower.endsWith(".bmp") -> "image/bmp"
            lower.endsWith(".tiff") || lower.endsWith(".tif") -> "image/tiff"
            lower.endsWith(".pdf") -> "application/pdf"
            // 与 PC 版 guessMimeType 一致：未知扩展名回退 octet-stream，避免把 HEIC/无扩展名字节误标 JPEG
            else -> "application/octet-stream"
        }
    }

    /** Android org.json 的 optString 对 JSON null 返回字面量 "null"；统一转空串（与 PC 版 || '' 一致）。 */
    private fun optText(obj: JSONObject, name: String): String {
        if (obj.isNull(name)) return ""
        val v = obj.optString(name)
        return if (v == "null") "" else v
    }

    // ------------------------------------------------------------------ OCR

    fun runOcr(
        buffer: ByteArray, filename: String, apiKey: String, baseUrl: String?,
        purpose: String = "rich_layout_recognition", imgWidth: Int = 0, imgHeight: Int = 0,
        timeoutMs: Int = 185_000
    ): OcrPageResult {
        require(apiKey.isNotBlank()) { "缺少 DEEPSEEK_API_KEY，请在 App 设置或网页设置中填入 API Key。" }
        require(purpose == "text_recognition" || purpose == "rich_layout_recognition") {
            "不支持的 purpose 参数: $purpose"
        }
        val base = cleanBase(baseUrl)
        val fileName = filename.substringAfterLast('/').substringAfterLast('\\').ifEmpty { "page.png" }
        val payload = postOcrMultipart(base, purpose, buffer, fileName, apiKey, timeoutMs)
        val pages = payload.optJSONArray("pages")
        val firstText = if (pages != null && pages.length() > 0) pages.optJSONObject(0)?.optString("text") ?: "" else ""
        val boxes = parseRichBoxes(firstText, imgWidth, imgHeight)
        return OcrPageResult(
            id = payload.optString("id"),
            purpose = payload.optString("purpose", purpose),
            pageCount = payload.optInt("page_count", 0),
            finishReason = pages?.optJSONObject(0)?.optString("finish_reason") ?: "stop",
            usage = payload.optJSONObject("usage"),
            rawText = firstText,
            boxes = boxes
        )
    }

    fun ocrSingle(
        buffer: ByteArray, filename: String, apiKey: String, baseUrl: String?,
        purpose: String = "text_recognition", timeoutMs: Int = 120_000
    ): OcrSingleResult {
        require(apiKey.isNotBlank()) { "缺少 DEEPSEEK_API_KEY" }
        val base = cleanBase(baseUrl)
        val fileName = filename.substringAfterLast('/').substringAfterLast('\\').ifEmpty { "crop.png" }
        val payload = postOcrMultipart(base, purpose, buffer, fileName, apiKey, timeoutMs)
        val pages = payload.optJSONArray("pages")
        val pageText = if (pages != null && pages.length() > 0) pages.optJSONObject(0)?.optString("text") ?: "" else ""
        return OcrSingleResult(text = cleanSingleOcrText(pageText, purpose), usage = payload.optJSONObject("usage"))
    }

    private fun postOcrMultipart(
        base: String, purpose: String, buffer: ByteArray, filename: String, apiKey: String, timeoutMs: Int
    ): JSONObject {
        val endpoint = "$base/v1/tools/ocr"
        val boundary = "----OTBoundary" + UUID.randomUUID().toString().replace("-", "")
        val mime = guessMime(filename)
        val safeName = sanitizeFileName(filename)
        val bodyBytes = buildMultipart(boundary, purpose, safeName, mime, buffer)
        var lastErr: Exception? = null
        // 总超时预算：含重试与退避，避免最坏 3×(connect+read) 长期占 NanoHTTPD 线程（与 PC AbortController 同口径）
        val deadlineMs = System.currentTimeMillis() + timeoutMs.coerceAtLeast(15_000)
        for (attempt in 0..2) {
            val remainMs = deadlineMs - System.currentTimeMillis()
            if (remainMs <= 1_000) break
            try {
                val conn = (URL(endpoint).openConnection() as HttpURLConnection).apply {
                    requestMethod = "POST"
                    connectTimeout = remainMs.toInt().coerceAtLeast(1_000)
                    readTimeout = remainMs.toInt().coerceAtLeast(1_000)
                    doOutput = true
                    setRequestProperty("Authorization", "Bearer $apiKey")
                    setRequestProperty("Content-Type", "multipart/form-data; boundary=$boundary")
                    // 定长发送走标准 API，而非手设 Content-Length 头（后者可能被连接栈覆盖/改 chunked）
                    setFixedLengthStreamingMode(bodyBytes.size)
                }
                try {
                    conn.outputStream.use { it.write(bodyBytes) }
                    val code = conn.responseCode
                    val raw = (if (code in 200..299) conn.inputStream else conn.errorStream)
                        ?.bufferedReader(Charsets.UTF_8)?.readText()?.trim() ?: ""
                    if (code == 429 || code in 500..504) {
                        if (attempt < 2) {
                            Thread.sleep((attempt + 1) * 900L + (0..400).random())
                            continue
                        }
                    }
                    val payload = try {
                        JSONObject(raw)
                    } catch (_: Exception) {
                        throw IllegalStateException("OCR API 返回非 JSON (HTTP $code): ${raw.take(200)}")
                    }
                    if (code !in 200..299 || payload.has("error")) {
                        val msg = payload.optJSONObject("error")?.optString("message")
                            ?: payload.optString("message").ifEmpty { "HTTP $code" }
                        throw IllegalStateException("DeepSeek OCR 请求失败: $msg")
                    }
                    return payload
                } finally {
                    conn.disconnect()
                }
            } catch (e: Exception) {
                lastErr = e
                if (e is IllegalStateException) throw e
                if (attempt < 2) {
                    Thread.sleep((attempt + 1) * 900L)
                    continue
                }
                throw e
            }
        }
        throw lastErr ?: IllegalStateException("OCR 请求失败")
    }

    /** 文件名进 Content-Disposition 前净化：去引号/CR/LF/反斜杠与控制字符，防头注入与引号破坏。 */
    private fun sanitizeFileName(name: String): String {
        val cleaned = name
            .replace(Regex("""["\\\r\n]"""), "_")
            .replace(Regex("""[\u0000-\u001F\u007F]"""), "_")
            .trim()
        return cleaned.ifEmpty { "file.png" }
    }

    private fun buildMultipart(boundary: String, purpose: String, filename: String, mime: String, fileBytes: ByteArray): ByteArray {
        val out = ByteArrayOutputStream()
        fun w(s: String) = out.write(s.toByteArray(Charsets.UTF_8))
        w("--$boundary\r\n")
        w("Content-Disposition: form-data; name=\"purpose\"\r\n\r\n")
        w("$purpose\r\n")
        w("--$boundary\r\n")
        w("Content-Disposition: form-data; name=\"file\"; filename=\"${sanitizeFileName(filename)}\"\r\n")
        w("Content-Type: $mime\r\n\r\n")
        out.write(fileBytes)
        w("\r\n--$boundary--\r\n")
        return out.toByteArray()
    }

    /** 与 PC 版 parseDeepSeekOcrText 等价：解析 <｜ref｜>/<｜box｜> 标记，输出漫读序气泡框。 */
    fun parseRichBoxes(rawText: String, imgWidth: Int, imgHeight: Int): JSONArray {
        val tagRegex = Regex("""<[｜|]ref[｜|]>([\s\S]*?)<[｜|]/ref[｜|]>\s*<[｜|]box[｜|]>\s*(\[[\s\S]*?\])\s*<[｜|]/box[｜|]>""")
        data class Hit(val ref: String, val boxRaw: String, val start: Int, val end: Int)
        val hits = tagRegex.findAll(rawText).map {
            Hit(it.groupValues[1].trim(), it.groupValues[2], it.range.first, it.range.last + 1)
        }.toList()
        val out = ArrayList<JSONObject>()
        var seq = 0
        fun clamp01(v: Double) = max(0.0, min(1.0, v))
        for ((i, cur) in hits.withIndex()) {
            val nextStart = if (i + 1 < hits.size) hits[i + 1].start else rawText.length
            val trailing = rawText.substring(cur.end.coerceAtMost(rawText.length), nextStart).trim()
            val isStructural = cur.ref.matches(Regex("(?i)^(text|title|sub_title|image|table|equation|caption|footnote|header|footer)$"))
            val content = trailing.ifEmpty { if (isStructural) "" else cur.ref }
            val label = if (isStructural) cur.ref.lowercase() else "text"
            if (label == "image" && content.isEmpty()) continue
            for (coord in parseBoxCoords(cur.boxRaw)) {
                // 坐标必须全是有限数（模型可能吐 null/非数字，Android optDouble 会回 NaN；
                // NaN 既不 < 阈值也过不了 clamp，必须在此剔除，与 PC 版 Number.isFinite 同口径）
                if (coord.any { it.isNaN() || it.isInfinite() }) continue
                val x1 = clamp01(min(coord[0], coord[2]) / 1000.0)
                val y1 = clamp01(min(coord[1], coord[3]) / 1000.0)
                val x2 = clamp01(max(coord[0], coord[2]) / 1000.0)
                val y2 = clamp01(max(coord[1], coord[3]) / 1000.0)
                val w = x2 - x1; val h = y2 - y1
                if (w <= 0.002 || h <= 0.002) continue
                val realW = if (imgWidth > 0) w * imgWidth else w
                val realH = if (imgHeight > 0) h * imgHeight else h
                val vertical = realH >= realW * 0.85
                seq++
                out.add(
                    JSONObject()
                        .put("id", "b_$seq").put("label", label)
                        .put("x", round4(x1)).put("y", round4(y1))
                        .put("w", round4(w)).put("h", round4(h))
                        .put("originalText", content).put("translatedText", "").put("note", "")
                        .put("status", "pending")
                        .put("writingMode", if (vertical) "vertical" else "horizontal")
                        .put("fontSize", 22).put("strokeWidth", 3)
                )
            }
        }
        // 日漫阅读顺序：上→下分带、带内右→左（与 sortMangaReadingOrder 一致）
        val sorted = out.sortedWith(Comparator { a: JSONObject, b: JSONObject ->
            val bandA = ((a.optDouble("y") + a.optDouble("h") * 0.35) / 0.22).toInt()
            val bandB = ((b.optDouble("y") + b.optDouble("h") * 0.35) / 0.22).toInt()
            if (bandA != bandB) bandA.compareTo(bandB) else {
                val rightA = a.optDouble("x") + a.optDouble("w")
                val rightB = b.optDouble("x") + b.optDouble("w")
                if (kotlin.math.abs(rightA - rightB) > 0.04) -(rightA.compareTo(rightB)) else a.optDouble("y").compareTo(b.optDouble("y"))
            }
        })
        val arr = JSONArray()
        sorted.forEachIndexed { idx, box -> arr.put(box.put("order", idx + 1)) }
        return arr
    }

    private fun parseBoxCoords(raw: String): List<DoubleArray> {
        val trimmed = raw.trim()
        val wrapped = if (trimmed.startsWith("[[")) trimmed else "[[$trimmed]]"
        try {
            val root = JSONArray(wrapped)
            val list = ArrayList<DoubleArray>()
            for (i in 0 until root.length()) {
                val item = root.optJSONArray(i) ?: continue
                if (item.length() < 4) continue
                // 前 4 项必须都是有限数（JSON null/非数字在此剔除，不向下污染下游）
                val v = doubleArrayOf(item.optDouble(0), item.optDouble(1), item.optDouble(2), item.optDouble(3))
                if (v.any { it.isNaN() || it.isInfinite() }) continue
                list.add(v)
            }
            if (list.isNotEmpty()) return list
        } catch (_: Exception) {
            // 回退正则
        }
        val nums = Regex("""-?\d+(?:\.\d+)?""").findAll(trimmed).map { it.value.toDouble() }.toList()
        val list = ArrayList<DoubleArray>()
        var i = 0
        while (i + 3 < nums.size) {
            list.add(doubleArrayOf(nums[i], nums[i + 1], nums[i + 2], nums[i + 3]))
            i += 4
        }
        return list
    }

    /** 与 PC 版 ocrSingleImage 的清洗同口径。 */
    fun cleanSingleOcrText(pageText: String, purpose: String): String {
        var clean = ""
        if (purpose == "rich_layout_recognition") {
            val blocks = parseRichBoxes(pageText, 0, 0)
            val texts = ArrayList<String>()
            for (i in 0 until blocks.length()) {
                val t = blocks.optJSONObject(i)?.optString("originalText")?.trim() ?: ""
                if (t.isNotEmpty()) texts.add(t)
            }
            if (texts.size >= 2) clean = texts.joinToString("\n")
        }
        if (clean.isEmpty()) {
            clean = pageText
                .replace(Regex("""<[｜|]ref[｜|]>"""), "")
                .replace(Regex("""<[｜|]/ref[｜|]>"""), "")
                .replace(Regex("""<[｜|]box[｜|]>\s*[\s\S]*?<[｜|]/box[｜|]>"""), "")
                .trim()
        }
        if (Regex("""<table[\s>]""", RegexOption.IGNORE_CASE).containsMatchIn(clean)) {
            clean = clean
                .replace(Regex("""<table[\s\S]*?</table>""", RegexOption.IGNORE_CASE), "")
                .replace(Regex("""<[^>]+>"""), " ")
                .replace(Regex("""\bNone\b""", RegexOption.IGNORE_CASE), " ")
                .replace(Regex("""[ \t]+"""), " ")
                .trim()
        }
        if (purpose == "rich_layout_recognition") {
            clean = clean
                .replace(Regex("""(?im)^(?:text|image|title|sub_title|table|equation|caption|footnote|header|footer)\b[ \t:：]*"""), "")
                .replace(Regex("""\bimage\b""", RegexOption.IGNORE_CASE), " ")
                .replace(Regex("""[ \t]+"""), " ")
                .trim()
            if (clean.matches(Regex("""(?i)^(text|image|title|sub_title|table|equation|caption|footnote|header|footer)$"""))) clean = ""
        }
        // 竖排逐字成行折叠
        run {
            val lines = clean.split("\n")
            val folded = ArrayList<String>()
            for (line in lines) {
                val t = line.trim()
                val prev = if (folded.isNotEmpty()) folded.last().trim() else ""
                if (t.length == 1 && prev.length == 1) {
                    folded[folded.lastIndex] = prev + t
                } else if (t.length == 1 && prev.isEmpty() && folded.isNotEmpty()) {
                    folded[folded.lastIndex] = t
                } else {
                    folded.add(line)
                }
            }
            clean = folded.joinToString("\n")
        }
        // 幻觉脚本行剔除（与 PC 版同阈值）
        clean = clean.split("\n").filter { ln ->
            val chars = ln.replace(Regex("""\s+"""), "").toList()
            if (chars.isEmpty()) return@filter true
            val normal = chars.count { c ->
                c in ' '..'~' || c.code in 0x2000..0x206F || c.code in 0x2190..0x21FF ||
                    c.code in 0x2500..0x26FF || c.code in 0x3000..0x30FF || c.code in 0x3400..0x9FFF ||
                    c.code in 0xFF00..0xFFEF
            }
            normal.toDouble() / chars.size >= 0.5
        }.joinToString("\n").trim()
        // 复读退化判空
        run {
            val lns = clean.split("\n").map { it.trim() }.filter { it.isNotEmpty() }
            if (lns.size >= 6 && lns.toSet().size.toDouble() / lns.size < 0.34) clean = ""
        }
        // 孤立数字垃圾行
        run {
            val lns = clean.split("\n")
            if (lns.any { it.trim().isNotEmpty() && !it.trim().matches(Regex("""^\d{1,3}$""")) }) {
                clean = lns.filter { !it.trim().matches(Regex("""^\d{1,3}$""")) }.joinToString("\n").trim()
            }
        }
        return clean
    }

    fun scoreOcrText(text: String): Double {
        val t = text.trim()
        val lines = t.split("\n").map { it.trim() }.filter { it.isNotEmpty() }
        if (lines.isEmpty()) return 0.0
        val shortLines = lines.count { it.length <= 2 }
        val frag = shortLines.toDouble() / lines.size
        val repeat = 1.0 - lines.toSet().size.toDouble() / lines.size
        val len = t.length.toDouble()
        return len * (1.0 - frag * 0.8) * (1.0 - repeat * 0.7)
    }

    fun looksFragmented(text: String): Boolean {
        val lns = text.split("\n").map { it.trim() }.filter { it.isNotEmpty() }
        if (lns.size < 4) return false
        return lns.count { it.length <= 2 }.toDouble() / lns.size >= 0.4
    }

    // ------------------------------------------------------------------ 翻译/术语/模型

    fun translateBoxes(
        boxes: JSONArray, targetIds: List<String>?,
        prevContext: JSONArray, glossary: JSONArray,
        workContext: String, projectName: String, stylePrompt: String,
        apiKey: String, baseUrl: String?, model: String?,
        timeoutMs: Int = 120_000
    ): JSONObject {
        require(apiKey.isNotBlank()) { "缺少 DEEPSEEK_API_KEY，请在 .env 或界面「设置」中填入 API Key。" }
        val all = ArrayList<JSONObject>()
        for (i in 0 until boxes.length()) {
            val b = boxes.optJSONObject(i) ?: continue
            if (b.optString("originalText").trim().isNotEmpty()) all.add(b)
        }
        val targetSet = targetIds?.takeIf { it.isNotEmpty() }?.toSet()
        val active = if (targetSet != null) all.filter { it.optString("id") in targetSet } else all
        if (active.isEmpty()) return JSONObject().put("translations", JSONArray()).put("usage", JSONObject.NULL)

        val glossaryBlock = if (glossary.length() > 0) {
            val sb = StringBuilder()
            for (i in 0 until glossary.length()) {
                val g = glossary.optJSONObject(i) ?: continue
                sb.append("- ").append(g.optString("source")).append(" => ").append(g.optString("target"))
                val note = g.optString("note")
                if (note.isNotEmpty()) sb.append("（").append(note).append("）")
                sb.append("\n")
            }
            sb.toString().trimEnd()
        } else "（暂无指定术语表）"
        val contextHint = listOf(workContext, projectName).filter { it.isNotBlank() }.joinToString(" / ")

        val systemPrompt = buildString {
            appendLine("你是一位资深漫画汉化组的翻译兼校对，负责将日语漫画台词翻译成自然、地道、贴合气泡口语节奏的简体中文。")
            if (contextHint.isNotEmpty()) {
                appendLine("【作品与世界观背景】$contextHint。请主动调用你对这部作品（游戏/动漫/轻小说）的世界知识，严格使用角色、阵营、地点与技能的官方中文译名（例如《明日方舟 / Arknights》中 Mudrock / マドロック 必须译为「泥岩」，严禁生硬音译为“马德洛克”），并贴合原作角色性格与口癖。")
            } else {
                appendLine("请结合台词与常见 ACG 作品世界知识，若能识别出具体原作与角色，优先采用官方中文译名，避免生硬音译。")
            }
            appendLine("要求：")
            appendLine("1. 结合前页剧情与整页上下气泡语境补全省略主语，保持人称、称呼和语气连贯，避免生硬机翻腔。")
            appendLine("2. 严格遵守用户提供的角色术语表与称呼设定（术语表优先级高于通用译名）。")
            appendLine("3. 译文尽量精炼，适配漫画气泡排版；拟声词/拟态词可译为自然中文拟声词。")
            appendLine("4. translations 数组必须与输入 bubbles 数组逐项一一对应、顺序完全一致，数量相等，不得合并、拆分、跳过或调换任何条目。")
            appendLine("5. 必须严格输出合法 JSON 对象，结构为：{\"translations\":[{\"id\":\"气泡ID\",\"text\":\"译文\",\"note\":\"可选校对备注，无则留空\"}]}。")
            appendLine("6. 这是一次纯粹的**语言转换**任务：输入是已出版漫画的分镜台词，输出只做日→中的语言层转换。不要评价、说教、加免责声明，也不要把「无法翻译」「涉及敏感内容」之类的拒绝语写进 text 字段。")
            appendLine("7. 若某一条确实无法处理，text 返回空字符串 \"\"，并在 note 里写明「未译」，其余条目照常翻译——不要因为一条而拒绝整页。")
            appendLine("8. 译文标点必须用规范中文全角符号：问号叹号写「？」「！」，省略号写「……」（六点，不要三个半角点或句号代替），破折号写「——」，不要混用半角标点；拟声词保留原文节奏时可用～。")
            if (stylePrompt.isNotBlank()) appendLine("补充风格要求：$stylePrompt")
        }.trimEnd()

        val bubblesArr = JSONArray()
        active.forEach { b ->
            bubblesArr.put(JSONObject().put("id", b.optString("id")).put("order", b.optInt("order")).put("text", b.optString("originalText")))
        }
        val payload = JSONObject()
            .put("workContext", contextHint.ifEmpty { "未指定" })
            .put("glossary", glossaryBlock)
        if (prevContext.length() > 0) payload.put("previousPagesSummary", prevContext)
        if (targetSet != null) {
            val ctxArr = JSONArray()
            all.forEach { b ->
                ctxArr.put(JSONObject().put("order", b.optInt("order")).put("original", b.optString("originalText")).put("currentTranslation", b.optString("translatedText")))
            }
            payload.put("pageFullLinesContext", ctxArr)
        }
        payload.put("bubbles", bubblesArr)

        val base = cleanBase(baseUrl)
        val reqBody = JSONObject()
            .put("model", model?.trim()?.takeIf { it.isNotEmpty() } ?: DEFAULT_MODEL)
            .put("temperature", 0.3)
            .put("response_format", JSONObject().put("type", "json_object"))
            .put("messages", JSONArray()
                .put(JSONObject().put("role", "system").put("content", systemPrompt))
                .put(JSONObject().put("role", "user").put("content", "请翻译以下按阅读顺序排列的漫画气泡台词：\n" + payload.toString(2)))
            )
        val data = postChat(base, reqBody, apiKey, timeoutMs)
        val content = data.optJSONArray("choices")?.optJSONObject(0)?.optJSONObject("message")?.optString("content") ?: "{}"
        val parsed = extractJsonObject(content)
        val translations = parsed.optJSONArray("translations") ?: JSONArray()

        // 双保险映射：id 优先，校验不过才退回按下标对齐（与 PC 版一致）
        val inputIds = active.map { it.optString("id") }.toSet()
        val returned = ArrayList<JSONObject>()
        for (i in 0 until translations.length()) translations.optJSONObject(i)?.let { returned.add(it) }
        val idEchoValid = returned.isNotEmpty() &&
            returned.size == translations.length() &&
            returned.map { it.optString("id") }.toSet().size == returned.size &&
            returned.all { it.optString("id") in inputIds }
        val mapped = JSONArray()
        if (idEchoValid) {
            val byId = returned.associateBy { it.optString("id") }
            active.forEach { box ->
                val item = byId[box.optString("id")]
                mapped.put(JSONObject()
                    .put("id", box.optString("id"))
                    .put("text", item?.let { optText(it, "text") } ?: "")
                    .put("note", item?.let { optText(it, "note") } ?: ""))
            }
        } else {
            active.forEachIndexed { idx, box ->
                val item = translations.optJSONObject(idx)
                mapped.put(JSONObject()
                    .put("id", box.optString("id"))
                    .put("text", item?.let { optText(it, "text") } ?: "")
                    .put("note", item?.let { optText(it, "note") } ?: ""))
            }
        }
        val refusalRe = Regex("""无法提供|不能提供|我不能|无法协助|恕难|涉及未成年|content policy|I can't|I cannot|unable to""", RegexOption.IGNORE_CASE)
        var refusalCount = 0
        val finalArr = JSONArray()
        for (i in 0 until mapped.length()) {
            val item = mapped.optJSONObject(i)!!
            val text = optText(item, "text")
            if (refusalRe.containsMatchIn(text)) {
                refusalCount++
                finalArr.put(item.put("text", "").put("note", "模型拒绝：${text.take(40)}"))
            } else {
                finalArr.put(item)
            }
        }
        val out = JSONObject().put("translations", finalArr)
        if (data.has("usage")) out.put("usage", data.optJSONObject("usage"))
        if (refusalCount > 0) {
            out.put("refusal", JSONObject()
                .put("count", refusalCount)
                .put("reason", "模型给出了拒绝语，已置空并写入备注；重试或换上下文通常可过"))
        }
        return out
    }

    fun extractGlossary(
        workContext: String, projectName: String, sampleTexts: List<String>,
        apiKey: String, baseUrl: String?, model: String?, timeoutMs: Int = 90_000
    ): JSONObject {
        require(apiKey.isNotBlank()) { "缺少 DEEPSEEK_API_KEY，请在 .env 或界面「设置」中填入 API Key。" }
        val base = cleanBase(baseUrl)
        val reqBody = JSONObject()
            .put("model", model?.trim()?.takeIf { it.isNotEmpty() } ?: DEFAULT_MODEL)
            .put("temperature", 0.2)
            .put("response_format", JSONObject().put("type", "json_object"))
            .put("messages", JSONArray()
                .put(JSONObject().put("role", "system").put("content",
                    "你是资深 ACG 汉化组校对。请根据用户提供的作品背景、工程标题及样本文本，调用你的世界知识识别原作，提取可能出现的角色日文/英文名及官方简体中文译名、专有名词与角色口吻说明。严格输出 JSON：{\"detectedWork\":\"识别到的作品中文名\",\"glossary\":[{\"source\":\"日文或英文原词\",\"target\":\"官方中文译名\",\"note\":\"角色人设/口吻简注\"}]}。只输出确定性高的条目，最多 15 条。"))
                .put(JSONObject().put("role", "user").put("content",
                    JSONObject()
                        .put("workContext", workContext)
                        .put("projectName", projectName)
                        .put("sampleTexts", JSONArray(sampleTexts.take(30)))
                        .toString()))
            )
        val data = postChat(base, reqBody, apiKey, timeoutMs)
        val content = data.optJSONArray("choices")?.optJSONObject(0)?.optJSONObject("message")?.optString("content") ?: "{}"
        val parsed = extractJsonObject(content)
        val glossary = JSONArray()
        val raw = parsed.optJSONArray("glossary") ?: JSONArray()
        for (i in 0 until raw.length()) {
            val g = raw.optJSONObject(i) ?: continue
            val source = optText(g, "source").trim()
            val target = optText(g, "target").trim()
            if (source.isEmpty() || target.isEmpty()) continue
            glossary.put(JSONObject().put("source", source).put("target", target).put("note", optText(g, "note").trim()))
        }
        return JSONObject().put("detectedWork", optText(parsed, "detectedWork").trim()).put("glossary", glossary)
    }

    fun listModels(apiKey: String, baseUrl: String?, timeoutMs: Int = 15_000): JSONObject {
        val base = cleanBase(baseUrl)
        val candidates = if (base.endsWith("/v1")) listOf("$base/models") else listOf("$base/models", "$base/v1/models")
        var lastErr: Exception? = null
        for (endpoint in candidates) {
            try {
                val conn = (URL(endpoint).openConnection() as HttpURLConnection).apply {
                    requestMethod = "GET"
                    connectTimeout = timeoutMs
                    readTimeout = timeoutMs
                    if (apiKey.isNotBlank()) setRequestProperty("Authorization", "Bearer $apiKey")
                }
                try {
                    val code = conn.responseCode
                    val raw = (if (code in 200..299) conn.inputStream else conn.errorStream)
                        ?.bufferedReader(Charsets.UTF_8)?.readText() ?: ""
                    // 顶层既可是对象也可是裸数组（部分中转直接返回 ["deepseek-chat"]）
                    val trimmed = raw.trim()
                    val list: JSONArray = when {
                        trimmed.startsWith("[") -> try { JSONArray(trimmed) } catch (_: Exception) {
                            lastErr = IllegalStateException("接口返回非 JSON (HTTP $code)")
                            continue
                        }
                        else -> {
                            val data = try { JSONObject(trimmed) } catch (_: Exception) {
                                lastErr = IllegalStateException("接口返回非 JSON (HTTP $code)")
                                continue
                            }
                            if (code !in 200..299 || data.has("error")) {
                                val msg = data.optJSONObject("error")?.optString("message") ?: "获取模型失败 (HTTP $code)"
                                if (code == 404) { lastErr = IllegalStateException(msg); continue }
                                // 非 404 立即抛出（401 等鉴权错误不重试下一个端点，与 PC 版一致）
                                throw IllegalStateException(msg)
                            }
                            data.optJSONArray("data") ?: data.optJSONArray("models") ?: JSONArray()
                        }
                    }
                    if (code !in 200..299) {
                        // 裸数组分支的错误码同样立即抛出
                        throw IllegalStateException("获取模型失败 (HTTP $code)")
                    }
                    val ids = sortedSetOf<String>()
                    for (i in 0 until list.length()) {
                        val item = list.opt(i)
                        val id = when (item) {
                            is String -> item.trim()
                            is JSONObject -> (optText(item, "id").ifEmpty { optText(item, "name") }).trim()
                            else -> ""
                        }
                        if (id.isNotEmpty()) ids.add(id)
                    }
                    return JSONObject().put("models", JSONArray(ids.toList())).put("endpoint", endpoint)
                } finally {
                    conn.disconnect()
                }
            } catch (e: Exception) {
                // 业务错误立即抛出，不吞掉继续试下一个候选（与 PC 版一致）
                if (e is IllegalStateException) throw e
                lastErr = e
            }
        }
        throw lastErr ?: IllegalStateException("未能从接口获取到模型列表")
    }

    private fun postChat(base: String, reqBody: JSONObject, apiKey: String, timeoutMs: Int): JSONObject {
        val endpoint = "$base/chat/completions"
        val bodyBytes = reqBody.toString().toByteArray(Charsets.UTF_8)
        var lastErr: Exception? = null
        // 总超时预算（含重试/退避），与 PC 版 AbortController 单总超时同口径
        val deadlineMs = System.currentTimeMillis() + timeoutMs.coerceAtLeast(15_000)
        for (attempt in 0..2) {
            val remainMs = deadlineMs - System.currentTimeMillis()
            if (remainMs <= 1_000) break
            var conn: HttpURLConnection? = null
            try {
                conn = (URL(endpoint).openConnection() as HttpURLConnection).apply {
                    requestMethod = "POST"
                    connectTimeout = remainMs.toInt().coerceAtLeast(1_000)
                    readTimeout = remainMs.toInt().coerceAtLeast(1_000)
                    doOutput = true
                    setRequestProperty("Authorization", "Bearer $apiKey")
                    setRequestProperty("Content-Type", "application/json")
                }
                conn.outputStream.use { it.write(bodyBytes) }
                val code = conn.responseCode
                val raw = (if (code in 200..299) conn.inputStream else conn.errorStream)
                    ?.bufferedReader(Charsets.UTF_8)?.readText() ?: ""
                if (code == 429 || code in 500..504) {
                    if (attempt < 2) {
                        Thread.sleep((attempt + 1) * 1000L + (0..400).random())
                        continue
                    }
                }
                val data = try { JSONObject(raw) } catch (_: Exception) {
                    throw IllegalStateException("翻译 API 返回非 JSON 响应 (HTTP $code): ${raw.take(300)}")
                }
                if (code !in 200..299 || data.has("error")) {
                    val msg = data.optJSONObject("error")?.optString("message") ?: "HTTP $code"
                    throw IllegalStateException("翻译请求失败: $msg")
                }
                return data
            } catch (e: Exception) {
                lastErr = e
                if (e is IllegalStateException) throw e
                if (attempt < 2) {
                    Thread.sleep((attempt + 1) * 1000L)
                    continue
                }
                throw e
            } finally {
                conn?.disconnect()
            }
        }
        throw lastErr ?: IllegalStateException("翻译请求失败")
    }

    private fun extractJsonObject(text: String): JSONObject {
        val trimmed = text.trim()
        val fenced = Regex("""```(?:json)?\s*([\s\S]*?)```""", RegexOption.IGNORE_CASE).find(trimmed)
        val candidate = fenced?.groupValues?.get(1)?.trim() ?: trimmed
        try {
            return JSONObject(candidate)
        } catch (e: Exception) {
            val repaired = repairTruncatedJson(candidate)
            if (repaired != null) return repaired
            throw IllegalStateException("翻译结果不是合法 JSON（可能被截断）：${e.message}｜原始输出前 160 字：${candidate.take(160)}")
        }
    }

    private fun repairTruncatedJson(text: String): JSONObject? {
        val t = text.trim()
        if (t.isEmpty()) return null
        val maxTries = 80
        val step = max(1, t.length / maxTries)
        var cut = t.length
        while (cut > 0) {
            var slice = t.substring(0, cut)
            while (slice.isNotEmpty() && (slice.last() == ',' || slice.last() == ':' || slice.last().isWhitespace())) {
                slice = slice.dropLast(1)
            }
            val stack = ArrayDeque<Char>()
            var balanced = true
            for (ch in slice) {
                when (ch) {
                    '{' -> stack.addLast('}')
                    '[' -> stack.addLast(']')
                    '}', ']' -> {
                        if (stack.isEmpty()) { balanced = false; break }
                        stack.removeLast()
                    }
                }
            }
            if (balanced && stack.isNotEmpty()) {
                val suffix = stack.reversed().joinToString("")
                try {
                    return JSONObject(slice + suffix)
                } catch (_: Exception) {
                    // 继续往前砍
                }
            }
            cut -= step
        }
        return null
    }

    private fun round4(v: Double): Double = kotlin.math.round(v * 10000) / 10000.0
}
