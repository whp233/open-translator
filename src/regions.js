/**
 * region 合并：把 worker `/segment` 返回的气泡区域（形状 + 文字块 + 框内外分类）写回框数据。
 *
 * 纯函数、无任何运行时依赖，服务端（src/server.js）与单测共用；离线脚本 scripts/regions.py 是等价实现。
 * 设计见 docs/REFACTOR_PLAN_2026-12-24.md §2。
 */

function splitTextByRegions(text, regions) {
  const raw = String(text || '');
  if (regions.length <= 1) return [raw];
  const lines = raw.replace(/\r/g, '').split('\n');
  if (lines.length >= regions.length) {
    const cols = regions.map((r) => Math.max(1, Number(r?.src?.cols) || 1));
    const total = cols.reduce((s, c) => s + c, 0);
    const out = [];
    let idx = 0;
    for (let i = 0; i < cols.length; i++) {
      let take;
      if (i < cols.length - 1) {
        take = Math.round((lines.length * cols[i]) / total);
        take = Math.max(1, Math.min(take, lines.length - idx));
      } else {
        take = Math.max(0, lines.length - idx);
      }
      out.push(lines.slice(idx, idx + take).join('\n'));
      idx += take;
    }
    return out;
  }
  const shares = regions.map((r) => Math.max(0.05, (Number(r?.inkShare) || 1) / regions.length));
  const total = shares.reduce((s, v) => s + v, 0);
  const chars = Array.from(raw);
  const out = [];
  let idx = 0;
  for (let i = 0; i < shares.length; i++) {
    let take;
    if (i < shares.length - 1) {
      take = Math.round((chars.length * shares[i]) / total);
    } else {
      take = Math.max(0, chars.length - idx);
    }
    out.push(chars.slice(idx, idx + take).join(''));
    idx += take;
  }
  return out;
}

function splitTranslationByRegions(text, regions) {
  const raw = String(text || '');
  if (regions.length <= 1 || !raw) return [raw];
  const shares = regions.map((r) => Math.max(0.05, Number(r?.inkShare) || 0.1));
  const total = shares.reduce((s, v) => s + v, 0);
  const chars = Array.from(raw);
  const out = [];
  let idx = 0;
  for (let i = 0; i < shares.length; i++) {
    let take;
    if (i < shares.length - 1) {
      take = Math.round((chars.length * shares[i]) / total);
    } else {
      take = Math.max(0, chars.length - idx);
    }
    out.push(chars.slice(idx, idx + take).join(''));
    idx += take;
  }
  return out;
}

/**
 * @param {Array} boxes 原页面框（保留原对象不被修改）
 * @param {Array} regions build_regions / `/segment` 返回的 region 列表
 * @returns {{boxes: Array, splits: Object<string, Array<string>>}}
 */
export function applyRegionsToBoxes(boxes, regions) {
  const src = Array.isArray(boxes) ? boxes : [];
  const list = Array.isArray(regions) ? regions : [];
  const byBox = new Map();
  for (const r of list) {
    if (!r || r.boxId == null) continue;
    const key = String(r.boxId);
    if (!byBox.has(key)) byBox.set(key, []);
    byBox.get(key).push(r);
  }
  const splits = {};
  const out = [];
  for (const box of src) {
    const rs = (byBox.get(String(box?.id)) || []).slice().sort((a, b) => (a.textOrder ?? 0) - (b.textOrder ?? 0));
    if (!rs.length) {
      out.push(box);
      continue;
    }
    const texts = splitTextByRegions(box.originalText, rs);
    const trans = splitTranslationByRegions(box.translatedText, rs);
    for (let i = 0; i < rs.length; i++) {
      const r = rs[i];
      const nb = { ...box };
      if (rs.length > 1) {
        nb.id = r.id;
        nb.originalText = texts[i] ?? '';
        nb.translatedText = trans[i] ?? '';
        nb.splitFrom = box.id;
        nb.needsReview = true;
      }
      const rect = r.rect || {};
      nb.x = rect.x;
      nb.y = rect.y;
      nb.w = rect.w;
      nb.h = rect.h;
      nb.shape = r.shape;
      nb.src = r.src;
      nb.scope = r.scope;
      nb.kind = r.kind;
      nb.labelIndex = r.labelIndex;
      // 布局缓存随形状变化失效，交给 autoFitBoxFont 重新计算
      nb.layout = null;
      nb.layoutOverflow = false;
      out.push(nb);
    }
    if (rs.length > 1) splits[String(box.id)] = rs.map((r) => r.id);
  }
  return { boxes: out, splits };
}