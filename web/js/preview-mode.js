/**
 * 漫画成品预览模式纯函数配置与几何计算（无 DOM 依赖，便于 node --test）。
 * 支持两种阅读预设：
 * - phone：手机阅读模式（窄列竖滑，模拟移动端阅读字号与标点清晰度）
 * - web：漫画网页阅读模式（桌面网页阅读宽度与比例）
 * 所有尺寸均按视口自适应，不写死 1600×900。
 */
export const PREVIEW_MODES = {
  phone: {
    id: 'phone',
    label: '手机阅读',
    description: '模拟手机窄屏竖滑阅读，检查小字号与标点清晰度',
    maxWidthPx: 430,
    widthRatio: 0.92,
    chromePadX: 24,
    chromePadY: 88,
  },
  web: {
    id: 'web',
    label: '漫画网页阅读',
    description: '模拟桌面漫画网页阅读器比例，舒适审阅整页观感',
    maxWidthPx: 1040,
    widthRatio: 0.92,
    chromePadX: 48,
    chromePadY: 96,
  },
};

export function resolvePreviewMode(mode) {
  return mode === 'phone' ? 'phone' : 'web';
}

export function stepPreviewIndex(currentIndex, delta, total) {
  if (!Number.isFinite(total) || total <= 0) return -1;
  const idx = Number.isFinite(currentIndex) ? currentIndex : 0;
  return (idx + delta + total) % total;
}

/**
 * 根据当前视口尺寸、阅读模式、以及适配策略（width / height）计算预览画布显示尺寸。
 */
export function computePreviewStageMetrics({
  viewportWidth,
  viewportHeight,
  imageWidth,
  imageHeight,
  mode = 'web',
  fit = 'auto',
} = {}) {
  const vw = Math.max(320, Number(viewportWidth) || 1280);
  const vh = Math.max(320, Number(viewportHeight) || 720);
  const iw = Math.max(1, Number(imageWidth) || 900);
  const ih = Math.max(1, Number(imageHeight) || 1300);
  const preset = PREVIEW_MODES[resolvePreviewMode(mode)];

  const availW = Math.max(200, vw - preset.chromePadX);
  const availH = Math.max(200, vh - preset.chromePadY);
  const targetW = Math.min(preset.maxWidthPx, availW * preset.widthRatio);

  if (fit === 'height') {
    const scaleByH = availH / ih;
    const w = Math.min(targetW, iw * scaleByH);
    const h = w * (ih / iw);
    return {
      mode: preset.id,
      fit: 'height',
      displayWidth: Math.round(w),
      displayHeight: Math.round(h),
      scale: Number((w / iw).toFixed(4)),
      scrollable: h > availH + 1,
    };
  }

  // auto / width：按阅读栏宽自适应，长页自然允许垂直滚动
  const displayWidth = Math.round(targetW);
  const displayHeight = Math.round(displayWidth * (ih / iw));
  return {
    mode: preset.id,
    fit: fit === 'width' ? 'width' : 'auto',
    displayWidth,
    displayHeight,
    scale: Number((displayWidth / iw).toFixed(4)),
    scrollable: displayHeight > availH + 1,
  };
}
