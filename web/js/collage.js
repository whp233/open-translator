/**
 * 视觉节点离线时的客户端兜底：构建白底编号拼图（Contact Sheet）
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
    c.drawImage(rawImg, item.sx, item.sy, item.sw, item.sh, sidePad, curY + headerH, item.dw, item.dh);
    curY += headerH + item.dh + gapY;
  }

  return {
    dataUrl: canvas.toDataURL('image/png'),
    boxIds: crops.map((c) => c.id),
    boxOrders: crops.map((c) => c.order),
  };
}
