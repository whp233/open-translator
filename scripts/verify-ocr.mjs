import { readFile } from 'node:fs/promises';
import { basename } from 'node:path';
import { runDeepSeekOcr } from '../src/ocr/deepseek-ocr.js';

const imagePath = process.argv[2];
if (!imagePath) {
  console.error('用法: DEEPSEEK_API_KEY=sk-xxx npm run verify-ocr -- <漫画图片路径>');
  process.exit(1);
}

const apiKey = process.env.DEEPSEEK_API_KEY;
if (!apiKey) {
  console.error('请先设置环境变量 DEEPSEEK_API_KEY');
  process.exit(1);
}

const buffer = await readFile(imagePath);
const filename = basename(imagePath);

for (const purpose of ['text_recognition', 'rich_layout_recognition']) {
  console.log(`\n========== 测试模式: ${purpose} ==========`);
  const t0 = Date.now();
  try {
    const result = await runDeepSeekOcr({ buffer, filename, apiKey, purpose });
    const ms = Date.now() - t0;
    console.log(`耗时: ${ms}ms | 页数: ${result.pageCount} | 结束原因: ${result.finishReason} | 解析框数: ${result.boxes.length}`);
    console.log('--- 原始输出片段 ---');
    console.log(result.rawText.slice(0, 600));
    console.log('--- 解析后的阅读顺序气泡框 ---');
    for (const b of result.boxes) {
      console.log(`#${b.order} [${b.writingMode}] (${b.x}, ${b.y}, ${b.w}x${b.h}) => ${b.originalText}`);
    }
  } catch (err) {
    console.error(`失败: ${err.message}`);
  }
}
