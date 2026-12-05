import {
  state,
  PRESETS,
  STATUS_META,
  currentPage,
  isSfxKept,
  autoCtx,
  paintCtx,
} from './state.js';

const HANDLE_CURSORS = {
  nw: 'nwse-resize',
  se: 'nwse-resize',
  ne: 'nesw-resize',
  sw: 'nesw-resize',
  n: 'ns-resize',
  s: 'ns-resize',
  e: 'ew-resize',
  w: 'ew-resize',
};

export function getBoxHandles(box, canvasW, canvasH) {
  const bx = box.x * canvasW;
  const by = box.y * canvasH;
  const bw = box.w * canvasW;
  const bh = box.h * canvasH;
  return [
    { id: 'nw', x: bx, y: by },
    { id: 'n', x: bx + bw / 2, y: by },
    { id: 'ne', x: bx + bw, y: by },
    { id: 'e', x: bx + bw, y: by + bh / 2 },
    { id: 'se', x: bx + bw, y: by + bh },
    { id: 's', x: bx + bw / 2, y: by + bh },
    { id: 'sw', x: bx, y: by + bh },
    { id: 'w', x: bx, y: by + bh / 2 },
  ];
}

export function hitTestHandle(box, cx, cy, canvasW, canvasH, radiusPx = 10) {
  if (!box) return null;
  for (const h of getBoxHandles(box, canvasW, canvasH)) {
    if (Math.hypot(cx - h.x, cy - h.y) <= radiusPx) {
      return h.id;
    }
  }
  return null;
}

export function getHandleCursor(handleId) {
  return HANDLE_CURSORS[handleId] || 'default';
}

