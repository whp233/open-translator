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
    '4. translations 数组必须与输入 bubbles 数组逐项一一对应、顺序完全一致，数量相等，不得合并、拆分、跳过或调换任何条目。',
    '5. 必须严格输出合法 JSON 对象，结构为：{"translations":[{"id":"气泡ID","text":"译文","note":"可选校对备注，无则留空"}]}。',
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

    // 双保险映射：id 优先，校验不过才退回按下标对齐。
    // 注：框 id 是按 OCR 检测顺序分配的（与阅读序号不同），实测模型回写 id 可信；
    // 但跨批次/长列表时模型可能漏写 id 或写错，此时下标对齐兜底。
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

    return {
      translations: mapped,
      usage: data.usage || null,
    };
  } finally {
    clearTimeout(timer);
  }
}
