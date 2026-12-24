/**
 * OCR 对话文本后处理（纯函数，无 IO / 无 DOM，可在 Node 与浏览器复用）。
 *
 * 针对真实测试页实测暴露的两类 OCR 伪影：
 *  1) 振假名污染：模型把气泡里的小号假名读音（ruby）当成一行正文读出，
 *     例如「こんちゅうせいめいほしちきゅう」+「昆虫は生命の星…」；
 *     逐字翻译时假名被带进译文，画面上出现日文假名混排。
 *  2) 复读行：同一列/同一句被模型重复输出（「未発見のものは」×2）。
 *
 * 保守原则：只删除「纯假名且不含标点、长度 ≥ 4、且同框还有汉字行」的行；
 * 短假名句（うん / ええ / まじ？）和带标点的假名句（いけないの!?）一律保留；
 * 若删完会清空整框，则原样返回，宁可留给人工也不静默丢整句。
 */

const KANA_ONLY_LINE_RE = /^[\u3040-\u309f\u30a0-\u30ff\u30fc\u3005\s]+$/;
const KANJI_RE = /[\u3400-\u9fff]/;
const STRAY_SINGLE_RE = /^[一二三四五六七八九十\dA-Za-z]$/;

/** 是否为纯假名行（假名 + 空白 + 长音符/叠字符，不含汉字与标点） */
export function isKanaOnlyLine(line) {
  const t = String(line || '').trim();
  return Boolean(t) && KANA_ONLY_LINE_RE.test(t);
}

/**
 * 去掉振假名读音行：同框内已有汉字行时，纯假名且 ≥4 字（去空白）的行视为 ruby 读音丢弃。
 * 无汉字行的整框（纯假名台词）不受影响。
 */
export function stripRubyReadingLines(text) {
  const raw = String(text || '');
  const lines = raw.split('\n');
  const hasKanjiLine = lines.some((ln) => KANJI_RE.test(ln));
  if (!hasKanjiLine) return raw;
  const kept = lines.filter((ln) => {
    if (!isKanaOnlyLine(ln)) return true;
    const t = ln.trim();
    const compact = t.replace(/\s+/g, '');
    // 只处理平假名读音：片假名行（ブラックボックスなんだ 等）通常是正常台词，不删
    if (!/^[\u3040-\u309f\u3099-\u309c\s]+$/.test(t)) return true;
    // 长假名行（≥8 字）或带空格的假名串（OCR 把 ruby 逐词切开）才视为振假名读音；
    // 4–7 字的短假名行（なっとく/そうだね）不删，避免误删正常台词，残留由译文侧剥假名兜底；
    // 以助词结尾的假名行（…を / …に / …は）是句子片段而非读音（如「みたいなやりとりを」），保留
    const spaced = /\s/.test(t);
    // 带空格的假名串（OCR 把 ruby 逐词切开，如「わたし いま せっとく」）直接视为读音
    if (spaced && compact.length >= 4) return false;
    // 含助词/句末语气词的假名行是台词片段（こんなことしたって / みたいなやりとりを / そうなんだよね），保留
    const hasParticle = /[をにはがでともへのやてねよかな]/.test(t);
    if (hasParticle) return true;
    return compact.length < 8;
  });
  // 保险：如果筛完没有汉字行了（说明误删了全部正文），回退原文
  if (!kept.some((ln) => KANJI_RE.test(ln))) return raw;
  return kept.join('\n');
}

/**
 * 去掉混在正文里的孤立单字行（气泡边缘/背景图块被 OCR 误读成「一」「二」「1」），
 * 仅当同框还有 ≥3 字的长行时才丢弃，避免把整框就是单字的框清空。
 */
export function stripStraySingleCharLines(text) {
  const lines = String(text || '').split('\n');
  const nonEmpty = lines.map((l) => l.trim()).filter(Boolean);
  if (nonEmpty.length < 2) return String(text || '');
  const hasLongLine = nonEmpty.some((l) => l.length >= 3 && !STRAY_SINGLE_RE.test(l));
  if (!hasLongLine) return nonEmpty.join('\n');
  return nonEmpty.filter((l) => !STRAY_SINGLE_RE.test(l)).join('\n');
}

/** 去掉空行并对相邻重复行去重（OCR 复读行），保留首次出现顺序 */
export function dedupeAdjacentLines(text) {
  const out = [];
  for (const ln of String(text || '').split('\n')) {
    const t = ln.trim();
    if (!t) continue;
    if (out.length && out[out.length - 1] === t) continue;
    out.push(t);
  }
  return out.join('\n');
}

/** 对话 OCR 文本统一后处理：去 ruby 读音行 + 去相邻复读行 + 去空行 */
export function cleanDialogueOcrText(text) {
  return dedupeAdjacentLines(stripRubyReadingLines(stripStraySingleCharLines(String(text || '').trim())));
}

/**
 * 中文译文里残留的假名（模型把 OCR 里的 ruby 读音原样保留，例如
 * 「こんちゅうせいめいほしちきゅう昆虫是生命…」）——返回清理后的文本。
 * 仅对「目标语言 = 简体中文」的译文使用；会删除假名串，并合并因此产生的多余空格。
 */
export function stripKanaFromTranslation(text) {
  const src = String(text || '');
  if (!/[\u3040-\u309f\u30a0-\u30ff]/.test(src)) return src;
  return src
    .replace(/[\u3040-\u309f\u30a0-\u30ff\u30fc]+(?:\s+[\u3040-\u309f\u30a0-\u30ff\u30fc]+)*/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

/** 判断译文是否残留假名（质量门用） */
export function hasKanaResidue(text) {
  return /[\u3040-\u309f\u30a0-\u30ff]/.test(String(text || ''));
}
