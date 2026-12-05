import { PRESETS, MAX_UNDO_STEPS } from './constants.js';

/**
 * 将竖排文本拆分为渲染 token，自动识别纵中横（！？ / ?! / !! / ?? / 两位数字）
 */
export function tokenizeVertical(text) {
  const tokens = [];
  const regex = /(！？|!\?|!!|\?\?|\d{2})|([\s\S])/g;
  let m;
  while ((m = regex.exec(text)) !== null) {
    if (m[1]) {
      tokens.push({ text: m[1], tcy: true });
    } else {
      tokens.push({ text: m[2], tcy: false });
    }
  }
  return tokens;
}

export function drawTypesetText(c, box, canvasW, canvasH, scale) {
  const bx = box.x * canvasW;
  const by = box.y * canvasH;
  const bw = box.w * canvasW;
  const bh = box.h * canvasH;
  const text = box.translatedText.trim();
  const preset = PRESETS[box.preset] || PRESETS.dialogue;
  const fontSize = Math.max(10, Math.round((box.fontSize || 22) * scale));
  const strokeW = Math.max(0, (box.strokeWidth ?? preset.strokeWidth) * scale);
  const rotation = Number(box.rotation || 0) * (Math.PI / 180);

  c.save();
  c.translate(bx + bw / 2, by + bh / 2);
  if (rotation !== 0) c.rotate(rotation);
  c.font = `${preset.weight} ${fontSize}px ${preset.font}`;
  c.textAlign = 'center';
  c.textBaseline = 'middle';
  c.lineJoin = 'round';
  c.fillStyle = preset.fill;
  c.strokeStyle = preset.stroke;
  c.lineWidth = strokeW;

  if (box.writingMode === 'vertical') {
    const lineStep = fontSize * 1.18;
    const charStep = fontSize * 1.06;
    const maxTokensPerCol = Math.max(1, Math.floor((bh - 8) / charStep));
    const cols = [];
    for (const para of text.split(/\n/)) {
      const toks = tokenizeVertical(para);
      for (let i = 0; i < toks.length; i += maxTokensPerCol) {
        cols.push(toks.slice(i, i + maxTokensPerCol));
      }
    }
    const totalW = cols.length * lineStep;
    const startX = totalW / 2 - lineStep / 2;

    cols.forEach((col, colIdx) => {
      const x = startX - colIdx * lineStep;
      const colH = col.length * charStep;
      const startY = -colH / 2 + charStep / 2;
      col.forEach((tok, rowIdx) => {
        const y = startY + rowIdx * charStep;
        c.save();
        c.translate(x, y);
        if (tok.tcy) {
          c.font = `${preset.weight} ${Math.round(fontSize * 0.78)}px ${preset.font}`;
        } else if (/[—…「」『』（）()~～－-]/.test(tok.text)) {
          c.rotate(Math.PI / 2);
        }
        if (strokeW > 0) c.strokeText(tok.text, 0, 0);
        c.fillText(tok.text, 0, 0);
        c.restore();
      });
    });
  } else {
    const lineStep = fontSize * 1.25;
    const maxW = Math.max(fontSize, bw - 8);
    const lines = [];
    for (const para of text.split(/\n/)) {
      let cur = '';
      for (const ch of Array.from(para)) {
        if (c.measureText(cur + ch).width > maxW && cur) {
          lines.push(cur);
          cur = ch;
        } else {
          cur += ch;
        }
      }
      if (cur) lines.push(cur);
    }
    const totalH = lines.length * lineStep;
    const startY = -totalH / 2 + lineStep / 2;
    lines.forEach((line, idx) => {
      const y = startY + idx * lineStep;
      if (strokeW > 0) c.strokeText(line, 0, y);
      c.fillText(line, 0, y);
    });
  }
  c.restore();
}

export function getBoxHandles(box, w, h) {
  const x = box.x * w;
  const y = box.y * h;
  const bw = box.w * w;
  const bh = box.h * h;
  const mx = x + bw / 2;
  const my = y + bh / 2;
  return [
    { dir: 'nw', x, y, cursor: 'nwse-resize' },
    { dir: 'n', x: mx, y, cursor: 'ns-resize' },
    { dir: 'ne', x: x + bw, y, cursor: 'nesw-resize' },
    { dir: 'e', x: x + bw, y: my, cursor: 'ew-resize' },
    { dir: 'se', x: x + bw, y: y + bh, cursor: 'nwse-resize' },
    { dir: 's', x: mx, y: y + bh, cursor: 'ns-resize' },
    { dir: 'sw', x, y: y + bh, cursor: 'nesw-resize' },
    { dir: 'w', x, y: my, cursor: 'ew-resize' },
  ];
}

