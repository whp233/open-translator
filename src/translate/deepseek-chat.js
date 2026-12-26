import { stripKanaFromTranslation } from '../ocr/postprocess.js';
import { buildLayoutDirectorInstruction, parseLayoutIntent } from '../../web/js/llm-layout-director.js';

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

function extractJsonObject(text) {
  const trimmed = String(text || '').trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : trimmed;
  return JSON.parse(candidate);
}

/**
 * 构建翻译系统提示词（纯函数，便于单测）。
 * 明确授权模型在忠实原意的前提下做适度润色与本地化，不再要求标点与原文逐字对应。
 */
export function buildTranslationSystemPrompt({
  sourceLang = '日语',
  targetLang = '简体中文',
  workContext = '',
  projectName = '',
  stylePrompt = '',
  layoutDirector = false,
} = {}) {
  const contextHint = [workContext, projectName].filter(Boolean).join(' / ');
  return [
    `你是一位资深漫画汉化组的翻译兼校对，负责将${sourceLang}漫画台词翻译成自然、地道、贴合气泡口语节奏的${targetLang}。你的目标是让中文读者读起来自然流畅，而不是机械地逐字翻译。`,
    contextHint
      ? `【作品与世界观背景】${contextHint}。请主动调用你对这部作品（游戏/动漫/轻小说）的世界知识，严格使用角色、阵营、地点与技能的官方中文译名（例如《明日方舟 / Arknights》中 Mudrock / マドロック 必须译为「泥岩」，严禁生硬音译为“马德洛克”），并贴合原作角色性格与口癖。`
      : '请结合台词与常见 ACG 作品世界知识，若能识别出具体原作与角色，优先采用官方中文译名，避免生硬音译。',
    '【润色与本地化：明确授权】',
    '在忠实原文意思的前提下，你明确可以进行适度润色和本地化调整，不必拘泥于日文原文的表达形式。润色的目的是让中文读者获得更自然的阅读体验，而不是机械地逐字翻译：',
    '- 标点：可按中文表达习惯合理调整标点与断句（包括增删或替换句末标点、逗号、叹号、问号、省略号等），不必与原文标点一一对应；但原文的疑问、感叹、停顿、迟疑等语气必须保留。',
    '- 用词与语序：可调整用词、语序和语气助词，拆分或合并短句，把日式长句、倒装、省略主语等改写成自然流利的中文。',
    '- 语气与人物：保留原作基调、人物性格、口癖、称呼习惯与说话分寸（敬语、粗鲁、撒娇等），可换成中文里效果相近的说法，但不要把人设磨平或改成网络烂梗。',
    '- 底线：润色不得擅自改变原意、遗漏或增添信息，不得过度发挥、脑补原文没有的情节或解释，也不能改变剧情含义。',
    '以下是必须遵守的格式与内容要求：',
    '1. 结合前页剧情与整页上下气泡语境补全省略主语，保持人称、称呼和语气连贯，避免生硬机翻腔。',
    '2. 严格遵守用户提供的角色术语表与称呼设定（术语表优先级高于通用译名）。',
    '3. 译文尽量精炼，适配漫画气泡排版：用自然的中文标点断句，长句拆成 1–2 个短句，避免整段无标点的长句，不要输出换行符；全文控制在原气泡可容纳的字数内（原文短译文也短，原文长句可拆 2 句）。',
    '4. 标点以中文表达自然为准，不要求数量、形状与原文一一对应；统一使用规范的现代中文标点（全角「，。！？；：」、引号「」『』、括号（）【】、省略号 … 或 ……、破折号 ——）；日文顿号「、」可按中文习惯保留为顿号或改为逗号。',
    '5. 不要输出用于特殊效果的全角编码字母（如 Ｑ/Ｗ/Ｅ/Ｒ/Ａ/Ｓ/Ｄ/Ｆ/Ｚ/Ｘ/１/２ 等）；斜感叹号、心形等特殊符号由排版侧处理，译文用标准标点表达即可。',
    '6. translations 数组必须与输入 bubbles 数组逐项一一对应、顺序完全一致，数量相等，不得合并、拆分、跳过或调换任何条目。',
    '7. 必须严格输出合法 JSON 对象，结构为：{"translations":[{"id":"气泡ID","text":"译文","note":"可选校对备注，无则留空"}]}。',
    layoutDirector ? buildLayoutDirectorInstruction() : '',
    stylePrompt ? `补充风格要求：${stylePrompt}` : '',
  ]
    .filter(Boolean)
    .join('\n');
}

/**
 * 严格按 ID 映射模型返回的译文条目（根除多气泡「串框」）：
 * - 绝不在 ID 缺失/重复/错乱时回退到数组下标对齐；
 * - 仅采纳 id 精确命中输入气泡且不重复的条目；
 * - 缺失或无效条目留空并记录在 alignment 元数据中，供上层告警或单框补翻。
 */
export function mapTranslationsById(activeBoxes, rawTranslations, { layoutDirector = false } = {}) {
  const inputIds = new Set((activeBoxes || []).map((b) => String(b.id)));
  const byId = new Map();
  const duplicateIds = [];
  const invalidItems = [];

  for (const item of Array.isArray(rawTranslations) ? rawTranslations : []) {
    if (!item || item.id === undefined || item.id === null || String(item.id).trim() === '') {
      invalidItems.push({ reason: 'missing_id', item });
      continue;
    }
    const id = String(item.id).trim();
    if (!inputIds.has(id)) {
      invalidItems.push({ reason: 'unknown_id', id });
      continue;
    }
    if (byId.has(id)) {
      duplicateIds.push(id);
      continue;
    }
    byId.set(id, item);
  }

  const unmatchedIds = [];
  const mapped = (activeBoxes || []).map((box) => {
    const id = String(box.id);
    const item = byId.get(id);
    if (!item) unmatchedIds.push(id);
    const entry = {
      id,
      text: String(item?.text || ''),
      note: String(item?.note || ''),
    };
    if (layoutDirector && item) {
      entry.layoutIntent = parseLayoutIntent(item, entry.text);
    }
    return entry;
  });

  return {
    mapped,
    alignment: {
      mode: 'strict_id',
      total: activeBoxes.length,
      matched: byId.size,
      unmatchedIds,
      duplicateIds,
      invalidCount: invalidItems.length,
    },
  };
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
  fixHint = '',
  layoutDirector = false,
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

  const systemPrompt = buildTranslationSystemPrompt({
    sourceLang,
    targetLang,
    workContext,
    projectName,
    stylePrompt,
    layoutDirector,
  });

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
          content: `请翻译以下按阅读顺序排列的漫画气泡台词：\n${JSON.stringify(inputPayload, null, 2)}${fixHint ? `\n\n${fixHint}` : ''}`,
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

    const { mapped, alignment } = mapTranslationsById(activeBoxes, translations, { layoutDirector });

    // 汉化组交接格式：译文不保留模型自带的换行（教程要求「译文断句由排版/嵌字按气泡重断」，
    // 译文里的 \n 在排版引擎里代表强制换列，会让「按列换行」的日文原文把中文译文切碎）。
    const normalized = mapped.map((item) => ({
      ...item,
      text: (/中文|Chinese|zh/i.test(targetLang) ? stripKanaFromTranslation : (s) => s)(
        String(item.text || '').replace(/\s*\n+\s*/g, '').replace(/[ \t]{2,}/g, ' ').trim(),
      ),
    }));

    return {
      translations: normalized,
      usage: data.usage || null,
      alignment,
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
