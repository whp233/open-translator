import { runDeepSeekOcr } from './deepseek-ocr.js';

/**
 * 统一 OCR 入口。
 *
 * 2026-12-12 用户拍板：**OCR 固定走 DeepSeek 云端视觉模型**，不再引入本地 OCR /
 * 其他 OCR 实现（本地那套在这台 4GB 机器上速度与精度都不稳定）。
 * 因此这里显式忽略调用方传入的 provider，只走 deepseek，避免任何分支把请求转走。
 */
export async function executeOcr(providerName, params) {
  if (providerName && providerName !== 'deepseek') {
    console.warn(`[OCR] 已忽略 provider="${providerName}"：本版本固定 DeepSeek 云端 OCR`);
  }
  return runDeepSeekOcr(params);
}