export function hitTestHandle(cx, cy, box, w, h) {
  const handles = getBoxHandles(box, w, h);
  const hitR = 9;
  for (const hnd of handles) {
    if (Math.abs(cx - hnd.x) <= hitR && Math.abs(cy - hnd.y) <= hitR) {
      return hnd;
    }
  }
  return null;
}

export function renderCompositeCanvas(state, mainCanvas, page, exportMode = false) {
  if (!state.rawImg) return null;
  const img = state.rawImg;
  const scale = exportMode ? 1 : state.zoom;
  const w = Math.round(img.naturalWidth * scale);
  const h = Math.round(img.naturalHeight * scale);

  const targetCanvas = exportMode ? document.createElement('canvas') : mainCanvas;
  if (targetCanvas.width !== w) targetCanvas.width = w;
  if (targetCanvas.height !== h) targetCanvas.height = h;
  const c = targetCanvas.getContext('2d');
  c.clearRect(0, 0, w, h);

  // 1. 原图层
  c.drawImage(img, 0, 0, w, h);

  // 按住对比原图时仅显示原图 + 提示角标
  if (!exportMode && state.compareOriginal) {
    c.save();
    c.fillStyle = 'rgba(15, 17, 23, 0.78)';
    c.beginPath();
    c.roundRect?.(12, 12, 108, 28, 6) ?? c.rect(12, 12, 108, 28);
    c.fill();
    c.fillStyle = '#f59e0b';
    c.font = '600 12px system-ui, sans-serif';
    c.textBaseline = 'middle';
    c.fillText('原图对比模式', 24, 26);
    c.restore();
    return targetCanvas;
  }

  // 2. AI 自动修补层 (LaMa)
  if (exportMode || state.layers.auto) {
    c.drawImage(state.autoCanvas, 0, 0, w, h);
  }

  // 3. 人工精修层 (笔刷 / 仿制图章)
  if (exportMode || state.layers.paint) {
    c.drawImage(state.paintCanvas, 0, 0, w, h);
  }

  // 4. 文字像素掩码 (仅编辑视图)
  if (!exportMode && state.layers.mask) {
    c.save();
    c.globalAlpha = 0.65;
    c.drawImage(state.maskCanvas, 0, 0, w, h);
    c.restore();
  }

  const boxes = page?.boxes || [];

  // 5. 嵌字渲染层
  if (exportMode || state.layers.typeset) {
    for (const box of boxes) {
      if (!box.translatedText || !box.translatedText.trim()) continue;
      drawTypesetText(c, box, w, h, scale);
    }
  }

  // 6. 气泡框、8 控点与编号标签（仅编辑视图）
  if (!exportMode && state.layers.boxes) {
    for (const box of boxes) {
      const bx = box.x * w;
      const by = box.y * h;
      const bw = box.w * w;
      const bh = box.h * h;
      const selected = box.id === state.selectedBoxId;
      const hovered = box.id === state.hoveredBoxId && !selected;

      c.save();
      if (selected) {
        c.fillStyle = 'rgba(99, 102, 241, 0.08)';
        c.fillRect(bx, by, bw, bh);
        c.strokeStyle = '#818cf8';
        c.lineWidth = 2;
      } else if (hovered) {
        c.strokeStyle = '#38bdf8';
        c.lineWidth = 1.75;
      } else {
        c.strokeStyle =
          box.status === 'proofread'
            ? 'rgba(16, 185, 129, 0.85)'
            : box.status === 'question'
              ? 'rgba(245, 158, 11, 0.9)'
              : 'rgba(56, 189, 248, 0.78)';
        c.lineWidth = 1.4;
      }
      c.strokeRect(bx, by, bw, bh);

      // 序号胶囊标签
      const tag = `#${box.order}`;
      c.font = '700 11px ui-monospace, SFMono-Regular, monospace';
      const tw = Math.max(24, Math.ceil(c.measureText(tag).width) + 10);
      const th = 18;
      const ty = by >= th + 2 ? by - th - 2 : by + 2;
      c.fillStyle = selected
        ? '#6366f1'
        : box.status === 'proofread'
          ? 'rgba(16, 185, 129, 0.92)'
          : box.status === 'question'
            ? 'rgba(245, 158, 11, 0.92)'
            : 'rgba(20, 23, 31, 0.88)';
      c.beginPath();
      if (c.roundRect) c.roundRect(bx, ty, tw, th, 4);
      else c.rect(bx, ty, tw, th);
      c.fill();
      c.fillStyle = '#ffffff';
      c.textAlign = 'center';
      c.textBaseline = 'middle';
      c.fillText(tag, bx + tw / 2, ty + th / 2 + 0.5);

      // 选中态 8 点缩放控点
      if (selected) {
        const handles = getBoxHandles(box, w, h);
        for (const hnd of handles) {
          c.fillStyle = '#ffffff';
          c.strokeStyle = '#6366f1';
          c.lineWidth = 1.8;
          c.beginPath();
          c.rect(hnd.x - 4, hnd.y - 4, 8, 8);
          c.fill();
          c.stroke();
        }
      }
      c.restore();
    }
  }

  // 7. 仿制图章取样点十字标记
  if (!exportMode && state.tool === 'clone' && state.cloneSource) {
    const sx = state.cloneSource.x * scale;
    const sy = state.cloneSource.y * scale;
    c.save();
    c.strokeStyle = '#f43f5e';
    c.lineWidth = 2;
    c.beginPath();
    c.arc(sx, sy, 8, 0, Math.PI * 2);
    c.moveTo(sx - 13, sy);
    c.lineTo(sx + 13, sy);
    c.moveTo(sx, sy - 13);
    c.lineTo(sx, sy + 13);
    c.stroke();
    c.restore();
  }

  // 8. 笔刷 / 橡皮 / 图章实时预览光圈
  if (
    !exportMode &&
    state.cursorCanvasPos &&
    ['brush', 'eraser', 'erase_auto', 'clone'].includes(state.tool)
  ) {
    const { cx, cy } = state.cursorCanvasPos;
    const r = Math.max(2, (state.brushSize * scale) / 2);
    c.save();
    c.strokeStyle = state.tool === 'erase_auto' ? '#f59e0b' : state.tool === 'clone' ? '#f43f5e' : '#818cf8';
    c.lineWidth = 1.5;
    c.setLineDash([4, 3]);
    c.beginPath();
    c.arc(cx, cy, r, 0, Math.PI * 2);
    c.stroke();
    c.restore();
  }

  return targetCanvas;
}