export function renderCanvas(mainCanvas, exportMode = false) {
  if (!state.rawImg) return null;
  const img = state.rawImg;
  const scale = exportMode ? 1 : state.zoom;
  const w = Math.max(1, Math.round(img.naturalWidth * scale));
  const h = Math.max(1, Math.round(img.naturalHeight * scale));

  const targetCanvas = exportMode ? document.createElement('canvas') : mainCanvas;
  if (targetCanvas.width !== w) targetCanvas.width = w;
  if (targetCanvas.height !== h) targetCanvas.height = h;
  const c = targetCanvas.getContext('2d');
  c.clearRect(0, 0, w, h);

  // 1. 原图层
  c.drawImage(img, 0, 0, w, h);

  // 按住「原图对比」时直接返回纯原图
  if (!exportMode && state.compareOriginal) {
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
    c.drawImage(state.maskCanvas, 0, 0, w, h);
  }

  const page = currentPage();
  const boxes = page?.boxes || [];

  // 5. 嵌字渲染层
  if (exportMode || state.layers.typeset) {
    for (const box of boxes) {
      if (!box.translatedText || !box.translatedText.trim()) continue;
      if (isSfxKept(box)) continue;
      drawTypesetText(c, box, w, h, scale);
    }
  }

  // 6. 气泡框与 8 点控制柄（仅编辑视图）
  if (!exportMode && state.layers.boxes) {
    for (const box of boxes) {
      const bx = box.x * w;
      const by = box.y * h;
      const bw = box.w * w;
      const bh = box.h * h;
      const selected = box.id === state.selectedBoxId;
      const stColor = (STATUS_META[box.status] || STATUS_META.pending).color;
      const col = selected ? '#5b7cfa' : stColor;

      c.save();
      if (selected) {
        c.fillStyle = 'rgba(91, 124, 250, 0.08)';
        c.fillRect(bx, by, bw, bh);
      }

      c.strokeStyle = col;
      c.lineWidth = selected ? 2.2 : 1.5;
      if (isSfxKept(box)) {
        c.setLineDash([4, 3]);
      }
      c.strokeRect(bx, by, bw, bh);
      c.setLineDash([]);

      // 序号徽标
      const tag = `#${box.order}`;
      c.font = '700 11px "JetBrains Mono", Consolas, sans-serif';
      const tagW = Math.max(24, c.measureText(tag).width + 10);
      const tagH = 17;
      const tagY = by >= tagH ? by - tagH : by;
      c.fillStyle = col;
      c.fillRect(bx, tagY, tagW, tagH);
      c.fillStyle = '#ffffff';
      c.textBaseline = 'middle';
      c.fillText(tag, bx + 5, tagY + tagH / 2 + 0.5);

      if (selected && state.tool === 'select') {
        for (const handle of getBoxHandles(box, w, h)) {
          c.fillStyle = '#ffffff';
          c.strokeStyle = col;
          c.lineWidth = 1.8;
          c.beginPath();
          c.rect(handle.x - 4, handle.y - 4, 8, 8);
          c.fill();
          c.stroke();
        }
      }
      c.restore();
    }
  }

  // 7. 仿制图章取样点准星
  if (!exportMode && state.tool === 'clone' && state.cloneSource) {
    const sx = state.cloneSource.x * scale;
    const sy = state.cloneSource.y * scale;
    c.save();
    c.strokeStyle = '#ff5b5b';
    c.lineWidth = 1.8;
    c.beginPath();
    c.arc(sx, sy, 7, 0, Math.PI * 2);
    c.moveTo(sx - 12, sy);
    c.lineTo(sx + 12, sy);
    c.moveTo(sx, sy - 12);
    c.lineTo(sx, sy + 12);
    c.stroke();
    c.restore();
  }

  // 8. 实时笔刷/图章/橡皮圆环预览
  if (!exportMode && state.hoverPt && ['brush', 'clone', 'eraser', 'erase_auto'].includes(state.tool)) {
    const { cx, cy } = state.hoverPt;
    const radius = Math.max(2, (state.brushSize * scale) / 2);
    c.save();
    c.strokeStyle = 'rgba(0, 0, 0, 0.78)';
    c.lineWidth = 2;
    c.beginPath();
    c.arc(cx, cy, radius, 0, Math.PI * 2);
    c.stroke();

    c.strokeStyle = state.tool === 'erase_auto' ? '#e5a93c' : '#ffffff';
    c.lineWidth = 1.2;
    c.beginPath();
    c.arc(cx, cy, radius, 0, Math.PI * 2);
    c.stroke();

    // 图章实时显示采样偏移连线
    if (state.tool === 'clone' && state.cloneSource && !state.clonePicking) {
      const targetSx = state.drag?.type === 'clone'
        ? (state.hoverPt.px + state.drag.offsetX) * scale
        : state.cloneSource.x * scale;
      const targetSy = state.drag?.type === 'clone'
        ? (state.hoverPt.py + state.drag.offsetY) * scale
        : state.cloneSource.y * scale;
      c.setLineDash([3, 3]);
      c.strokeStyle = 'rgba(255, 91, 91, 0.75)';
      c.beginPath();
      c.moveTo(cx, cy);
      c.lineTo(targetSx, targetSy);
      c.stroke();
      c.setLineDash([]);
    }
    c.restore();
  }

  return targetCanvas;
}

/**
 * 将竖排文本拆分为渲染 token，自动识别纵中横（！？ / ?! / !! / ?? / 两位数字）
 */
