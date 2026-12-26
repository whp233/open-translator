/**
 * 标点闭环（严格标点模式，可选）：翻译返回后按 punct-lint 逐框核对标点，找出不一致的框，
 * 生成给模型的「只修标点」反馈，并在重译结果里择优采用。
 * 默认翻译允许按中文习惯润色标点，/api/translate 不再自动触发；仅当调用方显式开启严格标点模式时使用。
 * 纯函数模块（无网络 / 无 IO），server.js 与离线脚本共用。
 */
import { punctuationDiff, describePunctuationDiff } from './punct-lint.js';

/** 比较一组原文框与译文，返回标点不一致的列表（带 diff 与中文描述） */
export function findPunctuationMismatches(boxes, translations) {
  const byId = new Map((translations || []).map((t) => [String(t.id), t]));
  const out = [];
  for (const b of boxes || []) {
    const hit = byId.get(String(b.id));
    if (!hit || !String(hit.text || '').trim()) continue;
    const diff = punctuationDiff(b.originalText || '', hit.text || '');
    if (diff.ok) continue;
    out.push({
      id: String(b.id),
      order: b.order,
      originalText: b.originalText || '',
      currentText: hit.text || '',
      diff,
      description: describePunctuationDiff(diff),
    });
  }
  return out;
}

/** 生成第二轮「只修标点」的反馈文本，作为 user 消息附在翻译请求末尾 */
export function buildPunctuationFixHint(mismatches) {
  if (!mismatches || !mismatches.length) return '';
  const lines = mismatches.map(
    (m) => `- id=${m.id}（第 ${m.order} 框）上次译文：${m.currentText}；问题：${m.description}。请保持其余措辞不变，只把标点改成与原文一一对应`,
  );
  return `【标点修正】以下框的译文标点与原文不一致（严格标点模式：标点一一对应、不增删改），请逐框只修正标点后重新输出全部框：\n${lines.join('\n')}`;
}

/** 标点错误总数（用于择优：越小越好） */
export function punctuationErrorCount(diff) {
  if (!diff || diff.ok) return 0;
  const sum = (o) => Object.values(o || {}).reduce((a, n) => a + (Number(n) || 0), 0);
  return sum(diff.missing) + sum(diff.extra);
}

/**
 * 择优：新译文非空且标点错误数严格少于旧译文时采用新译文，否则保留旧的。
 * 返回 { text, improved }。
 */
export function pickBetterPunctuation(originalText, prevText, nextText) {
  const prev = String(prevText || '').trim();
  const next = String(nextText || '').trim();
  if (!next) return { text: prev, improved: false };
  const prevErr = punctuationErrorCount(punctuationDiff(originalText || '', prev));
  const nextErr = punctuationErrorCount(punctuationDiff(originalText || '', next));
  if (nextErr < prevErr) return { text: next, improved: true };
  return { text: prev, improved: false };
}