/**
 * 构建干净的白底「编号气泡拼图（Contact Sheet）」：
 * 单列纵排 + 无边框线，防止 DeepSeek OCR 误识别成 HTML <table>
 */
export function buildBubbleCollage(rawImg, boxes) {
  const W = rawImg.naturalWidth;
  const H = rawImg.naturalHeight;
  const headerH = 38;
  const gapY = 36;
  const sidePad = 36;

  const crops = boxes.map((box, idx) => {
    const padX = Math.max(16, Math.round(box.w * W * 0.16));
    const padY = Math.max(16, Math.round(box.h * H * 0.16));
    const sx = Math.max(0, Math.round(box.x * W) - padX);
    const sy = Math.max(0, Math.round(box.y * H) - padY);
    const ex = Math.min(W, Math.round((box.x + box.w) * W) + padX);
    const ey = Math.min(H, Math.round((box.y + box.h) * H) + padY);
    const sw = Math.max(8, ex - sx);
    const sh = Math.max(8, ey - sy);

    let scale = 1;
    if (Math.min(sw, sh) < 64) scale = 2;
    if (Math.max(sw, sh) * scale > 520) scale = 520 / Math.max(sw, sh);

    return {
      order: box.order || idx + 1,
      id: box.id,
      sx,
      sy,
      sw,
      sh,
      dw: Math.round(sw * scale),
      dh: Math.round(sh * scale),
    };
  });

  const maxW = Math.max(360, ...crops.map((c) => c.dw));
  const totalW = maxW + sidePad * 2;
  const totalH = crops.reduce((sum, c) => sum + headerH + c.dh + gapY, gapY);

  const canvas = document.createElement('canvas');
  canvas.width = totalW;
  canvas.height = totalH;
  const c = canvas.getContext('2d');
  c.fillStyle = '#ffffff';
  c.fillRect(0, 0, totalW, totalH);

  let curY = gapY;
  for (const item of crops) {
    c.fillStyle = '#111111';
    c.font = 'bold 24px monospace';
    c.textBaseline = 'top';
    c.fillText(`=== BUBBLE ${item.order} ===`, sidePad, curY);
    c.drawImage(rawImg, item.sx, item.sy, item.sw, item.sh, sidePad, curY + headerH, item.dw, item.dh);
    curY += headerH + item.dh + gapY;
  }

  return {
    dataUrl: canvas.toDataURL('image/png'),
    boxIds: crops.map((c) => c.id),
  };
}

