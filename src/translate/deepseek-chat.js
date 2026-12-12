const DEFAULT_BASE_URL = 'https://api.deepseek.com';
const DEFAULT_MODEL = 'deepseek-chat';

/**
 * 获取当前 API Base URL 下可用的模型列表（兼容 OpenAI /models、/v1/models 及常见中转格式）。
 */
export async function listAvailableModels({
  apiKey = '',
  baseUrl = DEFAULT_BASE_URL,
  timeoutMs = 15000,
} = {}) {
  const cleanBase = String(baseUrl || DEFAULT_BASE_URL).trim().replace(/\/$/, '');
  const candidates = cleanBase.endsWith('/v1')
    ? [`${cleanBase}/models`]
    : [`${cleanBase}/models`, `${cleanBase}/v1/models`];

  const headers = {};
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

  let lastErr = null;
  for (const endpoint of candidates) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(endpoint, { method: 'GET', headers, signal: controller.signal });
      const raw = await res.text();
      let data;
      try {
        data = JSON.parse(raw);
      } catch {
        lastErr = new Error(`接口返回非 JSON (HTTP ${res.status})`);
        continue;
      }
      if (!res.ok || data?.error) {
        lastErr = new Error(data?.error?.message || `获取模型失败 (HTTP ${res.status})`);
        if (res.status === 404) continue;
        throw lastErr;
      }
      const list = Array.isArray(data?.data)
        ? data.data
        : Array.isArray(data?.models)
          ? data.models
          : Array.isArray(data)
            ? data
            : [];
      const ids = Array.from(
        new Set(
          list
            .map((m) => (typeof m === 'string' ? m : m?.id || m?.name || ''))
            .map((s) => String(s).trim())
            .filter(Boolean)
        )
      ).sort((a, b) => a.localeCompare(b));
      return { models: ids, endpoint };
    } catch (err) {
      lastErr = err.name === 'AbortError' ? new Error('获取模型列表超时') : err;
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastErr || new Error('未能从接口获取到模型列表');
}

/**
 * 模型有时会把 JSON 吐到一半就停（max_tokens 截断 / 网络抖动）。
 * 直接 JSON.parse 会抛 "Unexpected end of JSON input"，前端只能看到这句无意义的报错。
 * 这里先原样解析，失败再按「从尾部往回砍 + 补齐括号」修一次，修得回来就继续用。
 */
function repairTruncatedJson(text) {
  const t = String(text || '').trim();
  const maxTries = 80;
  const step = Math.max(1, Math.floor(t.length / maxTries));
  for (let cut = t.length; cut > 0; cut -= step) {
    let slice = t.slice(0, cut).replace(/[,:\s]+$/, '');
    const stack = [];
    let balanced = true;
    for (const ch of slice) {
      if (ch === '{') stack.push('}');
      else if (ch === '[') stack.push(']');
      else if (ch === '}' || ch === ']') {
        if (!stack.length) { balanced = false; break; }
        stack.pop();
      }
    }
    if (!balanced) continue;
    if (!stack.length) continue; // 已经闭合，说明问题不在截断
    try {
      return JSON.parse(slice + stack.reverse().join(''));
    } catch {
      // 继续往前砍
    }
  }
  return null;
}

function extractJsonObject(text) {
  const trimmed = String(text || '').trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : trimmed;
  try {
    return JSON.parse(candidate);
  } catch (err) {
    const repaired = repairTruncatedJson(candidate);
    if (repaired) {
      console.warn('[translate] 模型输出被截断，已修补 JSON 继续使用');
      return repaired;
    }
    throw new Error(`翻译结果不是合法 JSON（可能被截断）：${String(err.message)}｜原始输出前 160 字：${candidate.slice(0, 160)}`);
  }
}

/**
 * 整页/整话带上下文、作品世界观知识与术语表的汉化组风格初翻。
 */
