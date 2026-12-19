// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 服务商预设与模型预设，原样搬自旧页 src/features/settings/ai/panel.tsx。
 * 服务商名字是品牌名，不进字典，跟旧页一样按语言取。
 */
import type { AiProvider } from "./api"

export interface ProviderOption {
  value: AiProvider
  labelZh: string
  labelEn: string
  /** Base URL 输入框的 placeholder，后端 providerBaseUrl 的默认端点主机 */
  hint: string
}

export const PROVIDER_OPTIONS: ProviderOption[] = [
  { value: "DOUBAO", labelZh: "豆包 (字节跳动)", labelEn: "Doubao (ByteDance)", hint: "ark.cn-beijing.volces.com" },
  { value: "QWEN", labelZh: "通义千问 (阿里云)", labelEn: "Qwen (Alibaba Cloud)", hint: "dashscope.aliyuncs.com" },
  { value: "ZHIPU", labelZh: "智谱 ChatGLM", labelEn: "Zhipu ChatGLM", hint: "open.bigmodel.cn" },
  { value: "DEEPSEEK", labelZh: "DeepSeek", labelEn: "DeepSeek", hint: "api.deepseek.com" },
  { value: "BAICHUAN", labelZh: "百川智能", labelEn: "Baichuan", hint: "api.baichuan-ai.com" },
  { value: "MINIMAX", labelZh: "MiniMax", labelEn: "MiniMax", hint: "api.minimax.chat" },
  { value: "MOONSHOT", labelZh: "Moonshot (月之暗面)", labelEn: "Moonshot", hint: "api.moonshot.cn" },
  { value: "SPARK", labelZh: "讯飞星火", labelEn: "iFlytek Spark", hint: "spark-api-open.xf-yun.com" },
  { value: "HUNYUAN", labelZh: "腾讯混元", labelEn: "Tencent Hunyuan", hint: "hunyuan.tencentcloudapi.com" },
  { value: "OPENAI", labelZh: "OpenAI", labelEn: "OpenAI", hint: "api.openai.com" },
  { value: "ANTHROPIC", labelZh: "Anthropic (Claude)", labelEn: "Anthropic (Claude)", hint: "api.anthropic.com" },
  { value: "AZURE_OPENAI", labelZh: "Azure OpenAI", labelEn: "Azure OpenAI", hint: "" },
  { value: "CUSTOM", labelZh: "自定义 (OpenAI 兼容)", labelEn: "Custom (OpenAI Compatible)", hint: "" },
]

export function providerLabel(provider: string, language: "zh" | "en"): string {
  const option = PROVIDER_OPTIONS.find((o) => o.value === provider)
  if (!option) return provider
  return language === "zh" ? option.labelZh : option.labelEn
}

// 豆包使用接入点 ID（ep-xxx）作为 model，不使用预设
export const MODEL_PRESETS: Record<AiProvider, string[]> = {
  DOUBAO: [],
  QWEN: ["qwen-max", "qwen-plus", "qwen-turbo", "qwen-long"],
  ZHIPU: ["glm-4-plus", "glm-4", "glm-4-flash", "glm-3-turbo"],
  DEEPSEEK: ["deepseek-chat", "deepseek-reasoner"],
  BAICHUAN: ["Baichuan4", "Baichuan3-Turbo", "Baichuan2-Turbo"],
  MINIMAX: ["abab6.5s-chat", "abab5.5-chat"],
  MOONSHOT: ["moonshot-v1-128k", "moonshot-v1-32k", "moonshot-v1-8k"],
  SPARK: ["spark-max", "spark-pro", "spark-lite"],
  HUNYUAN: ["hunyuan-pro", "hunyuan-standard", "hunyuan-lite"],
  OPENAI: ["gpt-4o", "gpt-4o-mini", "gpt-4-turbo", "gpt-3.5-turbo"],
  ANTHROPIC: [
    "claude-sonnet-4-20250514",
    "claude-haiku-4-20250414",
    "claude-opus-4-20250514",
  ],
  AZURE_OPENAI: ["gpt-4o", "gpt-4-turbo"],
  CUSTOM: [],
}

export const DEFAULT_FORM = {
  provider: "DOUBAO" as AiProvider,
  model: "doubao-pro-32k",
  maxTokens: 4096,
  temperature: 0.7,
  topP: 1,
  timeout: 30000,
}
