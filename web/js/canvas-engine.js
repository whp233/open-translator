import { state, currentPage, currentBox, isSfxKept, STATUS_COLOR, history, cloneBoxes, cloneBox } from './state.js';
import { drawTypesetText } from './typeset.js';
import { loadImage } from './api.js';
import { normalizeRegion } from './region-undo.js';
import { computePreviewStageMetrics } from './preview-mode.js';
import { buildBoxInteriorMask } from './white-bubble.js';

export const autoCtx = state.autoCanvas.getContext('2d', { willReadFrequently: true });
export const paintCtx = state.paintCanvas.getContext('2d', { willReadFrequently: true });
export const maskCtx = state.maskCanvas.getContext('2d', { willReadFrequently: true });

const strokeBackupCanvas = document.createElement('canvas');
const strokeBackupCtx = strokeBackupCanvas.getContext('2d', { willReadFrequently: true });

let compositeRaf = 0;
let overlayRaf = 0;
let pointerImgPt = null; // { px, py } when hovering over canvas
let dragState = null;
let spaceDown = false;
let panState = null;
let regionDraft = null; // 框选撤回拖拽中的选区（页面归一化坐标）
let regionFlash = null; // 最近一次框选撤回的高亮：{ region, boxIds }
let regionFlashTimer = 0;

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

