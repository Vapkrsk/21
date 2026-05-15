"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
Object.defineProperty(exports, "__esModule", { value: true });
exports.DEFAULT_OLLAMA_BASE_URL = exports.DEFAULT_LM_STUDIO_BASE_URL = exports.OpenAICompatibleChatProvider = void 0;
exports.buildProviderForSettings = buildProviderForSettings;
exports.fetchAvailableModels = fetchAvailableModels;
exports.fetchOllamaModels = fetchOllamaModels;
const http = __importStar(require("http"));
const https = __importStar(require("https"));
const RETRYABLE_ERROR_CODES = new Set([
    "ECONNRESET",
    "ECONNREFUSED",
    "ENOTFOUND",
    "ETIMEDOUT",
    "EPIPE",
    "ECONNABORTED",
    "EAI_AGAIN",
    "ENETUNREACH",
    "ENETDOWN",
    "EHOSTUNREACH",
    "EHOSTDOWN"
]);
function isRetryableNetworkError(error) {
    const code = error.code;
    return typeof code === "string" && RETRYABLE_ERROR_CODES.has(code);
}
function isRetryableHttpStatus(statusCode) {
    return statusCode === 408 || statusCode === 429 || (statusCode >= 500 && statusCode < 600);
}
function createAbortError() {
    const error = new Error("Операция остановлена пользователем.");
    error.name = "AbortError";
    return error;
}
function throwIfAborted(signal) {
    if (signal?.aborted) {
        throw createAbortError();
    }
}
function sleepMs(ms, signal) {
    return new Promise((resolve, reject) => {
        if (signal?.aborted) {
            reject(createAbortError());
            return;
        }
        const timeout = setTimeout(() => {
            signal?.removeEventListener("abort", onAbort);
            resolve();
        }, ms);
        const onAbort = () => {
            clearTimeout(timeout);
            reject(createAbortError());
        };
        signal?.addEventListener("abort", onAbort, { once: true });
    });
}
function computeBackoffDelay(baseDelayMs, attempt) {
    const exponential = Math.min(baseDelayMs * Math.pow(2, attempt), 60_000);
    const jitter = Math.random() * 2_000;
    return Math.round(exponential + jitter);
}
const httpAgent = new http.Agent({ keepAlive: true });
const httpsAgent = new https.Agent({ keepAlive: true });
class OpenAICompatibleChatProvider {
    getApiKey;
    constructor(getApiKey) {
        this.getApiKey = getApiKey;
    }
    async chatCompletions(urlString, payload, settings, options) {
        const apiKey = this.getApiKey(settings);
        const maxRetries = options.maxRetries;
        const baseDelayMs = options.baseDelayMs;
        const url = new URL(urlString);
        const body = JSON.stringify(payload);
        const transport = url.protocol === "https:" ? https : http;
        let lastError;
        for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
            throwIfAborted(options.signal);
            if (attempt > 0) {
                const delay = computeBackoffDelay(baseDelayMs, attempt - 1);
                options.log?.(`Попытка ${attempt}/${maxRetries} через ${delay}мс...`);
                await sleepMs(delay, options.signal);
            }
            try {
                const result = await new Promise((resolve, reject) => {
                    if (options.signal?.aborted) {
                        reject(createAbortError());
                        return;
                    }
                    let request;
                    const onAbort = () => {
                        request.destroy(createAbortError());
                    };
                    request = transport.request(url, {
                        method: "POST",
                        headers: {
                            ...(apiKey ? { "Authorization": `Bearer ${apiKey}` } : {}),
                            "Content-Type": "application/json",
                            "Content-Length": Buffer.byteLength(body),
                            "User-Agent": "VibeCoderAgent/1.0"
                        },
                        agent: url.protocol === "https:" ? httpsAgent : httpAgent,
                        timeout: options.requestTimeoutMs
                    }, (response) => {
                        const chunks = [];
                        const responseHeaders = response.headers;
                        response.on("data", (chunk) => {
                            chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
                        });
                        response.on("end", () => {
                            options.signal?.removeEventListener("abort", onAbort);
                            resolve({
                                statusCode: response.statusCode ?? 0,
                                statusMessage: response.statusMessage ?? "",
                                bodyText: Buffer.concat(chunks).toString("utf8"),
                                headers: responseHeaders
                            });
                        });
                    });
                    options.signal?.addEventListener("abort", onAbort, { once: true });
                    request.on("timeout", () => {
                        request.destroy(new Error(`Таймаут запроса к ${url.host}`));
                    });
                    request.on("error", (error) => {
                        options.signal?.removeEventListener("abort", onAbort);
                        if (options.signal?.aborted || error.name === "AbortError") {
                            reject(createAbortError());
                            return;
                        }
                        const code = typeof error === "object" && error && "code" in error
                            ? String(error.code ?? "")
                            : "";
                        const suffix = code ? ` (${code})` : "";
                        reject(new Error(`Сетевой запрос к ${url.host} не выполнен${suffix}: ${error.message}`));
                    });
                    request.write(body);
                    request.end();
                });
                if (isRetryableHttpStatus(result.statusCode)) {
                    lastError = new Error(`HTTP ${result.statusCode} ${result.statusMessage}`);
                    if (result.statusCode === 429 && result.headers) {
                        const retryAfterHeader = result.headers["retry-after"] ??
                            (Array.isArray(result.headers["retry-after"]) ? result.headers["retry-after"][0] : undefined);
                        if (retryAfterHeader) {
                            let retryDelayMs = baseDelayMs;
                            const numeric = parseInt(retryAfterHeader, 10);
                            if (!isNaN(numeric)) {
                                retryDelayMs = numeric * 1000;
                            }
                            else {
                                const date = new Date(retryAfterHeader);
                                if (!isNaN(date.getTime())) {
                                    retryDelayMs = Math.max(date.getTime() - Date.now(), baseDelayMs);
                                }
                            }
                            options.log?.(`Retry-After header detected, waiting ${retryDelayMs}ms before retry.`);
                            await sleepMs(retryDelayMs, options.signal);
                        }
                    }
                    options.log?.(`Получен retryable статус ${result.statusCode}. ${attempt < maxRetries ? "Повторяю..." : "Попытки исчерпаны."}`);
                    if (attempt < maxRetries) {
                        continue;
                    }
                }
                return result;
            }
            catch (error) {
                const typedError = error instanceof Error ? error : new Error(String(error));
                if (typedError.name === "AbortError" || options.signal?.aborted) {
                    throw createAbortError();
                }
                if (typedError.message.toLowerCase().includes("таймаут") ||
                    typedError.code === "ETIMEDOUT") {
                    lastError = typedError;
                    options.log?.(`Таймаут. ${attempt < maxRetries ? "Повторяю..." : "Попытки исчерпаны."}`);
                    if (attempt < maxRetries) {
                        continue;
                    }
                    throw typedError;
                }
                if (isRetryableNetworkError(typedError)) {
                    lastError = typedError;
                    options.log?.(`Сетевая ошибка (${typedError.code}). ${attempt < maxRetries ? "Повторяю..." : "Попытки исчерпаны."}`);
                    if (attempt < maxRetries) {
                        continue;
                    }
                }
                throw typedError;
            }
        }
        throw lastError ?? new Error(`Запрос не выполнен после ${maxRetries + 1} попыток`);
    }
}
exports.OpenAICompatibleChatProvider = OpenAICompatibleChatProvider;
function buildProviderForSettings(settings) {
    return new OpenAICompatibleChatProvider(() => settings.apiKey);
}
async function fetchAvailableModels(baseUrl, apiKey, options) {
    const url = new URL(baseUrl);
    // Если baseUrl заканчивается на /chat/completions, заменим на /models
    if (url.pathname.endsWith('/chat/completions')) {
        url.pathname = url.pathname.replace('/chat/completions', '/models');
    }
    else if (url.pathname.endsWith('/v1/chat/completions')) {
        url.pathname = url.pathname.replace('/v1/chat/completions', '/v1/models');
    }
    else {
        // Просто добавим /v1/models если путь не содержит
        const path = url.pathname.endsWith('/') ? url.pathname : url.pathname + '/';
        url.pathname = path + 'v1/models';
    }
    const retryOptions = {
        maxRetries: options?.maxRetries ?? 3,
        baseDelayMs: options?.baseDelayMs ?? 1000,
        requestTimeoutMs: options?.requestTimeoutMs ?? 30000,
        signal: options?.signal,
        log: options?.log
    };
    // Создаем GET запрос
    const result = await makeHttpRequest(url.toString(), 'GET', apiKey, undefined, retryOptions);
    if (result.statusCode >= 200 && result.statusCode < 300) {
        const data = JSON.parse(result.bodyText);
        return data.data;
    }
    else {
        throw new Error(`Ошибка получения моделей: ${result.statusCode} ${result.statusMessage}`);
    }
}
async function fetchOllamaModels(baseUrl = exports.DEFAULT_OLLAMA_BASE_URL, options) {
    const url = new URL(baseUrl);
    // Преобразуем URL Ollama из /v1/chat/completions в /api/tags
    if (url.pathname.endsWith('/v1/chat/completions')) {
        url.pathname = '/api/tags';
    }
    else if (url.pathname.endsWith('/api/chat')) {
        url.pathname = '/api/tags';
    }
    else {
        url.pathname = '/api/tags';
    }
    const retryOptions = {
        maxRetries: options?.maxRetries ?? 3,
        baseDelayMs: options?.baseDelayMs ?? 1000,
        requestTimeoutMs: options?.requestTimeoutMs ?? 30000,
        signal: options?.signal,
        log: options?.log
    };
    const result = await makeHttpRequest(url.toString(), 'GET', undefined, // Ollama не требует API ключ
    undefined, retryOptions);
    if (result.statusCode >= 200 && result.statusCode < 300) {
        const data = JSON.parse(result.bodyText);
        return data.models.map(model => ({
            id: model.name,
            object: "model",
            created: new Date(model.modified_at).getTime() || 0,
            owned_by: "ollama"
        }));
    }
    else {
        throw new Error(`Ошибка получения моделей Ollama: ${result.statusCode} ${result.statusMessage}`);
    }
}
async function makeHttpRequest(urlString, method, apiKey, body, options) {
    const url = new URL(urlString);
    const transport = url.protocol === "https:" ? https : http;
    const maxRetries = options?.maxRetries ?? 3;
    const baseDelayMs = options?.baseDelayMs ?? 1000;
    const requestTimeoutMs = options?.requestTimeoutMs ?? 30000;
    const signal = options?.signal;
    const log = options?.log;
    let lastError;
    for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
        throwIfAborted(signal);
        if (attempt > 0) {
            const delay = computeBackoffDelay(baseDelayMs, attempt - 1);
            log?.(`Попытка ${attempt}/${maxRetries} через ${delay}мс...`);
            await sleepMs(delay, signal);
        }
        try {
            const result = await new Promise((resolve, reject) => {
                if (signal?.aborted) {
                    reject(createAbortError());
                    return;
                }
                let request;
                const onAbort = () => {
                    request.destroy(createAbortError());
                };
                const headers = {
                    ...(apiKey ? { "Authorization": `Bearer ${apiKey}` } : {}),
                    "User-Agent": "VibeCoderAgent/1.0"
                };
                if (method === 'POST' && body) {
                    headers["Content-Type"] = "application/json";
                    headers["Content-Length"] = Buffer.byteLength(body).toString();
                }
                request = transport.request(url, {
                    method,
                    headers,
                    agent: url.protocol === "https:" ? httpsAgent : httpAgent,
                    timeout: requestTimeoutMs
                }, (response) => {
                    const chunks = [];
                    const responseHeaders = response.headers;
                    response.on("data", (chunk) => {
                        chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
                    });
                    response.on("end", () => {
                        signal?.removeEventListener("abort", onAbort);
                        resolve({
                            statusCode: response.statusCode ?? 0,
                            statusMessage: response.statusMessage ?? "",
                            bodyText: Buffer.concat(chunks).toString("utf8"),
                            headers: responseHeaders
                        });
                    });
                });
                signal?.addEventListener("abort", onAbort, { once: true });
                request.on("timeout", () => {
                    request.destroy(new Error(`Таймаут запроса к ${url.host}`));
                });
                request.on("error", (error) => {
                    signal?.removeEventListener("abort", onAbort);
                    if (signal?.aborted || error.name === "AbortError") {
                        reject(createAbortError());
                        return;
                    }
                    const code = typeof error === "object" && error && "code" in error
                        ? String(error.code ?? "")
                        : "";
                    const suffix = code ? ` (${code})` : "";
                    reject(new Error(`Сетевой запрос к ${url.host} не выполнен${suffix}: ${error.message}`));
                });
                if (body) {
                    request.write(body);
                }
                request.end();
            });
            if (isRetryableHttpStatus(result.statusCode)) {
                lastError = new Error(`HTTP ${result.statusCode} ${result.statusMessage}`);
                if (result.statusCode === 429 && result.headers) {
                    const retryAfterHeader = result.headers["retry-after"] ??
                        (Array.isArray(result.headers["retry-after"]) ? result.headers["retry-after"][0] : undefined);
                    if (retryAfterHeader) {
                        let retryDelayMs = baseDelayMs;
                        const numeric = parseInt(retryAfterHeader, 10);
                        if (!isNaN(numeric)) {
                            retryDelayMs = numeric * 1000;
                        }
                        else {
                            const date = new Date(retryAfterHeader);
                            if (!isNaN(date.getTime())) {
                                retryDelayMs = Math.max(date.getTime() - Date.now(), baseDelayMs);
                            }
                        }
                        log?.(`Retry-After header detected, waiting ${retryDelayMs}ms before retry.`);
                        await sleepMs(retryDelayMs, signal);
                    }
                }
                log?.(`Получен retryable статус ${result.statusCode}. ${attempt < maxRetries ? "Повторяю..." : "Попытки исчерпаны."}`);
                if (attempt < maxRetries) {
                    continue;
                }
            }
            return result;
        }
        catch (error) {
            const typedError = error instanceof Error ? error : new Error(String(error));
            if (typedError.name === "AbortError" || signal?.aborted) {
                throw createAbortError();
            }
            if (typedError.message.toLowerCase().includes("таймаут") ||
                typedError.code === "ETIMEDOUT") {
                lastError = typedError;
                log?.(`Таймаут. ${attempt < maxRetries ? "Повторяю..." : "Попытки исчерпаны."}`);
                if (attempt < maxRetries) {
                    continue;
                }
                throw typedError;
            }
            if (isRetryableNetworkError(typedError)) {
                lastError = typedError;
                log?.(`Сетевая ошибка (${typedError.code}). ${attempt < maxRetries ? "Повторяю..." : "Попытки исчерпаны."}`);
                if (attempt < maxRetries) {
                    continue;
                }
            }
            throw typedError;
        }
    }
    throw lastError ?? new Error(`Запрос не выполнен после ${maxRetries + 1} попыток`);
}
exports.DEFAULT_LM_STUDIO_BASE_URL = "http://localhost:1234/v1/chat/completions";
exports.DEFAULT_OLLAMA_BASE_URL = "http://localhost:11434/v1/chat/completions";
//# sourceMappingURL=providers.js.map