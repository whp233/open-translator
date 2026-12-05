// 直连 worker 测试 /inpaint：用 detect 返回的掩码 + 框做分级修补
const fs = await import('node:fs/promises');
const buf = await fs.readFile('C:/Users/whp18/dev/open-translator/test-page.jpg');
const b64 = 'data:image/jpeg;base64,' + buf.toString('base64');

// 1. detect 拿掩码和框
let res = await fetch('http://127.0.0.1:8765/detect', {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ imageBase64: b64, confThreshold: 0.4, maskDilate: 5, denoiseScreentone: true }),
});
const det = await res.json();
if (!res.ok) { console.log('detect error:', det.error); process.exit(1); }
console.log(`detect: ${det.boxes.length} boxes, ${det.elapsedMs}ms`);

// 2. inpaint
const t0 = Date.now();
res = await fetch('http://127.0.0.1:8765/inpaint', {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({
    imageBase64: b64,
    maskBase64: det.maskDataUrl,
    boxes: det.boxes.map(({ x, y, w, h }) => ({ x, y, w, h })),
    padPx: 96, dilatePx: 4,
  }),
});
const inp = await res.json();
if (!res.ok) { console.log('inpaint error:', inp.error); process.exit(1); }
console.log(`inpaint: ${(Date.now() - t0) / 1000}s total`);
console.log('stats:', JSON.stringify(inp.stats));
// 3. 保存修补层看效果
await fs.writeFile('C:/Users/whp18/dev/open-translator/worker/test-repair.png',
  Buffer.from(inp.inpaintDataUrl.split(',')[1], 'base64'));
console.log('repair layer saved: worker/test-repair.png');