export function initCanvasEngine(dom, callbacks) {
  const { viewport, transformEl, compositeCanvas, overlayCanvas, hudDim, hudCoord, rawPeekPill } = dom;
  const compCtx = compositeCanvas.getContext('2d');
  const overCtx = overlayCanvas.getContext('2d');

  function syncViewportSize() {
    if (!state.rawImg) return;
    const W = state.rawImg.naturalWidth;
    const H = state.rawImg.naturalHeight;
    if (compositeCanvas.width !== W || compositeCanvas.height !== H) {
      compositeCanvas.width = W;
      compositeCanvas.height = H;
      overlayCanvas.width = W;
      overlayCanvas.height = H;
      strokeBackupCanvas.width = W;
      strokeBackupCanvas.height = H;
    }
    hudDim.textContent = `${W} × ${H}`;
  }

  function applyTransform() {
    transformEl.style.transform = `translate3d(${state.panX}px, ${state.panY}px, 0) scale(${state.zoom})`;
    callbacks.onZoomChange?.(state.zoom);
    requestOverlay();
  }

  function fitZoom() {
    if (!state.rawImg) return;
    const W = state.rawImg.naturalWidth;
    const H = state.rawImg.naturalHeight;
    const vw = Math.max(240, viewport.clientWidth);
    const vh = Math.max(240, viewport.clientHeight);
    const pad = 40;
    const ratio = Math.min((vw - pad) / W, (vh - pad) / H, 1.5);
    state.zoom = Math.max(0.15, Math.min(4, Number(ratio.toFixed(3))));
    state.panX = Math.round((vw - W * state.zoom) / 2);
    state.panY = Math.round((vh - H * state.zoom) / 2);
    applyTransform();
  }

  /** 切换至成品预览「漫画网页阅读」模式的显示比例，便于按网页阅读尺寸校对字号。 */
  function webReadingZoom() {
    if (!state.rawImg) return;
    const W = state.rawImg.naturalWidth;
    const H = state.rawImg.naturalHeight;
    const vw = Math.max(240, viewport.clientWidth);
    const vh = Math.max(240, viewport.clientHeight);
    const metrics = computePreviewStageMetrics({
      viewportWidth: vw,
      viewportHeight: vh,
      imageWidth: W,
      imageHeight: H,
      mode: 'web',
      fit: 'auto',
    });
    const ratio = Math.max(0.15, Math.min(5, Number(metrics.scale.toFixed(3))));
    state.zoom = ratio;
    state.panX = Math.round((vw - W * ratio) / 2);
    state.panY = H * ratio > vh ? 24 : Math.round((vh - H * ratio) / 2);
    applyTransform();
  }

  /** 翻页时继承上一页的放大倍率，并按页面相对中心恢复视口位置，避免校对位置被重置。 */
  function inheritView(prev) {
    if (!state.rawImg || !prev) return fitZoom();
    const W = state.rawImg.naturalWidth;
    const H = state.rawImg.naturalHeight;
    const vw = Math.max(240, viewport.clientWidth);
    const vh = Math.max(240, viewport.clientHeight);
    const z = Math.max(0.15, Math.min(5, prev.zoom));
    const cx = prev.width > 0 ? Math.max(0, Math.min(1, ((vw / 2 - prev.panX) / z) / prev.width)) : 0.5;
    const cy = prev.height > 0 ? Math.max(0, Math.min(1, ((vh / 2 - prev.panY) / z) / prev.height)) : 0.5;
    state.zoom = z;
    state.panX = Math.round(vw / 2 - cx * W * z);
    state.panY = Math.round(vh / 2 - cy * H * z);
    applyTransform();
  }

  function setZoomAtCenter(nextZoom) {
    const rect = viewport.getBoundingClientRect();
    zoomAtClientPoint(rect.left + rect.width / 2, rect.top + rect.height / 2, nextZoom);
  }

  function zoomAtClientPoint(clientX, clientY, nextZoom) {
    if (!state.rawImg) return;
    const clamped = Math.max(0.15, Math.min(5, Number(nextZoom.toFixed(3))));
    const rect = viewport.getBoundingClientRect();
    const vx = clientX - rect.left;
    const vy = clientY - rect.top;
    const imgX = (vx - state.panX) / state.zoom;
    const imgY = (vy - state.panY) / state.zoom;
    state.zoom = clamped;
    state.panX = Math.round(vx - imgX * clamped);
    state.panY = Math.round(vy - imgY * clamped);
    applyTransform();
  }

  function centerOnBox(box) {
    if (!state.rawImg || !box) return;
    const W = state.rawImg.naturalWidth;
    const H = state.rawImg.naturalHeight;
    const vw = viewport.clientWidth;
    const vh = viewport.clientHeight;
    const cx = (box.x + box.w / 2) * W;
    const cy = (box.y + box.h / 2) * H;
    state.panX = Math.round(vw / 2 - cx * state.zoom);
    state.panY = Math.round(vh / 2 - cy * state.zoom);
    applyTransform();
  }

  function renderCompositeNow(targetCanvas = null, exportMode = false) {
    if (!state.rawImg) return null;
    const img = state.rawImg;
    const W = img.naturalWidth;
    const H = img.naturalHeight;
    const cv = targetCanvas || compositeCanvas;
    if (cv.width !== W || cv.height !== H) {
      cv.width = W;
      cv.height = H;
    }
    const c = cv.getContext('2d');
    c.clearRect(0, 0, W, H);

    // 1. 原图层
    c.drawImage(img, 0, 0, W, H);
    if (!exportMode && state.comparingRaw) {
      return cv;
    }

    // 2. AI 自动修补层
    if (exportMode || state.layers.auto) {
      c.drawImage(state.autoCanvas, 0, 0, W, H);
    }

    // 3. 人工精修层
    if (exportMode || state.layers.paint) {
      c.drawImage(state.paintCanvas, 0, 0, W, H);
    }

    // 4. 文字像素掩码（仅编辑视图）
    if (!exportMode && state.layers.mask) {
      c.drawImage(state.maskCanvas, 0, 0, W, H);
    }

    // 5. 嵌字渲染层
    const page = currentPage();
    const boxes = page?.boxes || [];
    if (!exportMode) state.overflowBoxes.clear();
    if (exportMode || state.layers.typeset) {
      for (const box of boxes) {
        if (!box.translatedText || !box.translatedText.trim()) continue;
        if (isSfxKept(box)) continue;
        const { overflow } = drawTypesetText(c, box, W, H, 1);
        if (!exportMode && overflow) state.overflowBoxes.add(box.id);
      }
    }
    return cv;
  }

  function renderOverlayNow() {
    if (!state.rawImg) return;
    const W = state.rawImg.naturalWidth;
    const H = state.rawImg.naturalHeight;
    overCtx.clearRect(0, 0, W, H);
    const inv = 1 / Math.max(0.15, state.zoom);

    const page = currentPage();
    const boxes = page?.boxes || [];

    if (!state.comparingRaw && state.layers.boxes) {
      for (const box of boxes) {
        const bx = box.x * W;
        const by = box.y * H;
        const bw = box.w * W;
        const bh = box.h * H;
        const selected = box.id === state.selectedBoxId;
        const hovered = box.id === state.hoverBoxId;
        const col = selected ? STATUS_COLOR.sel : (STATUS_COLOR[box.status] || STATUS_COLOR.pending);

        overCtx.save();
        if (selected) {
          // 双层对比环：外层柔光光晕 + 内层白边，确保深浅底稿下焦点框均清晰可见
          const pad = 2.5 * inv;
          overCtx.strokeStyle = 'rgba(91, 108, 255, 0.32)';
          overCtx.lineWidth = 6 * inv;
          overCtx.strokeRect(bx - pad, by - pad, bw + pad * 2, bh + pad * 2);
          overCtx.strokeStyle = 'rgba(255, 255, 255, 0.85)';
          overCtx.lineWidth = 4 * inv;
          overCtx.strokeRect(bx, by, bw, bh);
        }
        overCtx.strokeStyle = col;
        overCtx.lineWidth = (selected ? 2.4 : hovered ? 2.0 : 1.4) * inv;
        if (hovered && !selected) {
          overCtx.fillStyle = 'rgba(91, 108, 255, 0.08)';
          overCtx.fillRect(bx, by, bw, bh);
        }
        overCtx.strokeRect(bx, by, bw, bh);

        // 序号标签
        const tag = `#${box.order}${state.overflowBoxes.has(box.id) ? ' !' : ''}`;
        const tagH = 18 * inv;
        const tagW = Math.max(26 * inv, (tag.length * 8 + 10) * inv);
        const tagY = by - tagH >= 0 ? by - tagH : by;
        overCtx.fillStyle = state.overflowBoxes.has(box.id) && !selected ? STATUS_COLOR.question : col;
        overCtx.fillRect(bx, tagY, tagW, tagH);
        overCtx.fillStyle = '#ffffff';
        overCtx.font = `700 ${Math.round(11 * inv)}px sans-serif`;
        overCtx.textBaseline = 'middle';
        overCtx.fillText(tag, bx + 4 * inv, tagY + tagH / 2);

        // 8 个缩放控制点
        if (selected && (state.tool === 'select' || state.tool === 'draw')) {
          const hs = 8 * inv;
          const pts = getHandlePoints(bx, by, bw, bh);
          overCtx.fillStyle = '#ffffff';
          overCtx.strokeStyle = col;
          overCtx.lineWidth = 1.6 * inv;
          for (const [, hx, hy] of pts) {
            overCtx.fillRect(hx - hs / 2, hy - hs / 2, hs, hs);
            overCtx.strokeRect(hx - hs / 2, hy - hs / 2, hs, hs);
          }
        }
        overCtx.restore();
      }
    }

    // 智能框选撤回：拖拽中的选区虚线框 + 撤回对象高亮
    const drawRegionMark = (rect, boxIds, active) => {
      const rx = rect.x * W, ry = rect.y * H, rw = rect.w * W, rh = rect.h * H;
      overCtx.save();
      overCtx.fillStyle = active ? 'rgba(91, 108, 255, 0.10)' : 'rgba(239, 90, 90, 0.07)';
      overCtx.fillRect(rx, ry, rw, rh);
      overCtx.strokeStyle = active ? '#5b6cff' : '#ef5a5a';
      overCtx.lineWidth = 1.8 * inv;
      overCtx.setLineDash([7 * inv, 5 * inv]);
      overCtx.strokeRect(rx, ry, rw, rh);
      overCtx.setLineDash([]);
      if (boxIds && boxIds.length) {
        const idSet = new Set(boxIds.map(String));
        for (const box of boxes) {
          if (!idSet.has(String(box.id))) continue;
          overCtx.fillStyle = 'rgba(239, 90, 90, 0.16)';
          overCtx.fillRect(box.x * W, box.y * H, box.w * W, box.h * H);
          overCtx.strokeStyle = '#ef5a5a';
          overCtx.lineWidth = 2.4 * inv;
          overCtx.strokeRect(box.x * W, box.y * H, box.w * W, box.h * H);
        }
      }
      overCtx.restore();
    };
    if (regionDraft && regionDraft.w > 0 && regionDraft.h > 0) {
      drawRegionMark(regionDraft, null, true);
    }
    if (regionFlash) {
      drawRegionMark(regionFlash.region, regionFlash.boxIds, false);
    }

    // 仿制图章取样点
    if (!state.comparingRaw && state.tool === 'clone' && state.cloneSource) {
      let sx = state.cloneSource.x;
      let sy = state.cloneSource.y;
      if (dragState?.type === 'clone' && pointerImgPt) {
        sx = pointerImgPt.px + dragState.offsetX;
        sy = pointerImgPt.py + dragState.offsetY;
      }
      overCtx.save();
      overCtx.strokeStyle = '#ef5a5a';
      overCtx.lineWidth = 1.8 * inv;
      const r = 8 * inv;
      overCtx.beginPath();
      overCtx.arc(sx, sy, r, 0, Math.PI * 2);
      overCtx.moveTo(sx - r * 1.6, sy);
      overCtx.lineTo(sx + r * 1.6, sy);
      overCtx.moveTo(sx, sy - r * 1.6);
      overCtx.lineTo(sx, sy + r * 1.6);
      overCtx.stroke();
      overCtx.restore();
    }

    // 笔刷 / 图章 / 橡皮实时直径光环
    if (pointerImgPt && ['brush', 'clone', 'eraser'].includes(state.tool) && !spaceDown && !panState) {
      overCtx.save();
      overCtx.strokeStyle = state.tool === 'eraser' ? '#e09f3e' : '#5b6cff';
      overCtx.lineWidth = 1.5 * inv;
      overCtx.beginPath();
      overCtx.arc(pointerImgPt.px, pointerImgPt.py, state.brushSize / 2, 0, Math.PI * 2);
      overCtx.stroke();
      overCtx.strokeStyle = 'rgba(255,255,255,0.75)';
      overCtx.lineWidth = 1 * inv;
      overCtx.beginPath();
      overCtx.arc(pointerImgPt.px, pointerImgPt.py, Math.max(1, state.brushSize / 2 - 1.2 * inv), 0, Math.PI * 2);
      overCtx.stroke();
      overCtx.restore();
    }
  }

  function requestComposite() {
    if (compositeRaf) return;
    compositeRaf = requestAnimationFrame(() => {
      compositeRaf = 0;
      renderCompositeNow();
      renderOverlayNow();
    });
  }

  function requestOverlay() {
    if (overlayRaf) return;
    overlayRaf = requestAnimationFrame(() => {
      overlayRaf = 0;
      renderOverlayNow();
    });
  }

  function getHandlePoints(bx, by, bw, bh) {
    return [
      ['nw', bx, by],
      ['n', bx + bw / 2, by],
      ['ne', bx + bw, by],
      ['e', bx + bw, by + bh / 2],
      ['se', bx + bw, by + bh],
      ['s', bx + bw / 2, by + bh],
      ['sw', bx, by + bh],
      ['w', bx, by + bh / 2],
    ];
  }

  function hitTestHandle(px, py, box) {
    if (!state.rawImg || !box) return null;
    const W = state.rawImg.naturalWidth;
    const H = state.rawImg.naturalHeight;
    const tol = 10 / Math.max(0.15, state.zoom);
    const pts = getHandlePoints(box.x * W, box.y * H, box.w * W, box.h * H);
    for (const [name, hx, hy] of pts) {
      if (Math.abs(px - hx) <= tol && Math.abs(py - hy) <= tol) return name;
    }
    return null;
  }

  function getCanvasPoint(e) {
    const rect = overlayCanvas.getBoundingClientRect();
    const nx = (e.clientX - rect.left) / rect.width;
    const ny = (e.clientY - rect.top) / rect.height;
    return {
      nx: Math.max(0, Math.min(1, nx)),
      ny: Math.max(0, Math.min(1, ny)),
      px: Math.max(0, Math.min(overlayCanvas.width, nx * overlayCanvas.width)),
      py: Math.max(0, Math.min(overlayCanvas.height, ny * overlayCanvas.height)),
    };
  }

  function getCloneSourceCanvas() {
    if (state.cloneSrcMode === 'composite') {
      return compositeCanvas;
    }
    return state.rawImg;
  }

  function stampCloneSegment(x1, y1, x2, y2, offsetX, offsetY) {
    const srcImg = getCloneSourceCanvas();
    if (!srcImg) return;
    const r = state.brushSize / 2;
    const dist = Math.hypot(x2 - x1, y2 - y1);
    const step = Math.max(2, state.brushSize * 0.18);
    const steps = Math.max(1, Math.ceil(dist / step));
    for (let i = 0; i <= steps; i++) {
      const t = steps === 0 ? 0 : i / steps;
      const tx = x1 + (x2 - x1) * t;
      const ty = y1 + (y2 - y1) * t;
      const sx = tx + offsetX;
      const sy = ty + offsetY;
      paintCtx.save();
      paintCtx.beginPath();
      paintCtx.arc(tx, ty, r, 0, Math.PI * 2);
      paintCtx.clip();
      paintCtx.drawImage(srcImg, sx - r, sy - r, r * 2, r * 2, tx - r, ty - r, r * 2, r * 2);
      paintCtx.restore();
    }
    state.dirtyPaint = true;
    requestComposite();
  }

  function strokeLayerSegment(targetLayer, x1, y1, x2, y2) {
    const isAuto = targetLayer === 'auto';
    const ctx = isAuto ? autoCtx : paintCtx;
    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.lineWidth = state.brushSize;
    if (state.tool === 'eraser') {
      ctx.globalCompositeOperation = 'destination-out';
      ctx.strokeStyle = 'rgba(0,0,0,1)';
    } else {
      ctx.globalCompositeOperation = 'source-over';
      ctx.strokeStyle = state.brushColor;
    }
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.stroke();
    ctx.restore();
    if (isAuto) state.dirtyAuto = true;
    else state.dirtyPaint = true;
    requestComposite();
  }

  function beginLayerStrokeUndo(layerName, px, py) {
    const srcCanvas = layerName === 'auto' ? state.autoCanvas : state.paintCanvas;
    strokeBackupCtx.clearRect(0, 0, strokeBackupCanvas.width, strokeBackupCanvas.height);
    strokeBackupCtx.drawImage(srcCanvas, 0, 0);
    const pad = Math.ceil(state.brushSize / 2) + 4;
    return {
      layerName,
      minX: Math.max(0, Math.floor(px - pad)),
      minY: Math.max(0, Math.floor(py - pad)),
      maxX: Math.min(srcCanvas.width, Math.ceil(px + pad)),
      maxY: Math.min(srcCanvas.height, Math.ceil(py + pad)),
    };
  }

  function expandStrokeDirtyRect(rec, px, py) {
    if (!rec) return;
    const pad = Math.ceil(state.brushSize / 2) + 4;
    rec.minX = Math.max(0, Math.min(rec.minX, Math.floor(px - pad)));
    rec.minY = Math.max(0, Math.min(rec.minY, Math.floor(py - pad)));
    rec.maxX = Math.min(strokeBackupCanvas.width, Math.max(rec.maxX, Math.ceil(px + pad)));
    rec.maxY = Math.min(strokeBackupCanvas.height, Math.max(rec.maxY, Math.ceil(py + pad)));
  }

  function finishLayerStrokeUndo(rec, label) {
    if (!rec) return;
    const w = rec.maxX - rec.minX;
    const h = rec.maxY - rec.minY;
    if (w <= 0 || h <= 0) return;
    const targetCtx = rec.layerName === 'auto' ? autoCtx : paintCtx;
    const before = strokeBackupCtx.getImageData(rec.minX, rec.minY, w, h);
    const after = targetCtx.getImageData(rec.minX, rec.minY, w, h);
    history.push({
      type: 'layer',
      layer: rec.layerName,
      rect: { x: rec.minX, y: rec.minY, w, h },
      before,
      after,
      label,
    });
  }

  function sampleColorAt(px, py) {
    if (!state.rawImg) return '#ffffff';
    const x = Math.max(0, Math.min(compositeCanvas.width - 1, Math.floor(px)));
    const y = Math.max(0, Math.min(compositeCanvas.height - 1, Math.floor(py)));
    const data = compCtx.getImageData(x, y, 1, 1).data;
    const hex = '#' + [data[0], data[1], data[2]].map((v) => v.toString(16).padStart(2, '0')).join('');
    return hex;
  }

  /**
   * 轮廓/掩码感知的安全填白：
   * - 若已有文字像素掩码，只填充框内掩码文字区域，绝不破坏黑色圆角气泡框线
   * - 若无掩码，按气泡真实形状（shape.polygon → shape.profile，最后才回退 88% 椭圆）
   *   在内部仅对深色文字墨迹填充背景色，角部文字也能填满
   */
  function smartCleanBoxes(targetBoxes) {
    const page = currentPage();
    if (!page || !state.rawImg || !targetBoxes?.length) return 0;
    const W = state.rawImg.naturalWidth;
    const H = state.rawImg.naturalHeight;

    strokeBackupCtx.clearRect(0, 0, W, H);
    strokeBackupCtx.drawImage(state.paintCanvas, 0, 0);

    const rawOff = document.createElement('canvas');
    rawOff.width = W;
    rawOff.height = H;
    const rawCtx = rawOff.getContext('2d', { willReadFrequently: true });
    rawCtx.drawImage(state.rawImg, 0, 0);

    let minX = W, minY = H, maxX = 0, maxY = 0;
    let cleaned = 0;

    for (const box of targetBoxes) {
      const bx = Math.max(0, Math.floor(box.x * W));
      const by = Math.max(0, Math.floor(box.y * H));
      const bw = Math.min(W - bx, Math.ceil(box.w * W));
      const bh = Math.min(H - by, Math.ceil(box.h * H));
      if (bw < 6 || bh < 6) continue;

      const rawData = rawCtx.getImageData(bx, by, bw, bh).data;
      const maskData = maskCtx.getImageData(bx, by, bw, bh).data;

      // 采样框内缩进 12% 的亮背景像素求中位颜色
      const rs = [], gs = [], bs = [];
      const ix0 = Math.floor(bw * 0.12), ix1 = Math.ceil(bw * 0.88);
      const iy0 = Math.floor(bh * 0.12), iy1 = Math.ceil(bh * 0.88);
      for (let y = iy0; y < iy1; y += 2) {
        for (let x = ix0; x < ix1; x += 2) {
          const idx = (y * bw + x) * 4;
          if (maskData[idx + 3] > 30) continue;
          const luma = rawData[idx] * 0.299 + rawData[idx + 1] * 0.587 + rawData[idx + 2] * 0.114;
          if (luma > 180) {
            rs.push(rawData[idx]);
            gs.push(rawData[idx + 1]);
            bs.push(rawData[idx + 2]);
          }
        }
      }
      const med = (arr) => (arr.length ? arr.sort((a, b) => a - b)[Math.floor(arr.length / 2)] : 255);
      const fr = med(rs), fg = med(gs), fb = med(bs);

      let hasMask = false;
      for (let i = 3; i < maskData.length; i += 4) {
        if (maskData[i] > 30) { hasMask = true; break; }
      }

      const paintPatch = paintCtx.getImageData(bx, by, bw, bh);
      const pd = paintPatch.data;
      const interior = hasMask ? null : buildBoxInteriorMask(box, { x: bx, y: by, w: bw, h: bh }, { W, H }).mask;

      for (let y = 0; y < bh; y++) {
        for (let x = 0; x < bw; x++) {
          const idx = (y * bw + x) * 4;
          let hit = false;
          if (hasMask) {
            if (maskData[idx + 3] > 30) hit = true;
          } else if (interior[y * bw + x]) {
            const luma = rawData[idx] * 0.299 + rawData[idx + 1] * 0.587 + rawData[idx + 2] * 0.114;
            if (luma < 175) hit = true;
          }
          if (hit) {
            pd[idx] = fr;
            pd[idx + 1] = fg;
            pd[idx + 2] = fb;
            pd[idx + 3] = 255;
          }
        }
      }
      paintCtx.putImageData(paintPatch, bx, by);
      minX = Math.min(minX, bx);
      minY = Math.min(minY, by);
      maxX = Math.max(maxX, bx + bw);
      maxY = Math.max(maxY, by + bh);
      cleaned++;
    }

    if (cleaned > 0 && maxX > minX && maxY > minY) {
      const w = maxX - minX, h = maxY - minY;
      history.push({
        type: 'layer',
        layer: 'paint',
        rect: { x: minX, y: minY, w, h },
        before: strokeBackupCtx.getImageData(minX, minY, w, h),
        after: paintCtx.getImageData(minX, minY, w, h),
        label: '安全填白',
      });
      state.dirtyPaint = true;
      requestComposite();
      callbacks.onMutate?.();
    }
    return cleaned;
  }

  function updateCursor(pt) {
    if (spaceDown || panState || state.tool === 'hand') {
      overlayCanvas.style.cursor = panState ? 'grabbing' : 'grab';
      return;
    }
    if (state.tool === 'select') {
      const sel = currentBox();
      if (sel) {
        const h = hitTestHandle(pt.px, pt.py, sel);
        if (h) {
          overlayCanvas.style.cursor = HANDLE_CURSORS[h];
          return;
        }
      }
      const page = currentPage();
      const boxes = page?.boxes || [];
      let hover = null;
      for (let i = boxes.length - 1; i >= 0; i--) {
        const b = boxes[i];
        if (pt.nx >= b.x && pt.nx <= b.x + b.w && pt.ny >= b.y && pt.ny <= b.y + b.h) {
          hover = b.id;
          break;
        }
      }
      if (state.hoverBoxId !== hover) {
        state.hoverBoxId = hover;
        requestOverlay();
      }
      overlayCanvas.style.cursor = hover ? 'move' : 'grab';
      return;
    }
    if (['brush', 'clone', 'eraser'].includes(state.tool)) {
      overlayCanvas.style.cursor = 'none';
      return;
    }
    overlayCanvas.style.cursor = 'crosshair';
  }

  // ---------- Pointer & Wheel Bindings ----------
  viewport.addEventListener('wheel', (e) => {
    if (!state.rawImg) return;
    e.preventDefault();
    if (e.ctrlKey || e.metaKey) {
      const factor = e.deltaY < 0 ? 1.12 : 1 / 1.12;
      zoomAtClientPoint(e.clientX, e.clientY, state.zoom * factor);
    } else if (e.shiftKey) {
      state.panX -= e.deltaY || e.deltaX;
      applyTransform();
    } else {
      state.panX -= e.deltaX;
      state.panY -= e.deltaY;
      applyTransform();
    }
  }, { passive: false });

  viewport.addEventListener('pointerdown', (e) => {
    if (!state.rawImg) return;
    const handDrag = e.button === 1 || (e.button === 0 && (spaceDown || state.tool === 'hand'));
    // 选择工具：从画布外的空白区按下同样可以直接抓取平移
    const selectBgDrag = e.button === 0 && !spaceDown && state.tool === 'select' && e.target === viewport;
    if (handDrag || selectBgDrag) {
      e.preventDefault();
      panState = { x: e.clientX, y: e.clientY, panX: state.panX, panY: state.panY };
      viewport.classList.add('panning');
      return;
    }
  }, true);

  window.addEventListener('pointermove', (e) => {
    if (!panState) return;
    const dx = e.clientX - panState.x;
    const dy = e.clientY - panState.y;
    // 选择工具空白处按下：移动超过阈值才算拖动平移，否则松手按“空白单击取消选中”处理
    if (panState.selectDrag && !panState.moved) {
      if (Math.hypot(dx, dy) < 3) return;
      panState.moved = true;
      viewport.classList.add('panning');
    }
    state.panX = panState.panX + dx;
    state.panY = panState.panY + dy;
    applyTransform();
  });

  window.addEventListener('pointerup', () => {
    if (!panState) return;
    const wasClick = panState.selectDrag && !panState.moved;
    panState = null;
    viewport.classList.remove('panning');
    if (wasClick) {
      state.selectedBoxId = null;
      requestOverlay();
      callbacks.onBoxSelected?.(null);
    }
    if (pointerImgPt) updateCursor(pointerImgPt);
  });

  overlayCanvas.addEventListener('pointerdown', (e) => {
    const page = currentPage();
    if (!page || !state.rawImg) return;
    if (e.button !== 0 || spaceDown || state.tool === 'hand') return;

    overlayCanvas.setPointerCapture(e.pointerId);
    const pt = getCanvasPoint(e);
    pointerImgPt = pt;

    if (state.tool === 'clone') {
      if (e.altKey || state.clonePicking || !state.cloneSource) {
        state.cloneSource = { x: pt.px, y: pt.py };
        state.clonePicking = false;
        callbacks.onCloneSampled?.(pt);
        requestOverlay();
        return;
      }
      const rec = beginLayerStrokeUndo('paint', pt.px, pt.py);
      dragState = {
        type: 'clone',
        offsetX: state.cloneSource.x - pt.px,
        offsetY: state.cloneSource.y - pt.py,
        lastX: pt.px,
        lastY: pt.py,
        undoRec: rec,
      };
      stampCloneSegment(pt.px, pt.py, pt.px, pt.py, dragState.offsetX, dragState.offsetY);
      return;
    }

    if (state.tool === 'brush') {
      if (e.altKey) {
        const hex = sampleColorAt(pt.px, pt.py);
        state.brushColor = hex;
        callbacks.onColorPicked?.(hex);
        return;
      }
      const rec = beginLayerStrokeUndo('paint', pt.px, pt.py);
      dragState = { type: 'brush', layer: 'paint', lastX: pt.px, lastY: pt.py, undoRec: rec };
      strokeLayerSegment('paint', pt.px, pt.py, pt.px, pt.py);
      return;
    }

    if (state.tool === 'eraser') {
      const layer = state.eraseTarget === 'auto' ? 'auto' : 'paint';
      const rec = beginLayerStrokeUndo(layer, pt.px, pt.py);
      dragState = { type: 'eraser', layer, lastX: pt.px, lastY: pt.py, undoRec: rec };
      strokeLayerSegment(layer, pt.px, pt.py, pt.px, pt.py);
      return;
    }

    if (state.tool === 'draw') {
      const beforeBoxes = cloneBoxes(page.boxes);
      const id = `b_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`;
      const newBox = {
        id,
        order: page.boxes.length + 1,
        x: pt.nx,
        y: pt.ny,
        w: 0.005,
        h: 0.005,
        originalText: '',
        translatedText: '',
        status: 'pending',
        preset: 'dialogue',
        writingMode: 'vertical',
        fontSize: 22,
        strokeWidth: 3,
        rotation: 0,
      };
      page.boxes.push(newBox);
      state.selectedBoxId = id;
      dragState = { type: 'draw', box: newBox, startX: pt.nx, startY: pt.ny, beforeBoxes };
      requestOverlay();
      return;
    }

    if (state.tool === 'region-undo') {
      dragState = { type: 'region-undo', startNx: pt.nx, startNy: pt.ny };
      regionDraft = { x: pt.nx, y: pt.ny, w: 0, h: 0 };
      requestOverlay();
      return;
    }

    // select tool: check selected box handles first
    const sel = currentBox();
    if (sel) {
      const handle = hitTestHandle(pt.px, pt.py, sel);
      if (handle) {
        dragState = {
          type: 'resize',
          handle,
          box: sel,
          orig: { x: sel.x, y: sel.y, w: sel.w, h: sel.h },
          startNx: pt.nx,
          startNy: pt.ny,
          beforeBoxes: cloneBoxes(page.boxes),
        };
        return;
      }
    }

    const boxes = page.boxes || [];
    for (let i = boxes.length - 1; i >= 0; i--) {
      const b = boxes[i];
      if (pt.nx >= b.x && pt.nx <= b.x + b.w && pt.ny >= b.y && pt.ny <= b.y + b.h) {
        state.selectedBoxId = b.id;
        dragState = {
          type: 'move',
          box: b,
          offsetX: pt.nx - b.x,
          offsetY: pt.ny - b.y,
          beforeBoxes: cloneBoxes(page.boxes),
          moved: false,
        };
        requestOverlay();
        callbacks.onBoxSelected?.(b.id, { scrollCard: true });
        return;
      }
    }

    // 选择工具点在空白处：先进入待平移状态；松手时若没有拖动则按单击空白取消选中
    panState = {
      x: e.clientX,
      y: e.clientY,
      panX: state.panX,
      panY: state.panY,
      selectDrag: true,
      moved: false,
    };
  });

  overlayCanvas.addEventListener('pointermove', (e) => {
    if (!state.rawImg) return;
    const pt = getCanvasPoint(e);
    pointerImgPt = pt;
    hudCoord.textContent = `${Math.round(pt.px)}, ${Math.round(pt.py)}`;

    if (!dragState) {
      updateCursor(pt);
      if (['brush', 'clone', 'eraser'].includes(state.tool)) requestOverlay();
      return;
    }

    const d = dragState;
    if (d.type === 'clone') {
      expandStrokeDirtyRect(d.undoRec, pt.px, pt.py);
      stampCloneSegment(d.lastX, d.lastY, pt.px, pt.py, d.offsetX, d.offsetY);
      d.lastX = pt.px;
      d.lastY = pt.py;
    } else if (d.type === 'brush' || d.type === 'eraser') {
      expandStrokeDirtyRect(d.undoRec, pt.px, pt.py);
      strokeLayerSegment(d.layer, d.lastX, d.lastY, pt.px, pt.py);
      d.lastX = pt.px;
      d.lastY = pt.py;
    } else if (d.type === 'region-undo') {
      regionDraft = normalizeRegion(d.startNx, d.startNy, pt.nx, pt.ny);
      requestOverlay();
    } else if (d.type === 'move') {
      d.moved = true;
      d.box.x = Math.max(0, Math.min(1 - d.box.w, Number((pt.nx - d.offsetX).toFixed(4))));
      d.box.y = Math.max(0, Math.min(1 - d.box.h, Number((pt.ny - d.offsetY).toFixed(4))));
      requestComposite();
    } else if (d.type === 'resize') {
      d.moved = true;
      const dx = pt.nx - d.startNx;
      const dy = pt.ny - d.startNy;
      let { x, y, w, h } = d.orig;
      const minS = 0.015;
      if (d.handle.includes('e')) w = Math.max(minS, Math.min(1 - x, w + dx));
      if (d.handle.includes('s')) h = Math.max(minS, Math.min(1 - y, h + dy));
      if (d.handle.includes('w')) {
        const nx = Math.max(0, Math.min(x + w - minS, x + dx));
        w = x + w - nx;
        x = nx;
      }
      if (d.handle.includes('n')) {
        const ny = Math.max(0, Math.min(y + h - minS, y + dy));
        h = y + h - ny;
        y = ny;
      }
      d.box.x = Number(x.toFixed(4));
      d.box.y = Number(y.toFixed(4));
      d.box.w = Number(w.toFixed(4));
      d.box.h = Number(h.toFixed(4));
      requestComposite();
    } else if (d.type === 'draw') {
      d.box.x = Number(Math.min(d.startX, pt.nx).toFixed(4));
      d.box.y = Number(Math.min(d.startY, pt.ny).toFixed(4));
      d.box.w = Number(Math.max(0.005, Math.abs(pt.nx - d.startX)).toFixed(4));
      d.box.h = Number(Math.max(0.005, Math.abs(pt.ny - d.startY)).toFixed(4));
      const realW = d.box.w * state.rawImg.naturalWidth;
      const realH = d.box.h * state.rawImg.naturalHeight;
      d.box.writingMode = realW <= realH * 1.35 ? 'vertical' : 'horizontal';
      requestOverlay();
    }
  });

  overlayCanvas.addEventListener('pointerup', async () => {
    if (!dragState) return;
    const d = dragState;
    dragState = null;
    const page = currentPage();

    if (d.type === 'region-undo') {
      const region = regionDraft;
      regionDraft = null;
      const W = state.rawImg?.naturalWidth || 0;
      const H = state.rawImg?.naturalHeight || 0;
      requestOverlay();
      if (!region || region.w * W < 4 || region.h * H < 4) {
        callbacks.onRegionUndoCancel?.();
        return;
      }
      callbacks.onRegionUndoSelect?.(region);
      return;
    }

    if (d.type === 'draw') {
      const realW = d.box.w * state.rawImg.naturalWidth;
      const realH = d.box.h * state.rawImg.naturalHeight;
      if (realW < 10 || realH < 10) {
        if (page) page.boxes = page.boxes.filter((b) => b.id !== d.box.id);
        state.selectedBoxId = null;
        requestOverlay();
        return;
      }
      history.push({ type: 'boxes', before: d.beforeBoxes, after: cloneBoxes(page.boxes), label: '手动画框' });
      callbacks.onBoxesChanged?.();
      callbacks.onBoxSelected?.(d.box.id, { scrollCard: true });
      callbacks.onMutate?.();
      return;
    }

    if ((d.type === 'move' || d.type === 'resize') && d.moved && page) {
      history.push({ type: 'boxes', before: d.beforeBoxes, after: cloneBoxes(page.boxes), label: d.type === 'move' ? '移动气泡' : '缩放气泡' });
      callbacks.onBoxSelected?.(d.box.id);
      callbacks.onMutate?.();
      return;
    }

    if (['brush', 'eraser', 'clone'].includes(d.type)) {
      finishLayerStrokeUndo(d.undoRec, d.type === 'clone' ? '仿制图章' : d.type === 'eraser' ? '橡皮擦' : '笔刷');
      callbacks.onMutate?.();
    }
  });

  overlayCanvas.addEventListener('pointerleave', () => {
    pointerImgPt = null;
    state.hoverBoxId = null;
    requestOverlay();
  });

  overlayCanvas.addEventListener('dblclick', (e) => {
    if (state.tool !== 'select' || !currentPage()) return;
    const pt = getCanvasPoint(e);
    const boxes = currentPage().boxes || [];
    for (let i = boxes.length - 1; i >= 0; i--) {
      const b = boxes[i];
      if (pt.nx >= b.x && pt.nx <= b.x + b.w && pt.ny >= b.y && pt.ny <= b.y + b.h) {
        callbacks.onBoxDoubleClick?.(b.id);
        return;
      }
    }
  });

  function setSpacePanning(active) {
    spaceDown = active;
    if (active) viewport.classList.add('panning');
    else if (!panState) viewport.classList.remove('panning');
    if (pointerImgPt) updateCursor(pointerImgPt);
  }

  function setComparingRaw(active) {
    state.comparingRaw = active;
    rawPeekPill.classList.toggle('hidden', !active);
    requestComposite();
  }

  async function loadPageImages(page, opts = {}) {
    const prevView = state.rawImg
      ? {
          zoom: state.zoom,
          panX: state.panX,
          panY: state.panY,
          width: state.rawImg.naturalWidth,
          height: state.rawImg.naturalHeight,
        }
      : null;
    const rawUrl = `/api/projects/${state.project.id}/files/raw/${encodeURIComponent(page.rawFile)}?t=${Date.now()}`;
    const img = await loadImage(rawUrl);
    state.rawImg = img;
    regionDraft = null;
    if (regionFlashTimer) {
      clearTimeout(regionFlashTimer);
      regionFlashTimer = 0;
    }
    regionFlash = null;
    for (const [cv, c] of [
      [state.autoCanvas, autoCtx],
      [state.paintCanvas, paintCtx],
      [state.maskCanvas, maskCtx],
    ]) {
      cv.width = img.naturalWidth;
      cv.height = img.naturalHeight;
      c.clearRect(0, 0, cv.width, cv.height);
    }
    await Promise.all([
      loadLayerIfExists(page.autoInpaintFile, 'auto', autoCtx),
      loadLayerIfExists(page.paintFile, 'paint', paintCtx),
      loadLayerIfExists(page.maskFile, 'mask', maskCtx),
    ]);
    syncViewportSize();
    if (!opts.resetZoom && prevView) inheritView(prevView);
    else fitZoom();
    renderCompositeNow();
    renderOverlayNow();
  }

  async function loadLayerIfExists(filename, folder, targetCtx) {
    if (!filename || !state.project) return;
    try {
      const url = `/api/projects/${state.project.id}/files/${folder}/${encodeURIComponent(filename)}?t=${Date.now()}`;
      const img = await loadImage(url);
      targetCtx.drawImage(img, 0, 0);
    } catch {
      // 忽略尚未生成的图层
    }
  }

  function applyHistoryEntry(entry, dir, opts = {}) {
    const page = currentPage();
    if (!page) return;
    if (entry.type === 'batch') {
      // 复合记录（如「智能框选撤回」）：undo 逆序还原子记录，redo 正序重放
      const list = Array.isArray(entry.entries) ? entry.entries : [];
      const seq = dir === 'undo' ? [...list].reverse() : list;
      for (const child of seq) applyHistoryEntry(child, dir, {});
      return;
    }
    if (entry.type === 'boxes') {
      // 框级记录（含「撤回此框」补生成的记录）只影响它自己的那个气泡
      const scopedBoxId = opts.boxId
        || (entry.scope?.type === 'box' ? entry.scope.boxId : null);
      if (scopedBoxId) {
        const diff = entry.boxDiff?.[String(scopedBoxId)];
        if (!diff) return;
        applySingleBox(page, String(scopedBoxId), dir === 'undo' ? diff.before : diff.after);
      } else {
        page.boxes = cloneBoxes(dir === 'undo' ? entry.before : entry.after);
      }
      if (state.selectedBoxId && !page.boxes.some((b) => b.id === state.selectedBoxId)) {
        state.selectedBoxId = null;
      }
      requestComposite();
      callbacks.onBoxesChanged?.();
      callbacks.onMutate?.();
    } else if (entry.type === 'layer') {
      const ctx = entry.layer === 'auto' ? autoCtx : paintCtx;
      const imgData = dir === 'undo' ? entry.before : entry.after;
      ctx.putImageData(imgData, entry.rect.x, entry.rect.y);
      if (entry.layer === 'auto') state.dirtyAuto = true;
      else state.dirtyPaint = true;
      requestComposite();
      callbacks.onMutate?.();
    }
  }

  /** 单框撤回：把某一个气泡换回它自己的旧状态（不存在则删除，存在则按序号插回）。 */
  function applySingleBox(page, boxId, target) {
    const idx = page.boxes.findIndex((b) => String(b.id) === boxId);
    if (!target) {
      if (idx >= 0) page.boxes.splice(idx, 1);
    } else if (idx >= 0) {
      page.boxes[idx] = cloneBox(target);
    } else {
      page.boxes.push(cloneBox(target));
      page.boxes.sort((a, b) => (a.order || 0) - (b.order || 0));
    }
    page.boxes.forEach((b, i) => { b.order = i + 1; });
  }

  /** 框选撤回完成后，高亮被命中的对象与选区一小段时间。 */
  function flashRegionUndo(boxIds, region, ms = 1600) {
    regionFlash = { boxIds: (boxIds || []).map(String), region };
    if (regionFlashTimer) clearTimeout(regionFlashTimer);
    regionFlashTimer = setTimeout(() => {
      regionFlash = null;
      regionFlashTimer = 0;
      requestOverlay();
    }, ms);
    requestOverlay();
  }

  return {
    fitZoom,
    webReadingZoom,
    setZoomAtCenter,
    centerOnBox,
    requestComposite,
    requestOverlay,
    renderCompositeNow,
    loadPageImages,
    loadLayerIfExists,
    smartCleanBoxes,
    setSpacePanning,
    setComparingRaw,
    applyHistoryEntry,
    flashRegionUndo,
  };
}