export function autoFillWhiteBubbles(rawImg, page, paintCtx) {
  const W = rawImg.naturalWidth;
  const H = rawImg.naturalHeight;
  const off = document.createElement('canvas');
  off.width = W;
  off.height = H;
  const octx = off.getContext('2d');
  octx.drawImage(rawImg, 0, 0);

  let count = 0;
  for (const box of page.boxes || []) {
    const x = Math.max(0, Math.round(box.x * W));
    const y = Math.max(0, Math.round(box.y * H));
    const w = Math.min(W - x, Math.round(box.w * W));
    const h = Math.min(H - y, Math.round(box.h * H));
    if (w < 4 || h < 4) continue;
    const sample = octx.getImageData(x, y, w, h).data;
    const rs = [];
    const gs = [];
    const bs = [];
    for (let px = 0; px < w; px += 2) {
      for (const py of [0, h - 1]) {
        const i = (py * w + px) * 4;
        rs.push(sample[i]);
        gs.push(sample[i + 1]);
        bs.push(sample[i + 2]);
      }
    }
    const med = (arr) => arr.sort((a, b) => a - b)[Math.floor(arr.length / 2)] ?? 255;
    paintCtx.fillStyle = `rgb(${med(rs)}, ${med(gs)}, ${med(bs)})`;
    paintCtx.fillRect(x, y, w, h);
    count++;
  }
  return count;
}

export function autoFitBoxFonts(rawImg, page) {
  const W = rawImg.naturalWidth;
  const H = rawImg.naturalHeight;
  let updated = 0;
  for (const box of page.boxes || []) {
    const txt = (box.translatedText || '').trim();
    if (!txt) continue;
    const bw = box.w * W;
    const bh = box.h * H;
    const charCount = Math.max(1, txt.replace(/\s+/g, '').length);
    const areaPerChar = (bw * bh * 0.68) / charCount;
    const ideal = Math.round(Math.sqrt(areaPerChar));
    box.fontSize = Math.max(14, Math.min(48, ideal));
    updated++;
  }
  return updated;
}

export function sortMangaBoxes(page) {
  page.boxes.sort((a, b) => {
    const bandA = Math.floor((a.y + a.h * 0.35) / 0.22);
    const bandB = Math.floor((b.y + b.h * 0.35) / 0.22);
    if (bandA !== bandB) return bandA - bandB;
    return b.x + b.w - (a.x + a.w);
  });
  page.boxes.forEach((b, i) => {
    b.order = i + 1;
  });
}

/**
 * 轻量级撤销/重做栈（限制步数，兼顾 4GB 内存设备）
 * 支持快照类型: 'paint' | 'auto' | 'boxes'
 */
export class HistoryStack {
  constructor(limit = MAX_UNDO_STEPS) {
    this.limit = limit;
    this.undoStack = [];
    this.redoStack = [];
  }

  clear() {
    this.undoStack = [];
    this.redoStack = [];
  }

  push(entry) {
    this.undoStack.push(entry);
    if (this.undoStack.length > this.limit) {
      this.undoStack.shift();
    }
    this.redoStack = [];
  }

  canUndo() {
    return this.undoStack.length > 0;
  }

  canRedo() {
    return this.redoStack.length > 0;
  }

  popUndo(currentCaptureFn) {
    if (!this.undoStack.length) return null;
    const entry = this.undoStack.pop();
    const redoEntry = currentCaptureFn(entry.type);
    if (redoEntry) this.redoStack.push(redoEntry);
    return entry;
  }

  popRedo(currentCaptureFn) {
    if (!this.redoStack.length) return null;
    const entry = this.redoStack.pop();
    const undoEntry = currentCaptureFn(entry.type);
    if (undoEntry) this.undoStack.push(undoEntry);
    return entry;
  }
}

export function cloneCanvasSnapshot(canvas) {
  const copy = document.createElement('canvas');
  copy.width = canvas.width;
  copy.height = canvas.height;
  copy.getContext('2d').drawImage(canvas, 0, 0);
  return copy;
}
