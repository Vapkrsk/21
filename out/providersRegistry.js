"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.buildDefaultProvidersRegistry = buildDefaultProvidersRegistry;
exports.ensureProvidersRegistryShape = ensureProvidersRegistryShape;
const providers_1 = require("./providers");
function buildDefaultProvidersRegistry() {
    return {
        activeProviderId: "routerai-default",
        providers: [
            {
                id: "routerai-default",
                label: "routerai.ru (OpenAI-compatible)",
                type: "routerai",
                baseUrl: "https://routerai.ru/api/v1/chat/completions",
                model: "openai/gpt-5.4-nano",
                apiKey: "",
                enabled: true
            },
            {
                id: "routerai-qwen-qwen3-6-27b",
                label: "routerai.ru • qwen/qwen3.6-27b",
                type: "routerai",
                baseUrl: "https://routerai.ru/api/v1/chat/completions",
                model: "qwen/qwen3.6-27b",
                apiKey: "",
                enabled: true
            },
            {
                id: "routerai-z-ai-glm-5-1",
                label: "routerai.ru • z-ai/glm-5.1",
                type: "routerai",
                baseUrl: "https://routerai.ru/api/v1/chat/completions",
                model: "z-ai/glm-5.1",
                apiKey: "",
                enabled: true
            },
            {
                id: "nvidia-nim-deepseek-v4-pro",
                label: "NVIDIA NIM DeepSeek V4 Pro",
                type: "openai",
                baseUrl: "https://integrate.api.nvidia.com/v1/chat/completions",
                model: "deepseek-ai/deepseek-v4-pro",
                apiKey: "",
                enabled: true
            },
            {
                id: "serverspace-gpt-5-3-codex",
                label: "ServerSpace GPT-5.3 Codex",
                type: "openai",
                baseUrl: "https://gpt.serverspace.ru/v1/chat/completions",
                model: "openai/gpt-5.3-codex",
                apiKey: "",
                enabled: true
            },
            {
                id: "lmstudio-default",
                label: "LM Studio (локально)",
                type: "lmstudio",
                baseUrl: providers_1.DEFAULT_LM_STUDIO_BASE_URL,
                model: "",
                apiKey: "",
                enabled: true
            },
            {
                id: "ollama-default",
                label: "Ollama (локально)",
                type: "ollama",
                baseUrl: providers_1.DEFAULT_OLLAMA_BASE_URL,
                model: "",
                apiKey: "",
                enabled: true
            },
            {
                id: "custom-provider-1",
                label: "Пользовательский провайдер 1",
                type: "custom",
                baseUrl: "",
                model: "",
                apiKey: "",
                enabled: true
            }
        ]
    };
}
function ensureProvidersRegistryShape(value) {
    if (!value || typeof value !== "object")
        return null;
    const v = value;
    if (!Array.isArray(v.providers))
        return null;
    return v;
}
//# sourceMappingURL=providersRegistry.js.map