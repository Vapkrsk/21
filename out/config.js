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
exports.SettingsStore = exports.SAVED_CONNECTIONS_SECRET = exports.PROVIDERS_CONFIG_SECRET = exports.API_KEY_SECRET = exports.CONFIG_SECTION = void 0;
exports.normalizeBaseUrl = normalizeBaseUrl;
const fs = __importStar(require("node:fs/promises"));
const crypto = __importStar(require("node:crypto"));
const path = __importStar(require("node:path"));
const vscode = __importStar(require("vscode"));
const providersRegistry_1 = require("./providersRegistry");
exports.CONFIG_SECTION = "vibecoder";
exports.API_KEY_SECRET = "vibecoder.apiKey";
exports.PROVIDERS_CONFIG_SECRET = "vibecoder.providers";
exports.SAVED_CONNECTIONS_SECRET = "vibecoder.savedConnections";
const DEFAULT_REQUEST_TIMEOUT_MS = 180_000;
const MAX_SAVED_CONNECTIONS = 50;
class SettingsStore {
    context;
    bootstrapChecked = false;
    constructor(context) {
        this.context = context;
    }
    async getSettings() {
        await this.bootstrapLocalSecret();
        const config = vscode.workspace.getConfiguration(exports.CONFIG_SECTION);
        const storedKey = (await this.context.secrets.get(exports.API_KEY_SECRET))?.trim();
        const fallbackKey = String(config.get("apiKey") ?? "").trim();
        const providers = await this.loadProvidersRegistry();
        // Fallback на первый провайдер если activeProviderId пуст
        let activeProviderId = providers.activeProviderId;
        if (!activeProviderId || !providers.providers.find(p => p.id === activeProviderId)) {
            activeProviderId = providers.providers[0]?.id;
        }
        const active = providers.providers.find((p) => p.id === activeProviderId);
        // Fallback значения если провайдер не найден
        const fallbackBaseUrl = "https://routerai.ru/api/v1/chat/completions";
        const fallbackModel = "openai/gpt-5.4-nano";
        const baseUrlFromConfig = String(config.get("baseUrl") ?? "").trim();
        const modelFromConfig = String(config.get("model") ?? "").trim();
        const apiKey = active?.apiKey?.trim()
            ? active.apiKey.trim()
            : (storedKey || fallbackKey);
        // Приоритет: значения провайдера > VS Code settings > fallback
        // Раньше baseUrlFromConfig/modelFromConfig имели приоритет над провайдером,
        // что ломало переключение моделей — старые значения из config перезаписывали новые.
        return {
            providerId: active?.id ?? "default",
            baseUrl: normalizeBaseUrl(active?.baseUrl || baseUrlFromConfig || fallbackBaseUrl),
            model: active?.model || modelFromConfig || fallbackModel,
            apiKey: apiKey,
            temperature: Number(config.get("temperature") ?? 0.2),
            adaptiveTemperature: Boolean(config.get("adaptiveTemperature") ?? true),
            maxIterations: Number(config.get("maxIterations") ?? 8),
            autoApplyChanges: Boolean(config.get("autoApplyChanges") ?? true),
            allowFullFilesystemAccess: Boolean(config.get("allowFullFilesystemAccess") ?? true),
            allowTerminalCommands: Boolean(config.get("allowTerminalCommands") ?? true),
            terminalTimeoutMs: clampInteger(Number(config.get("terminalTimeoutMs") ?? 120_000), 1_000, 600_000, 120_000),
            enableSkills: Boolean(config.get("enableSkills") ?? true),
            skillsPaths: parseSkillsPaths(config.get("skillsPaths") ?? []),
            enableMcp: Boolean(config.get("enableMcp") ?? false),
            mcpServers: parseMcpServers(config.get("mcpServers") ?? {}),
            maxRetries: clampInteger(Number(config.get("maxRetries") ?? 5), 0, 15, 5),
            retryDelayMs: clampInteger(Number(config.get("retryDelayMs") ?? 1_500), 200, 30_000, 1_500),
            requestTimeoutMs: clampInteger(Number(config.get("requestTimeoutMs") ?? DEFAULT_REQUEST_TIMEOUT_MS), 30_000, 600_000, DEFAULT_REQUEST_TIMEOUT_MS),
            // Parallel execution settings
            parallelCoding: Boolean(config.get("parallelCoding") ?? false),
            parallelModelsJson: String(config.get("parallelModelsJson") ?? "[]"),
            parallelMaxConcurrency: clampInteger(Number(config.get("parallelMaxConcurrency") ?? 1), 1, 3, 1),
            parallelMergeStrategy: (config.get("parallelMergeStrategy") ?? "sequential"),
            // FullStack mode
            fullStackAutonomous: Boolean(config.get("fullStackAutonomous") ?? false)
        };
    }
    async getPanelSettings() {
        const settings = await this.getSettings();
        const providers = await this.loadProvidersRegistry();
        const savedConnections = await this.loadSavedConnections();
        return {
            providerId: settings.providerId,
            baseUrl: settings.baseUrl,
            model: settings.model,
            providersList: JSON.stringify(providers.providers),
            savedConnectionsList: JSON.stringify(this.toSavedConnectionSummaries(savedConnections)),
            activeConnectionId: findSavedConnectionId(savedConnections, settings.baseUrl, settings.apiKey) ?? "",
            temperature: settings.temperature,
            adaptiveTemperature: settings.adaptiveTemperature,
            maxIterations: settings.maxIterations,
            autoApplyChanges: settings.autoApplyChanges,
            allowFullFilesystemAccess: settings.allowFullFilesystemAccess,
            allowTerminalCommands: settings.allowTerminalCommands,
            terminalTimeoutMs: settings.terminalTimeoutMs,
            enableSkills: settings.enableSkills,
            skillsPathsText: settings.skillsPaths.join("\n"),
            enableMcp: settings.enableMcp,
            mcpServersJson: JSON.stringify(settings.mcpServers, null, 2),
            hasApiKey: settings.apiKey.length > 0,
            maxRetries: settings.maxRetries,
            retryDelayMs: settings.retryDelayMs,
            requestTimeoutMs: settings.requestTimeoutMs,
            // Parallel execution settings
            parallelCoding: settings.parallelCoding,
            parallelModelsJson: settings.parallelModelsJson,
            parallelMaxConcurrency: settings.parallelMaxConcurrency,
            parallelMergeStrategy: settings.parallelMergeStrategy,
            // FullStack mode
            fullStackAutonomous: settings.fullStackAutonomous
        };
    }
    async saveSettings(input) {
        const config = vscode.workspace.getConfiguration(exports.CONFIG_SECTION);
        const nextSkillsPaths = parseSkillsPaths(input.skillsPathsText);
        const nextMcpServers = parseMcpServers(input.mcpServersJson);
        const providers = await this.loadProvidersRegistry();
        // Determine the effective provider ID
        const effectiveProviderId = input.providerId || providers.activeProviderId;
        // If providerId is specified, switch to that provider
        if (input.providerId) {
            const targetProvider = providers.providers.find((p) => p.id === input.providerId);
            if (targetProvider) {
                providers.activeProviderId = input.providerId;
                targetProvider.baseUrl = normalizeBaseUrl(input.baseUrl || targetProvider.baseUrl);
                targetProvider.model = input.model.trim() || targetProvider.model;
                // Save API Key for this specific provider
                if (input.apiKey?.trim()) {
                    targetProvider.apiKey = input.apiKey.trim();
                }
                else if (!input.preserveExistingKey && !input.apiKey?.trim()) {
                    targetProvider.apiKey = "";
                }
                await this.context.secrets.store(exports.PROVIDERS_CONFIG_SECRET, JSON.stringify(providers));
            }
        }
        else {
            const activeProvider = providers.providers.find((provider) => provider.id === providers.activeProviderId);
            if (activeProvider) {
                activeProvider.baseUrl = normalizeBaseUrl(input.baseUrl);
                activeProvider.model = input.model.trim();
                // Save API Key for this specific provider
                if (input.apiKey?.trim()) {
                    activeProvider.apiKey = input.apiKey.trim();
                }
                else if (!input.preserveExistingKey && !input.apiKey?.trim()) {
                    activeProvider.apiKey = "";
                }
                await this.context.secrets.store(exports.PROVIDERS_CONFIG_SECRET, JSON.stringify(providers));
            }
        }
        // Resolve the effective baseUrl and model from the active provider
        const activeProvider = providers.providers.find((p) => p.id === effectiveProviderId);
        const effectiveBaseUrl = activeProvider?.baseUrl || normalizeBaseUrl(input.baseUrl);
        const effectiveModel = activeProvider?.model || input.model.trim();
        await Promise.all([
            config.update("baseUrl", normalizeBaseUrl(effectiveBaseUrl), vscode.ConfigurationTarget.Global),
            config.update("model", effectiveModel, vscode.ConfigurationTarget.Global),
            config.update("temperature", clampNumber(input.temperature, 0, 2, 0.2), vscode.ConfigurationTarget.Global),
            config.update("adaptiveTemperature", Boolean(input.adaptiveTemperature), vscode.ConfigurationTarget.Global),
            config.update("maxIterations", clampInteger(input.maxIterations, 1, 20, 8), vscode.ConfigurationTarget.Global),
            config.update("autoApplyChanges", Boolean(input.autoApplyChanges), vscode.ConfigurationTarget.Global),
            config.update("allowFullFilesystemAccess", Boolean(input.allowFullFilesystemAccess), vscode.ConfigurationTarget.Global),
            config.update("allowTerminalCommands", Boolean(input.allowTerminalCommands), vscode.ConfigurationTarget.Global),
            config.update("terminalTimeoutMs", clampInteger(input.terminalTimeoutMs, 1_000, 600_000, 120_000), vscode.ConfigurationTarget.Global),
            config.update("enableSkills", Boolean(input.enableSkills), vscode.ConfigurationTarget.Global),
            config.update("skillsPaths", nextSkillsPaths, vscode.ConfigurationTarget.Global),
            config.update("enableMcp", Boolean(input.enableMcp), vscode.ConfigurationTarget.Global),
            config.update("mcpServers", nextMcpServers, vscode.ConfigurationTarget.Global),
            config.update("parallelCoding", Boolean(input.parallelCoding), vscode.ConfigurationTarget.Global),
            config.update("parallelModelsJson", input.parallelModelsJson ?? "[]", vscode.ConfigurationTarget.Global),
            config.update("parallelMaxConcurrency", clampInteger(input.parallelMaxConcurrency ?? 1, 1, 3, 1), vscode.ConfigurationTarget.Global),
            config.update("parallelMergeStrategy", input.parallelMergeStrategy ?? "sequential", vscode.ConfigurationTarget.Global),
            config.update("fullStackAutonomous", Boolean(input.fullStackAutonomous), vscode.ConfigurationTarget.Global),
            config.update("maxRetries", clampInteger(input.maxRetries, 0, 10, 3), vscode.ConfigurationTarget.Global),
            config.update("retryDelayMs", clampInteger(input.retryDelayMs, 200, 30_000, 1_000), vscode.ConfigurationTarget.Global),
            config.update("requestTimeoutMs", clampInteger(input.requestTimeoutMs, 30_000, 600_000, DEFAULT_REQUEST_TIMEOUT_MS), vscode.ConfigurationTarget.Global)
        ]);
        if (!input.preserveExistingKey || input.apiKey.trim()) {
            const nextKey = input.apiKey.trim();
            if (nextKey) {
                await this.context.secrets.store(exports.API_KEY_SECRET, nextKey);
            }
            else {
                await this.context.secrets.delete(exports.API_KEY_SECRET);
            }
        }
        const rememberedApiKey = input.apiKey.trim() || (input.preserveExistingKey
            ? await this.getApiKeyForProvider(effectiveProviderId)
            : "");
        await this.rememberSavedConnection({
            providerId: activeProvider?.id ?? effectiveProviderId,
            providerLabel: activeProvider?.label,
            baseUrl: effectiveBaseUrl,
            model: effectiveModel,
            apiKey: rememberedApiKey
        });
    }
    async getApiKeyForProvider(providerId) {
        await this.bootstrapLocalSecret();
        const providers = await this.loadProvidersRegistry();
        const provider = providers.providers.find((item) => item.id === providerId);
        if (provider?.apiKey?.trim()) {
            return provider.apiKey.trim();
        }
        const config = vscode.workspace.getConfiguration(exports.CONFIG_SECTION);
        const storedKey = (await this.context.secrets.get(exports.API_KEY_SECRET))?.trim();
        const fallbackKey = String(config.get("apiKey") ?? "").trim();
        return storedKey || fallbackKey;
    }
    async saveProviderModels(input) {
        const providerId = input.providerId.trim();
        if (!providerId) {
            return;
        }
        const providers = await this.loadProvidersRegistry();
        const provider = providers.providers.find((item) => item.id === providerId);
        if (!provider) {
            return;
        }
        const cleanModels = normalizeProviderModels(input.models);
        const normalizedBaseUrl = normalizeBaseUrl(input.baseUrl || provider.baseUrl);
        const selectedModel = input.selectedModel?.trim() ?? "";
        const currentModel = provider.model?.trim() ?? "";
        const modelIds = new Set(cleanModels.map((model) => model.id));
        provider.baseUrl = normalizedBaseUrl;
        provider.models = cleanModels;
        if (input.apiKey?.trim()) {
            provider.apiKey = input.apiKey.trim();
        }
        else if (!input.preserveExistingKey) {
            provider.apiKey = "";
        }
        if (selectedModel && (modelIds.size === 0 || modelIds.has(selectedModel))) {
            provider.model = selectedModel;
        }
        else if (currentModel && (modelIds.size === 0 || modelIds.has(currentModel))) {
            provider.model = currentModel;
        }
        else {
            provider.model = cleanModels[0]?.id ?? currentModel;
        }
        providers.activeProviderId = provider.id;
        await this.context.secrets.store(exports.PROVIDERS_CONFIG_SECRET, JSON.stringify(providers));
        const config = vscode.workspace.getConfiguration(exports.CONFIG_SECTION);
        await Promise.all([
            config.update("baseUrl", provider.baseUrl, vscode.ConfigurationTarget.Global),
            config.update("model", provider.model ?? "", vscode.ConfigurationTarget.Global)
        ]);
        const rememberedApiKey = input.apiKey?.trim()
            || (input.preserveExistingKey ? await this.getApiKeyForProvider(providerId) : "");
        await this.rememberSavedConnection({
            providerId: provider.id,
            providerLabel: provider.label,
            baseUrl: provider.baseUrl,
            model: provider.model,
            apiKey: rememberedApiKey
        });
    }
    async selectSavedConnection(input) {
        const connectionId = input.connectionId.trim();
        if (!connectionId) {
            return;
        }
        const savedConnections = await this.loadSavedConnections();
        const connection = savedConnections.find((item) => item.id === connectionId);
        if (!connection) {
            throw new Error("Saved connection not found.");
        }
        const providers = await this.loadProvidersRegistry();
        const requestedProviderId = input.providerId?.trim() || connection.providerId || providers.activeProviderId;
        let provider = providers.providers.find((item) => item.id === requestedProviderId);
        if (!provider) {
            provider = providers.providers.find((item) => item.id === providers.activeProviderId) ?? providers.providers[0];
        }
        const selectedModel = connection.model?.trim() || provider?.model || "";
        if (provider) {
            providers.activeProviderId = provider.id;
            provider.baseUrl = normalizeBaseUrl(connection.baseUrl);
            provider.model = selectedModel;
            provider.apiKey = connection.apiKey?.trim() ?? "";
            await this.context.secrets.store(exports.PROVIDERS_CONFIG_SECRET, JSON.stringify(providers));
        }
        const config = vscode.workspace.getConfiguration(exports.CONFIG_SECTION);
        await Promise.all([
            config.update("baseUrl", normalizeBaseUrl(connection.baseUrl), vscode.ConfigurationTarget.Global),
            config.update("model", selectedModel, vscode.ConfigurationTarget.Global)
        ]);
        const apiKey = connection.apiKey?.trim() ?? "";
        if (apiKey) {
            await this.context.secrets.store(exports.API_KEY_SECRET, apiKey);
        }
        else {
            await this.context.secrets.delete(exports.API_KEY_SECRET);
        }
        connection.providerId = provider?.id ?? connection.providerId;
        connection.providerLabel = provider?.label ?? connection.providerLabel;
        connection.updatedAt = Date.now();
        await this.saveSavedConnections(savedConnections);
    }
    async promptAndStoreApiKey() {
        const value = await vscode.window.showInputBox({
            prompt: "Введите API Key для VibeCoder",
            password: true,
            ignoreFocusOut: true,
            placeHolder: "sk-..."
        });
        if (value === undefined) {
            return;
        }
        const trimmed = value.trim();
        if (!trimmed) {
            await this.context.secrets.delete(exports.API_KEY_SECRET);
            void vscode.window.showInformationMessage("API Key удалён из Secret Storage.");
            return;
        }
        await this.context.secrets.store(exports.API_KEY_SECRET, trimmed);
        const settings = await this.getSettings();
        const providers = await this.loadProvidersRegistry();
        const provider = providers.providers.find((item) => item.id === settings.providerId);
        await this.rememberSavedConnection({
            providerId: provider?.id ?? settings.providerId,
            providerLabel: provider?.label,
            baseUrl: settings.baseUrl,
            model: settings.model,
            apiKey: trimmed
        });
        void vscode.window.showInformationMessage("API Key сохранён в Secret Storage.");
    }
    async clearApiKey() {
        await this.context.secrets.delete(exports.API_KEY_SECRET);
        void vscode.window.showInformationMessage("API Key удалён из Secret Storage.");
    }
    async bootstrapLocalSecret() {
        if (this.bootstrapChecked) {
            return;
        }
        this.bootstrapChecked = true;
        const workspaceRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
        if (!workspaceRoot) {
            return;
        }
        const configPath = path.join(workspaceRoot, ".vscode", "vibecoder.secret.json");
        try {
            const raw = await fs.readFile(configPath, "utf8");
            const parsed = JSON.parse(raw);
            if (parsed.apiKey && parsed.apiKey.trim()) {
                await this.context.secrets.store(exports.API_KEY_SECRET, parsed.apiKey.trim());
            }
            const config = vscode.workspace.getConfiguration(exports.CONFIG_SECTION);
            if (parsed.baseUrl && parsed.baseUrl.trim()) {
                await config.update("baseUrl", normalizeBaseUrl(parsed.baseUrl), vscode.ConfigurationTarget.Global);
            }
            if (parsed.model && parsed.model.trim()) {
                await config.update("model", parsed.model.trim(), vscode.ConfigurationTarget.Global);
            }
        }
        catch {
            // no-op
        }
    }
    async loadProvidersRegistry() {
        const providersJson = await this.context.secrets.get(exports.PROVIDERS_CONFIG_SECRET);
        let providers = null;
        if (providersJson) {
            try {
                providers = JSON.parse(providersJson);
            }
            catch {
                providers = null;
            }
        }
        if (!providers || !Array.isArray(providers.providers) || providers.providers.length === 0) {
            providers = (0, providersRegistry_1.buildDefaultProvidersRegistry)();
            await this.context.secrets.store(exports.PROVIDERS_CONFIG_SECRET, JSON.stringify(providers));
            return providers;
        }
        // Ensure activeProviderId is valid
        if (!providers.activeProviderId || !providers.providers.find(p => p.id === providers.activeProviderId)) {
            providers.activeProviderId = providers.providers[0]?.id ?? "routerai-default";
        }
        const defaultProviders = (0, providersRegistry_1.buildDefaultProvidersRegistry)().providers;
        let changed = false;
        for (const defaultProvider of defaultProviders) {
            if (!providers.providers.some((provider) => provider.id === defaultProvider.id)) {
                providers.providers.push(defaultProvider);
                changed = true;
            }
        }
        if (changed) {
            await this.context.secrets.store(exports.PROVIDERS_CONFIG_SECRET, JSON.stringify(providers));
        }
        return providers;
    }
    async loadSavedConnections() {
        const connectionsJson = await this.context.secrets.get(exports.SAVED_CONNECTIONS_SECRET);
        if (!connectionsJson) {
            return [];
        }
        let parsed;
        try {
            parsed = JSON.parse(connectionsJson);
        }
        catch {
            return [];
        }
        const rawItems = Array.isArray(parsed)
            ? parsed
            : isPlainObject(parsed) && Array.isArray(parsed.connections)
                ? parsed.connections
                : [];
        const result = [];
        const seen = new Set();
        for (const item of rawItems) {
            if (!isPlainObject(item)) {
                continue;
            }
            const baseUrl = normalizeBaseUrl(String(item.baseUrl ?? ""));
            if (!baseUrl) {
                continue;
            }
            const apiKey = typeof item.apiKey === "string" ? item.apiKey.trim() : "";
            const keyFingerprint = typeof item.keyFingerprint === "string" && item.keyFingerprint.trim()
                ? item.keyFingerprint.trim()
                : fingerprintSecret(apiKey);
            const id = typeof item.id === "string" && item.id.trim()
                ? item.id.trim()
                : getSavedConnectionId(baseUrl, keyFingerprint);
            if (seen.has(id)) {
                continue;
            }
            seen.add(id);
            result.push({
                id,
                label: getConnectionLabel(baseUrl, apiKey),
                providerId: typeof item.providerId === "string" && item.providerId.trim() ? item.providerId.trim() : undefined,
                providerLabel: typeof item.providerLabel === "string" && item.providerLabel.trim() ? item.providerLabel.trim() : undefined,
                baseUrl,
                model: typeof item.model === "string" && item.model.trim() ? item.model.trim() : undefined,
                apiKey,
                keyFingerprint,
                updatedAt: typeof item.updatedAt === "number" && Number.isFinite(item.updatedAt) ? item.updatedAt : 0
            });
        }
        return result.sort((a, b) => b.updatedAt - a.updatedAt).slice(0, MAX_SAVED_CONNECTIONS);
    }
    async saveSavedConnections(connections) {
        const sanitized = connections
            .map((connection) => ({
            ...connection,
            baseUrl: normalizeBaseUrl(connection.baseUrl),
            apiKey: connection.apiKey?.trim() ?? "",
            keyFingerprint: connection.keyFingerprint || fingerprintSecret(connection.apiKey ?? ""),
            updatedAt: connection.updatedAt || Date.now()
        }))
            .filter((connection) => connection.baseUrl)
            .sort((a, b) => b.updatedAt - a.updatedAt)
            .slice(0, MAX_SAVED_CONNECTIONS);
        await this.context.secrets.store(exports.SAVED_CONNECTIONS_SECRET, JSON.stringify(sanitized));
    }
    async rememberSavedConnection(input) {
        const baseUrl = normalizeBaseUrl(input.baseUrl);
        if (!baseUrl) {
            return;
        }
        const apiKey = input.apiKey?.trim() ?? "";
        const keyFingerprint = fingerprintSecret(apiKey);
        const connectionId = getSavedConnectionId(baseUrl, keyFingerprint);
        const savedConnections = await this.loadSavedConnections();
        const existing = savedConnections.find((item) => item.id === connectionId);
        const updated = {
            id: connectionId,
            label: getConnectionLabel(baseUrl, apiKey),
            providerId: input.providerId || existing?.providerId,
            providerLabel: input.providerLabel || existing?.providerLabel,
            baseUrl,
            model: input.model?.trim() || existing?.model,
            apiKey,
            keyFingerprint,
            updatedAt: Date.now()
        };
        if (existing) {
            Object.assign(existing, updated);
        }
        else {
            savedConnections.unshift(updated);
        }
        await this.saveSavedConnections(savedConnections);
    }
    toSavedConnectionSummaries(connections) {
        return connections.map((connection) => ({
            id: connection.id,
            label: connection.label || getConnectionLabel(connection.baseUrl, connection.apiKey ?? ""),
            providerId: connection.providerId,
            providerLabel: connection.providerLabel,
            baseUrl: connection.baseUrl,
            model: connection.model,
            hasApiKey: Boolean(connection.apiKey?.trim()),
            keyPreview: getKeyPreview(connection.apiKey ?? ""),
            updatedAt: connection.updatedAt
        }));
    }
}
exports.SettingsStore = SettingsStore;
function clampNumber(value, min, max, fallback) {
    if (!Number.isFinite(value)) {
        return fallback;
    }
    return Math.min(max, Math.max(min, value));
}
function findSavedConnectionId(connections, baseUrl, apiKey) {
    const normalizedBaseUrl = normalizeBaseUrl(baseUrl);
    const keyFingerprint = fingerprintSecret(apiKey);
    return connections.find((connection) => (normalizeBaseUrl(connection.baseUrl) === normalizedBaseUrl
        && (connection.keyFingerprint || fingerprintSecret(connection.apiKey ?? "")) === keyFingerprint))?.id;
}
function getSavedConnectionId(baseUrl, keyFingerprint) {
    return `conn-${hashText(`${normalizeBaseUrl(baseUrl)}\n${keyFingerprint}`).slice(0, 16)}`;
}
function fingerprintSecret(value) {
    const trimmed = value.trim();
    if (!trimmed) {
        return "no-key";
    }
    return hashText(trimmed);
}
function hashText(value) {
    return crypto.createHash("sha256").update(value).digest("hex");
}
function getConnectionLabel(baseUrl, apiKey) {
    let host = baseUrl;
    try {
        host = new URL(baseUrl).host || baseUrl;
    }
    catch {
        // Keep raw value for non-URL endpoints.
    }
    const keyPreview = getKeyPreview(apiKey);
    return keyPreview ? `${host} (${keyPreview})` : `${host} (без ключа)`;
}
function getKeyPreview(apiKey) {
    const trimmed = apiKey.trim();
    if (!trimmed) {
        return undefined;
    }
    return `...${trimmed.slice(-4)}`;
}
function clampInteger(value, min, max, fallback) {
    if (!Number.isFinite(value)) {
        return fallback;
    }
    return Math.min(max, Math.max(min, Math.round(value)));
}
function normalizeBaseUrl(input) {
    const trimmed = input.trim();
    if (!trimmed) {
        return "https://routerai.ru/api/v1/chat/completions";
    }
    try {
        const url = new URL(trimmed);
        const normalizedPath = url.pathname.replace(/\/+$/, "");
        if (!normalizedPath || normalizedPath === "/") {
            url.pathname = "/chat/completions";
        }
        else if (!normalizedPath.endsWith("/chat/completions")) {
            url.pathname = `${normalizedPath}/chat/completions`;
        }
        else {
            url.pathname = normalizedPath;
        }
        return url.toString();
    }
    catch {
        return trimmed;
    }
}
function parseSkillsPaths(value) {
    const rawItems = Array.isArray(value)
        ? value
        : typeof value === "string"
            ? value.split(/\r?\n/)
            : [];
    const unique = new Set();
    for (const entry of rawItems) {
        if (typeof entry !== "string") {
            continue;
        }
        const trimmed = entry.trim();
        if (trimmed) {
            unique.add(trimmed);
        }
    }
    return [...unique];
}
function normalizeProviderModels(models) {
    const result = [];
    const seen = new Set();
    for (const model of models) {
        const id = typeof model.id === "string" ? model.id.trim() : "";
        if (!id || seen.has(id)) {
            continue;
        }
        seen.add(id);
        result.push({
            id,
            name: typeof model.name === "string" && model.name.trim() ? model.name.trim() : id,
            created: typeof model.created === "number" && Number.isFinite(model.created) ? model.created : undefined,
            ownedBy: typeof model.ownedBy === "string" && model.ownedBy.trim() ? model.ownedBy.trim() : undefined
        });
    }
    return result;
}
function parseMcpServers(value) {
    const parsed = typeof value === "string"
        ? (value.trim() ? parseJsonObject(value, "mcpServersJson") : {})
        : isPlainObject(value)
            ? value
            : {};
    const result = {};
    for (const [serverName, candidate] of Object.entries(parsed)) {
        if (!serverName.trim()) {
            continue;
        }
        if (!isPlainObject(candidate)) {
            throw new Error(`MCP server "${serverName}" должен быть объектом.`);
        }
        const command = String(candidate.command ?? "").trim();
        if (!command) {
            throw new Error(`У MCP server "${serverName}" отсутствует command.`);
        }
        const args = Array.isArray(candidate.args)
            ? candidate.args.filter((entry) => typeof entry === "string")
            : [];
        const env = {};
        if (isPlainObject(candidate.env)) {
            for (const [key, envValue] of Object.entries(candidate.env)) {
                if (typeof envValue === "string") {
                    env[key] = envValue;
                }
                else if (envValue !== undefined && envValue !== null) {
                    env[key] = String(envValue);
                }
            }
        }
        result[serverName] = {
            command,
            args,
            cwd: typeof candidate.cwd === "string" ? candidate.cwd : undefined,
            env,
            enabled: candidate.enabled !== undefined ? Boolean(candidate.enabled) : true
        };
    }
    return result;
}
function parseJsonObject(input, name) {
    try {
        const parsed = JSON.parse(input);
        if (!isPlainObject(parsed)) {
            throw new Error();
        }
        return parsed;
    }
    catch {
        throw new Error(`Неверный JSON для "${name}".`);
    }
}
function isPlainObject(value) {
    return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}
//# sourceMappingURL=config.js.map