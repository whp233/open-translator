import { runDeepSeekOcr } from './deepseek-ocr.js';

/**
 * 统一 OCR Provider 分发器。
 * MVP 阶段内置 DeepSeek 云端 OCR，后续可直接在此注册手机 Termux 本地 ONNX Worker。
 */
export async function executeOcr(providerName, params) {
  switch (providerName || 'deepseek') {
    case 'deepseek':
      return runDeepSeekOcr(params);
    default:
      throw new Error(`未知的 OCR Provider: ${providerName}`);
  }
}
