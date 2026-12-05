// 直连 worker 测试 /detect：合成测试页 → CTD 检测落框
const fs = await import('node:fs/promises');
const buf = await fs.readFile('C:/Users/whp18/dev/open-translator/test-page.jpg');
const body = JSON.stringify({
  imageBase64: 'data:image/jpeg;base64,' + buf.toString('base64'),
  confThreshold: 0.4,
  maskDilate: 5,
  denoiseScreentone: true,
});
const t0 = Date.now();
const res = await fetch('http://127.0.0.1:8765/detect', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body,
});
const data = await res.json();
if (!res.ok || data.error) {
  console.log(`HTTP ${res.status} ERROR: ${data.error}`);
  process.exit(1);
}
console.log(`HTTP ${res.status}, total ${(Date.now() - t0) / 1000}s (worker 内部 ${data.elapsedMs}ms)`);
console.log(`engine: ${data.engine}, boxes: ${data.boxes.length}, maskDataUrl: ${(data.maskDataUrl || '').length} chars`);
for (const b of data.boxes) {
  const x = Math.round(b.x * 1200), y = Math.round(b.y * 1700);
  const w = Math.round(b.w * 1200), h = Math.round(b.h * 1700);
  console.log(`  #${b.order} [${b.writingMode}] (${x},${y}) ${w}x${h}  conf:${b.confidence}`);
}