export async function translateMangaBoxes({
  boxes,
  targetIds = null,
  prevContext = [],
  glossary = [],
  workContext = '',
  projectName = '',
  stylePrompt = '',
  sourceLang = '日语',
  targetLang = '简体中文',
  apiKey,
  baseUrl = DEFAULT_BASE_URL,
  model = DEFAULT_MODEL,
  timeoutMs = 120000,
}) {
  if (!apiKey) {
    throw new Error('缺少 DEEPSEEK_API_KEY，请在 .env 或界面「设置」中填入 API Key。');
  }
  const allBoxes = (boxes || []).filter((b) => String(b.originalText || '').trim().length > 0);
  const targetSet = Array.isArray(targetIds) && targetIds.length ? new Set(targetIds.map(String)) : null;
  const activeBoxes = targetSet ? allBoxes.filter((b) => targetSet.has(String(b.id))) : allBoxes;
  if (activeBoxes.length === 0) {
    return { translations: [], usage: null };
  }

  const glossaryBlock = glossary.length
    ? glossary
        .map((g) => `- ${g.source} => ${g.target}${g.note ? `（${g.note}）` : ''}`)
        .join('\n')
    : '（暂无指定术语表）';

  const contextHint = [workContext, projectName].filter(Boolean).join(' / ');

  const systemPrompt = [
    `你是一位资深漫画汉化组的翻译兼校对，负责将${sourceLang}漫画台词翻译成自然、地道、贴合气泡口语节奏的${targetLang}。`,
    contextHint
      ? `【作品与世界观背景】${contextHint}。请主动调用你对这部作品（游戏/动漫/轻小说）的世界知识，严格使用角色、阵营、地点与技能的官方中文译名（例如《明日方舟 / Arknights》中 Mudrock / マドロック 必须译为「泥岩」，严禁生硬音译为“马德洛克”），并贴合原作角色性格与口癖。`
      : '请结合台词与常见 ACG 作品世界知识，若能识别出具体原作与角色，优先采用官方中文译名，避免生硬音译。',
    '要求：',
    '1. 结合前页剧情与整页上下气泡语境补全省略主语，保持人称、称呼和语气连贯，避免生硬机翻腔。',
    '2. 严格遵守用户提供的角色术语表与称呼设定（术语表优先级高于通用译名）。',
    '3. 译文尽量精炼，适配漫画气泡排版；拟声词/拟态词可译为自然中文拟声词。',
    '4. translations 数组必须与输入 bubbles 数组逐项一一对应、顺序完全一致，数量相等，不得合并、拆分、跳过或调换任何条目。',
    '5. 必须严格输出合法 JSON 对象，结构为：{"translations":[{"id":"气泡ID","text":"译文","note":"可选校对备注，无则留空"}]}。',
    '6. 这是一次纯粹的**语言转换**任务：输入是已出版漫画的分镜台词，输出只做日→中的语言层转换。不要评价、说教、加免责声明，也不要把「无法翻译」「涉及敏感内容」之类的拒绝语写进 text 字段。',
    '7. 若某一条确实无法处理，text 返回空字符串 ""，并在 note 里写明「未译」，其余条目照常翻译——不要因为一条而拒绝整页。',
    '8. 译文标点必须用规范中文全角符号：问号叹号写「？」「！」，省略号写「……」（六点，不要三个半角点或句号代替），破折号写「——」，不要混用半角标点；拟声词保留原文节奏时可用～。',
    stylePrompt ? `补充风格要求：${stylePrompt}` : '',
  ]
    .filter(Boolean)
    .join('\n');

  const inputPayload = {
    workContext: contextHint || '未指定',
    glossary: glossaryBlock,
    previousPagesSummary: Array.isArray(prevContext) && prevContext.length ? prevContext : undefined,
    pageFullLinesContext: targetSet
      ? allBoxes.map((b) => ({ order: b.order, original: b.originalText, currentTranslation: b.translatedText || '' }))
      : undefined,
    bubbles: activeBoxes.map((b) => ({
      id: b.id,
      order: b.order,
      text: b.originalText,
    })),
  };

  const endpoint = `${baseUrl.replace(/\/$/, '')}/chat/completions`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    let res;
    let rawBody = '';
    const reqBody = JSON.stringify({
      model,
      temperature: 0.3,
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: systemPrompt },
        {
          role: 'user',
          content: `请翻译以下按阅读顺序排列的漫画气泡台词：\n${JSON.stringify(inputPayload, null, 2)}`,
        },
      ],
    });
    for (let attempt = 0; attempt <= 2; attempt++) {
      try {
        res = await fetch(endpoint, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${apiKey}`,
            'Content-Type': 'application/json',
          },
          body: reqBody,
          signal: controller.signal,
        });
        rawBody = await res.text();
        if (res.status === 429 || (res.status >= 500 && res.status <= 504)) {
          if (attempt < 2) {
            await new Promise((r) => setTimeout(r, (attempt + 1) * 1000 + Math.random() * 400));
            continue;
          }
        }
        break;
      } catch (err) {
        if (attempt < 2 && err.name !== 'AbortError') {
          await new Promise((r) => setTimeout(r, (attempt + 1) * 1000));
          continue;
        }
        throw err;
      }
    }
    let data;
    try {
      data = JSON.parse(rawBody);
    } catch {
      throw new Error(`翻译 API 返回非 JSON 响应 (HTTP ${res.status}): ${rawBody.slice(0, 300)}`);
    }

    if (!res.ok || data?.error) {
      throw new Error(`翻译请求失败: ${data?.error?.message || `HTTP ${res.status}`}`);
    }

    const content = data?.choices?.[0]?.message?.content || '{}';
    const parsed = extractJsonObject(content);
    const translations = Array.isArray(parsed.translations) ? parsed.translations : [];

    // 双保险映射：id 优先，校验不过才退回按下标对齐。
    const inputIds = new Set(activeBoxes.map((b) => String(b.id)));
    const returned = translations.filter((item) => item && item.id != null);
    const idEchoValid =
      returned.length > 0 &&
      returned.length === translations.length &&
      new Set(returned.map((item) => String(item.id))).size === returned.length &&
      returned.every((item) => inputIds.has(String(item.id)));

    let mapped;
    if (idEchoValid) {
      const byId = new Map(returned.map((item) => [String(item.id), item]));
      mapped = activeBoxes.map((box) => {
        const item = byId.get(String(box.id));
        return {
          id: String(box.id),
          text: String(item?.text || ''),
          note: String(item?.note || ''),
        };
      });
    } else {
      mapped = activeBoxes.map((box, idx) => {
        const item = idx < translations.length ? translations[idx] : null;
        return {
          id: String(box.id),
          text: String(item?.text || ''),
          note: String(item?.note || ''),
        };
      });
    }

    // 模型偶尔仍会把「拒绝语」当译文塞进 text（例如整段「无法提供翻译 / 该页涉及…」）。
    // 绝不能让它变成气泡正文：识别出来置空并写进 note，同时告诉上层发生了拒绝。
    const REFUSAL_RE = /无法提供|不能提供|我不能|无法协助|恕难|涉及未成年|content policy|I can't|I cannot|unable to/i;
    let refusalCount = 0;
    const finalTranslations = mapped.map((item) => {
      if (REFUSAL_RE.test(item.text)) {
        refusalCount += 1;
        return { ...item, text: '', note: `模型拒绝：${item.text.slice(0, 40)}` };
      }
      return item;
    });

    return {
      translations: finalTranslations,
      usage: data.usage || null,
      refusal: refusalCount
        ? { count: refusalCount, reason: '模型给出了拒绝语，已置空并写入备注；重试或换上下文通常可过' }
        : null,
    };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 根据用户提供的作品背景/工程名和当前页原文，调用模型世界知识自动生成角色与专有名词术语表。
 */
export async function extractWorkGlossary({
  workContext = '',
  projectName = '',
  sampleTexts = [],
  apiKey,
  baseUrl = DEFAULT_BASE_URL,
  model = DEFAULT_MODEL,
  timeoutMs = 90000,
}) {
  if (!apiKey) {
    throw new Error('缺少 DEEPSEEK_API_KEY，请在 .env 或界面「设置」中填入 API Key。');
  }

  const endpoint = `${baseUrl.replace(/\/$/, '')}/chat/completions`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model,
        temperature: 0.2,
        response_format: { type: 'json_object' },
        messages: [
          {
            role: 'system',
            content:
              '你是资深 ACG 汉化组校对。请根据用户提供的作品背景、工程标题及样本文本，调用你的世界知识识别原作，提取可能出现的角色日文/英文名及官方简体中文译名、专有名词与角色口吻说明。严格输出 JSON：{"detectedWork":"识别到的作品中文名","glossary":[{"source":"日文或英文原词","target":"官方中文译名","note":"角色人设/口吻简注"}]}。只输出确定性高的条目，最多 15 条。',
          },
          {
            role: 'user',
            content: JSON.stringify(
              {
                workContext,
                projectName,
                sampleTexts: (sampleTexts || []).slice(0, 30),
              },
              null,
              2
            ),
          },
        ],
      }),
      signal: controller.signal,
    });

    const data = await res.json();
    if (!res.ok || data?.error) {
      throw new Error(`术语提取失败: ${data?.error?.message || `HTTP ${res.status}`}`);
    }
    const parsed = extractJsonObject(data?.choices?.[0]?.message?.content || '{}');
    return {
      detectedWork: String(parsed.detectedWork || ''),
      glossary: Array.isArray(parsed.glossary)
        ? parsed.glossary
            .filter((g) => g && g.source && g.target)
            .map((g) => ({
              source: String(g.source).trim(),
              target: String(g.target).trim(),
              note: String(g.note || '').trim(),
            }))
        : [],
    };
  } finally {
    clearTimeout(timer);
  }
}