function tokenizeVertical(text) {
  const tokens = [];
  const regex = /(！？|!\?|!!|\?\?|\d{2})|([\s\S])/g;
  let m;
  while ((m = regex.exec(text)) !== null) {
    if (m[1]) tokens.push({ text: m[1], tcy: true });
    else tokens.push({ text: m[2], tcy: false });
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

  const fillStyle = box.invertColors ? preset.stroke : (box.textColor || preset.fill);
  const strokeStyle = box.invertColors ? preset.fill : (box.strokeColor || preset.stroke);

  c.save();
  c.translate(bx + bw / 2, by + bh / 2);
  if (rotation !== 0) c.rotate(rotation);
  c.font = `${preset.weight} ${fontSize}px ${preset.font}`;
  c.textAlign = 'center';
  c.textBaseline = 'middle';
  c.lineJoin = 'round';
  c.fillStyle = fillStyle;
  c.strokeStyle = strokeStyle;
  c.lineWidth = strokeW;

  if (box.writingMode === 'vertical') {
    const lineStep = fontSize * 1.18;
    const charStep = fontSize * 1.06;
    const maxTokensPerCol = Math.max(1, Math.floor((bh - 8) / charStep));
    const cols = [];
    for (const para of text.split(/\n/)) {
      const toks = tokenizeVertical(para);
      if (toks.length === 0) continue;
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

export function buildBubbleCollage(boxes) {
  const img = state.rawImg;
  const W = img.naturalWidth;
  const H = img.naturalHeight;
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
      sx, sy, sw, sh,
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
    c.drawImage(img, item.sx, item.sy, item.sw, item.sh, sidePad, curY + headerH, item.dw, item.dh);
    curY += headerH + item.dh + gapY;
  }

  return {
    dataUrl: canvas.toDataURL('image/png'),
    boxIds: crops.map((c) => c.id),
  };
}

export function stampClone(tx, ty, offsetX, offsetY) {
  const r = state.brushSize / 2;
  const sx = tx + offsetX;
  const sy = ty + offsetY;
  paintCtx.save();
  paintCtx.beginPath();
  paintCtx.arc(tx, ty, r, 0, Math.PI * 2);
  paintCtx.clip();
  paintCtx.drawImage(
    state.rawImg,
    sx - r, sy - r, r * 2, r * 2,
    tx - r, ty - r, r * 2, r * 2
  );
  paintCtx.restore();
  state.dirtyPaint = true;
}

export function strokeLayer(mode, x1, y1, x2, y2) {
  const targetCtx = mode === 'erase_auto' ? autoCtx : paintCtx;
  targetCtx.save();
  targetCtx.lineCap = 'round';
  targetCtx.lineJoin = 'round';
  targetCtx.lineWidth = state.brushSize;
  if (mode === 'eraser' || mode === 'erase_auto') {
    targetCtx.globalCompositeOperation = 'destination-out';
    targetCtx.strokeStyle = 'rgba(0,0,0,1)';
  } else {
    targetCtx.globalCompositeOperation = 'source-over';
    targetCtx.strokeStyle = state.brushColor;
  }
  targetCtx.beginPath();
  targetCtx.moveTo(x1, y1);
  targetCtx.lineTo(x2, y2);
  targetCtx.stroke();
  targetCtx.restore();

  if (mode === 'erase_auto') state.dirtyAuto = true;
  else state.dirtyPaint = true;
}

export function sampleCanvasColor(px, py) {
  if (!state.rawImg) return '#ffffff';
  const temp = document.createElement('canvas');
  temp.width = 1;
  temp.height = 1;
  const tctx = temp.getContext('2d');
  const sx = Math.max(0, Math.min(state.rawImg.naturalWidth - 1, Math.round(px)));
  const sy = Math.max(0, Math.min(state.rawImg.naturalHeight - 1, Math.round(py)));
  tctx.drawImage(state.rawImg, sx, sy, 1, 1, 0, 0, 1, 1);
  if (state.layers.auto) tctx.drawImage(state.autoCanvas, sx, sy, 1, 1, 0, 0, 1, 1);
  if (state.layers.paint) tctx.drawImage(state.paintCanvas, sx, sy, 1, 1, 0, 0, 1, 1);
  const [r, g, b] = tctx.getImageData(0, 0, 1, 1).data;
  return `#${[r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('')}`;
}

export function fillSingleBoxBackground(box) {
  if (!box || !state.rawImg) return false;
  const W = state.rawImg.naturalWidth;
  const H = state.rawImg.naturalHeight;
  const x = Math.max(0, Math.round(box.x * W));
  const y = Math.max(0, Math.round(box.y * H));
  const w = Math.min(W - x, Math.round(box.w * W));
  const h = Math.min(H - y, Math.round(box.h * H));
  if (w < 4 || h < 4) return false;

  const off = document.createElement('canvas');
  off.width = w;
  off.height = h;
  const octx = off.getContext('2d');
  octx.drawImage(state.rawImg, x, y, w, h, 0, 0, w, h);
  const sample = octx.getImageData(0, 0, w, h).data;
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
  state.dirtyPaint = true;
  return { x, y, w, h };
}
