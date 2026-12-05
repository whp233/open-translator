const DEFAULT_BASE_URL = 'https://api.deepseek.com';
const DEFAULT_MODEL = 'deepseek-chat';

function extractJsonObject(text) {
  const trimmed = String(text || '').trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : trimmed;
  return JSON.parse(candidate);
}

/**
 * 整页/整话带上下文与术语表的汉化组风格初翻。
 */
export async function translateMangaBoxes({
  boxes,
  glossary = [],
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
  const activeBoxes = (boxes || []).filter((b) => String(b.originalText || '').trim().length > 0);
  if (activeBoxes.length === 0) {
    return { translations: [], usage: null };
  }

  const glossaryBlock = glossary.length
    ? glossary
        .map((g) => `- ${g.source} => ${g.target}${g.note ? `（${g.note}）` : ''}`)
        .join('\n')
    : '（暂无指定术语表）';

  const systemPrompt = [
    `你是一位资深漫画汉化组的翻译兼校对，负责将${sourceLang}漫画台词翻译成自然、地道、贴合气泡口语节奏的${targetLang}。`,
    '要求：',
    '1. 结合整页上下气泡语境补全省略主语，避免生硬机翻腔。',
    '2. 严格遵守用户提供的角色术语表与称呼设定。',
    '3. 译文尽量精炼，适配漫画气泡排版；拟声词/拟态词可译为自然中文拟声词。',
    '4. 必须严格输出合法 JSON 对象，结构为：{"translations":[{"id":"气泡ID","text":"译文","note":"可选校对备注，无则留空"}]}。',
    stylePrompt ? `补充风格要求：${stylePrompt}` : '',
  ]
    .filter(Boolean)
    .join('\n');

  const inputPayload = {
    glossary: glossaryBlock,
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
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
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
      }),
      signal: controller.signal,
    });

    const rawBody = await res.text();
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

    return {
      translations: translations.map((item) => ({
        id: String(item.id || ''),
        text: String(item.text || ''),
        note: String(item.note || ''),
      })),
      usage: data.usage || null,
    };
  } finally {
    clearTimeout(timer);
  }
}
