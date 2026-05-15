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
exports.ChatSidebarProvider = exports.VIBECODER_CHAT_VIEW_ID = exports.VIBECODER_VIEW_CONTAINER_ID = void 0;
const fs = __importStar(require("node:fs/promises"));
const os = __importStar(require("node:os"));
const path = __importStar(require("node:path"));
const vscode = __importStar(require("vscode"));
const agent_1 = require("./agent");
const multiAgentCoordinator_1 = require("./agents/multiAgentCoordinator");
const config_1 = require("./config");
const providers_1 = require("./providers");
exports.VIBECODER_VIEW_CONTAINER_ID = "vibecoder-sidebar";
exports.VIBECODER_CHAT_VIEW_ID = "vibecoder.chatView";
function formatUserPromptForConversation(request) {
    // Agent получает mode/temperatureOverride уже в request.
    // В историю чата пишем только prompt.
    return request.prompt;
}
function normalizePromptPayload(payload) {
    const obj = (payload && typeof payload === "object" ? payload : {});
    const prompt = typeof obj.prompt === "string" ? obj.prompt : "";
    const requestedMode = typeof obj.requestedMode === "string" ? obj.requestedMode : undefined;
    const temperatureOverride = typeof obj.temperatureOverride === "number" ? obj.temperatureOverride : undefined;
    return {
        prompt,
        requestedMode: requestedMode,
        temperatureOverride
    };
}
class ChatSidebarProvider {
    extensionUri;
    settingsStore;
    agent;
    thread = [];
    conversation = [];
    view;
    busy = false;
    paused = false;
    currentAbortController;
    pauseWaiters = [];
    pendingQuestion;
    questionSequence = 0;
    diffTempDir;
    diffTempDirPromise;
    activeRunLogPath;
    output;
    constructor(extensionUri, settingsStore, output) {
        this.extensionUri = extensionUri;
        this.settingsStore = settingsStore;
        this.output = output;
        this.agent = new agent_1.CodingAgent(output, extensionUri);
    }
    async resolveWebviewView(webviewView) {
        this.output.appendLine("[resolveWebviewView] Starting...");
        this.view = webviewView;
        this.output.appendLine("[resolveWebviewView] Setting webview options");
        webviewView.webview.options = {
            enableScripts: true,
            localResourceRoots: [this.extensionUri]
        };
        this.output.appendLine("[resolveWebviewView] Setting HTML");
        webviewView.webview.html = this.getHtml();
        this.output.appendLine("[resolveWebviewView] HTML set, adding listeners");
        webviewView.onDidDispose(() => {
            this.output.appendLine("[resolveWebviewView] Disposed");
            if (this.view === webviewView) {
                this.view = undefined;
            }
        });
        webviewView.webview.onDidReceiveMessage((message) => {
            this.output.appendLine("[resolveWebviewView] Received message: " + message.type);
            this.handleMessage(message).catch((err) => {
                this.output.appendLine("[resolveWebviewView] Error handling message: " + (err instanceof Error ? err.message : String(err)));
            });
        });
        this.output.appendLine("[resolveWebviewView] Pushing full state");
        await this.pushFullState();
        this.output.appendLine("[resolveWebviewView] Done");
    }
    dispose() {
        this.agent.dispose();
    }
    async reveal() {
        try {
            await vscode.commands.executeCommand(`workbench.view.extension.${exports.VIBECODER_VIEW_CONTAINER_ID}`);
        }
        catch {
            void vscode.window.showInformationMessage("Откройте контейнер VibeCoder в нижней панели, если чат не показался автоматически.");
        }
        this.view?.show(false);
        await this.pushFullState();
    }
    async clearConversation() {
        if (this.pendingQuestion) {
            this.pendingQuestion.reject(new Error("Ожидание ответа пользователя было прервано."));
            this.pendingQuestion = undefined;
        }
        this.thread.length = 0;
        this.conversation.length = 0;
        await this.pushFullState();
        await this.pushStatus("");
        await this.pushBusyState();
    }
    async handleMessage(message) {
        switch (message.type) {
            case "ready":
                await this.pushFullState();
                return;
            case "clearConversation":
                await this.clearConversation();
                return;
            case "moveSidebarRight":
                await this.reveal();
                return;
            case "answerQuestion":
                await this.answerQuestion(message.payload);
                return;
            case "togglePause":
                await this.togglePause();
                return;
            case "stopProcess":
                await this.stopProcess();
                return;
            case "restartProcess":
                await this.restartProcess();
                return;
            case "saveSettings":
                await this.saveSettings(message.payload);
                return;
            case "selectSavedConnection":
                await this.selectSavedConnection(message.payload);
                return;
            case "clearApiKey":
                await this.clearApiKey();
                return;
            case "sendPrompt":
                await this.runPrompt(message.payload);
                return;
            case "refreshModels":
                await this.refreshModels(message.payload);
                return;
            default:
                return;
        }
    }
    async togglePause() {
        if (!this.busy) {
            return;
        }
        this.paused = !this.paused;
        if (this.paused) {
            await this.pushStatus("Пауза");
        }
        else {
            this.releasePauseWaiters();
            await this.pushStatus("Агент работает");
        }
        // Отправляем обновленное состояние с информацией о паузе
        if (this.view) {
            await this.view.webview.postMessage({
                type: "state",
                payload: {
                    busy: this.busy,
                    paused: this.paused,
                    conversation: this.conversation
                }
            });
        }
    }
    async restartProcess() {
        this.output.appendLine("[restartProcess] Restart requested by user");
        // Если процесс активен — останавливаем его
        if (this.busy) {
            this.currentAbortController?.abort();
            this.agent.cancelActiveWork("Перезапуск по запросу пользователя.");
            this.paused = false;
            this.releasePauseWaiters();
            if (this.pendingQuestion) {
                this.pendingQuestion.reject(new Error("Перезапуск по запросу пользователя."));
                this.pendingQuestion = undefined;
            }
        }
        // Ждём микротаск, чтобы finally блок runPrompt завершился
        await new Promise(resolve => setTimeout(resolve, 50));
        // Очищаем тред и конверсацию
        this.thread.length = 0;
        this.conversation.length = 0;
        // Сбрасываем состояние
        this.busy = false;
        this.currentAbortController = undefined;
        await this.pushFullState();
        await this.pushStatus("");
        await this.pushBusyState();
    }
    async stopProcess() {
        if (!this.busy) {
            return;
        }
        this.output.appendLine("[stopProcess] Abort requested by user");
        this.currentAbortController?.abort();
        this.agent.cancelActiveWork("Операция остановлена пользователем.");
        this.paused = false;
        this.releasePauseWaiters();
        if (this.pendingQuestion) {
            this.pendingQuestion.reject(new Error("Операция остановлена пользователем."));
            this.pendingQuestion = undefined;
        }
        await this.pushStatus("Останавливаю процесс...");
        await this.pushProcessState();
    }
    async waitIfPaused() {
        if (!this.paused) {
            return;
        }
        await this.pushStatus("Пауза");
        await this.pushProcessState();
        await new Promise((resolve) => {
            this.pauseWaiters.push(resolve);
        });
    }
    releasePauseWaiters() {
        const waiters = this.pauseWaiters.splice(0, this.pauseWaiters.length);
        for (const resolve of waiters) {
            resolve();
        }
    }
    async selectSavedConnection(payload) {
        const input = payload;
        const connectionId = String(input?.connectionId ?? "").trim();
        if (!connectionId) {
            return;
        }
        try {
            await this.settingsStore.selectSavedConnection({
                connectionId,
                providerId: typeof input?.providerId === "string" ? input.providerId : undefined
            });
            await this.pushFullState();
        }
        catch (error) {
            const message = error instanceof Error ? error.message : "Failed to select saved connection.";
            void vscode.window.showErrorMessage(message);
        }
    }
    async saveSettings(payload) {
        const input = payload;
        if (!input) {
            return;
        }
        try {
            await this.settingsStore.saveSettings({
                providerId: String(input.providerId ?? ""),
                baseUrl: (0, config_1.normalizeBaseUrl)(String(input.baseUrl ?? "")),
                model: String(input.model ?? ""),
                temperature: Number(input.temperature ?? 0.2),
                adaptiveTemperature: Boolean(input.adaptiveTemperature),
                maxIterations: Number(input.maxIterations ?? 8),
                autoApplyChanges: Boolean(input.autoApplyChanges),
                allowFullFilesystemAccess: Boolean(input.allowFullFilesystemAccess),
                allowTerminalCommands: Boolean(input.allowTerminalCommands),
                terminalTimeoutMs: Number(input.terminalTimeoutMs ?? 120_000),
                parallelCoding: Boolean(input.parallelCoding),
                parallelModelsJson: String(input.parallelModelsJson ?? "[]"),
                parallelMaxConcurrency: Number(input.parallelMaxConcurrency ?? 1),
                enableSkills: Boolean(input.enableSkills),
                skillsPathsText: String(input.skillsPathsText ?? ""),
                enableMcp: Boolean(input.enableMcp),
                mcpServersJson: String(input.mcpServersJson ?? ""),
                apiKey: String(input.apiKey ?? ""),
                preserveExistingKey: Boolean(input.preserveExistingKey),
                maxRetries: Number(input.maxRetries ?? 3),
                retryDelayMs: Number(input.retryDelayMs ?? 1_000),
                requestTimeoutMs: Number(input.requestTimeoutMs ?? 180_000)
            });
            void vscode.window.showInformationMessage("Настройки VibeCoder сохранены.");
            await this.pushFullState();
            await this.view?.webview.postMessage({ type: "settingsSaved" });
        }
        catch (error) {
            const message = error instanceof Error ? error.message : "Не удалось сохранить настройки.";
            void vscode.window.showErrorMessage(message);
        }
    }
    async clearApiKey() {
        await this.settingsStore.clearApiKey();
        await this.pushFullState();
    }
    async refreshModels(payload) {
        try {
            const obj = (payload && typeof payload === "object" ? payload : {});
            const providerId = typeof obj.providerId === "string" ? obj.providerId : "";
            const rawBaseUrl = typeof obj.baseUrl === "string" ? obj.baseUrl.trim() : "";
            const baseUrl = rawBaseUrl ? (0, config_1.normalizeBaseUrl)(rawBaseUrl) : "";
            const explicitApiKey = typeof obj.apiKey === "string" ? obj.apiKey.trim() : "";
            const selectedModel = typeof obj.model === "string" ? obj.model.trim() : "";
            this.output.appendLine(`[refreshModels] Starting: providerId=${providerId}, baseUrl=${baseUrl}`);
            if (!providerId || !baseUrl) {
                const errorMsg = "Не удалось обновить список моделей: отсутствует идентификатор провайдера или базовый URL";
                this.output.appendLine(`[refreshModels] Validation error: ${errorMsg}`);
                void vscode.window.showErrorMessage(errorMsg);
                if (this.view) {
                    await this.view.webview.postMessage({ type: "modelsRefreshFailed", payload: errorMsg });
                }
                return;
            }
            // Получаем текущие настройки
            const apiKey = explicitApiKey || await this.settingsStore.getApiKeyForProvider(providerId);
            let models = [];
            // Определяем тип провайдера по providerId
            if (providerId.includes("ollama") || baseUrl.includes("localhost:11434")) {
                // Ollama провайдер
                this.output.appendLine(`[refreshModels] Fetching Ollama models from ${baseUrl}`);
                models = await (0, providers_1.fetchOllamaModels)(baseUrl);
            }
            else {
                // OpenAI-совместимый провайдер (LM Studio, кастомный и т.д.)
                this.output.appendLine(`[refreshModels] Fetching OpenAI-compatible models from ${baseUrl}`);
                models = await (0, providers_1.fetchAvailableModels)(baseUrl, apiKey);
            }
            this.output.appendLine(`[refreshModels] Fetched ${models.length} models`);
            const mappedModels = models.map(model => ({
                id: model.id,
                name: model.id,
                created: model.created,
                ownedBy: model.owned_by
            }));
            await this.settingsStore.saveProviderModels({
                providerId,
                baseUrl,
                apiKey: explicitApiKey,
                preserveExistingKey: !explicitApiKey,
                selectedModel,
                models: mappedModels
            });
            this.output.appendLine(`[refreshModels] Models saved to settings`);
            // Отправляем обновленный список моделей обратно в WebView
            if (this.view) {
                await this.view.webview.postMessage({
                    type: "modelsRefreshed",
                    payload: {
                        providerId,
                        models: mappedModels
                    }
                });
            }
            await this.pushFullState();
            this.output.appendLine(`[refreshModels] Successfully refreshed models`);
            void vscode.window.showInformationMessage(`Список моделей обновлен: ${models.length} моделей доступно`);
        }
        catch (error) {
            const message = error instanceof Error ? error.message : "Неизвестная ошибка";
            this.output.appendLine(`[refreshModels] Exception: ${message}`);
            if (this.view) {
                try {
                    await this.view.webview.postMessage({ type: "modelsRefreshFailed", payload: message });
                }
                catch (postErr) {
                    this.output.appendLine(`[refreshModels] Error sending failure message: ${postErr}`);
                }
            }
            void vscode.window.showErrorMessage(`Ошибка при обновлении списка моделей: ${message}`);
        }
    }
    async runPrompt(payload) {
        const request = normalizePromptPayload(payload);
        if (!request.prompt || this.busy) {
            this.output.appendLine(`[runPrompt] rejected: prompt=${!!request.prompt}, busy=${this.busy}`);
            return;
        }
        this.output.appendLine(`[runPrompt] Starting with prompt: ${request.prompt.slice(0, 50)}...`);
        this.busy = true;
        this.paused = false;
        this.currentAbortController = new AbortController();
        await this.startRunLog(request.prompt);
        this.addConversationMessage("user", formatUserPromptForConversation(request));
        await this.pushFullState();
        await this.pushStatus("Агент работает");
        try {
            this.output.appendLine(`[runPrompt] Getting settings...`);
            const settings = await this.settingsStore.getSettings();
            this.output.appendLine(`[runPrompt] Settings loaded: model=${settings.model}, baseUrl=${settings.baseUrl.slice(0, 40)}...`);
            this.output.appendLine(`[runPrompt] Context sizes: thread=${this.thread.length}, conversation=${this.conversation.length}`);
            // Проверяем режим оркестрации
            const parallelModels = (0, multiAgentCoordinator_1.parseParallelModelsJson)(settings.parallelModelsJson || "[]");
            const useParallel = false;
            if (settings.parallelCoding) {
                await this.pushStatus("Оркестрация отключена: использую одиночный JSON-режим кодгена.");
            }
            if (settings.parallelCoding && false) {
                await this.pushStatus("Оркестр включен, но роли не настроены. Использую основного агента.");
            }
            this.output.appendLine(`[runPrompt] Running agent (parallel=${useParallel}, models=${parallelModels.length})...`);
            let result;
            if (useParallel) {
                // Параллельный запуск нескольких моделей
                const parallelConfig = {
                    enabled: true,
                    models: parallelModels,
                    maxConcurrency: settings.parallelMaxConcurrency ?? 1,
                    mergeStrategy: settings.parallelMergeStrategy ?? "sequential"
                };
                this.output.appendLine(`[runPrompt] Starting orchestrated execution with ${parallelModels.length || 1} configured model(s)`);
                const parallelResult = await (0, multiAgentCoordinator_1.runOrchestratedAgents)({
                    prompt: request,
                    baseSettings: settings,
                    parallelConfig,
                    baseThread: this.thread,
                    callbacks: {
                        onStatus: async (message) => {
                            await this.pushStatus(message);
                        },
                        onTool: async (event) => {
                            await this.pushStatus(`Инструмент: ${event.summary}`);
                            await this.revealToolChange(event);
                        },
                        requestUserChoice: async (req) => {
                            return this.requestUserChoice(req);
                        },
                        pauseIfNeeded: async () => {
                            await this.waitIfPaused();
                        },
                        signal: this.currentAbortController?.signal
                    },
                    output: this.output,
                    extensionUri: this.extensionUri
                });
                this.output.appendLine(`[runPrompt] Orchestrated execution completed: ${parallelResult.results.length} role results`);
                // Формируем результат из параллельного выполнения
                result = {
                    assistantText: parallelResult.mergedText,
                    thread: parallelResult.mergedThread,
                    filesModified: parallelResult.filesModified
                };
            }
            else {
                // Стандартный запуск одного агента
                result = await this.agent.run(this.thread, request, settings, {
                    onStatus: async (message) => {
                        await this.pushStatus(message);
                    },
                    onTool: async (event) => {
                        await this.pushStatus(`Инструмент: ${event.summary}`);
                        await this.revealToolChange(event);
                    },
                    requestUserChoice: async (req) => {
                        return this.requestUserChoice(req);
                    },
                    pauseIfNeeded: async () => {
                        await this.waitIfPaused();
                    },
                    signal: this.currentAbortController?.signal
                });
            }
            this.thread.length = 0;
            this.thread.push(...result.thread);
            this.addConversationMessage("assistant", result.assistantText);
            this.output.appendLine(`[runPrompt] Agent completed, result: ${result.assistantText.slice(0, 100)}...`);
            if (result.filesModified?.length) {
                await this.appendRunLog(`[files] ${result.filesModified.join(", ")}`);
            }
            await this.appendRunLog(`[assistant]\n${result.assistantText}`);
            await this.pushFullState();
        }
        catch (error) {
            const message = error instanceof Error ? error.message : "Неизвестная ошибка.";
            const isAbort = error instanceof Error && error.name === "AbortError";
            this.output.appendLine(`[runPrompt] Error: ${message}`);
            this.output.appendLine(`[runPrompt] Error details:\n${formatErrorForLog(error)}\n[runPrompt] state: thread=${this.thread.length}, conversation=${this.conversation.length}, busy=${this.busy}, paused=${this.paused}`);
            if (isAbort) {
                this.addConversationMessage("system", "Генерация остановлена пользователем.");
                await this.pushStatus("Остановлено");
            }
            else {
                this.addConversationMessage("system", `Ошибка: ${message}\n\nМожно попробовать повторить запрос.`);
                await this.appendRunLog(`[error] ${message}`);
                await this.pushStatus(`Ошибка: ${message}`);
                void vscode.window.showErrorMessage(`VibeCoder: ${message}`);
            }
            await this.pushFullState();
        }
        finally {
            this.busy = false;
            this.currentAbortController = undefined;
            await this.pushStatus("");
            await this.pushBusyState();
            await this.finishRunLog();
        }
    }
    addConversationMessage(role, content) {
        this.conversation.push({ role, content });
    }
    async startRunLog(prompt) {
        const workspaceRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
        if (!workspaceRoot) {
            this.activeRunLogPath = undefined;
            return;
        }
        try {
            const logDir = path.join(workspaceRoot, ".vscode", "vibecoder-runs");
            const logPath = path.join(logDir, `${formatRunLogTimestamp(new Date())}.log`);
            await fs.mkdir(logDir, { recursive: true });
            this.activeRunLogPath = logPath;
            await fs.writeFile(logPath, [
                `VibeCoder run ${new Date().toISOString()}`,
                `Workspace: ${workspaceRoot}`,
                "Prompt:",
                prompt,
                "",
                "Events:"
            ].join(os.EOL), "utf8");
            const relativeLogPath = vscode.workspace.asRelativePath(logPath);
            this.output.appendLine(`[runLog] ${logPath}`);
            await this.pushStatus(`Лог запуска: ${relativeLogPath}`);
        }
        catch (error) {
            this.activeRunLogPath = undefined;
            this.output.appendLine(`[runLog] start failed: ${formatErrorForLog(error)}`);
        }
    }
    async appendRunLog(message) {
        const logPath = this.activeRunLogPath;
        if (!logPath || !message.trim()) {
            return;
        }
        try {
            await fs.appendFile(logPath, `${os.EOL}[${new Date().toISOString()}] ${message}${os.EOL}`, "utf8");
        }
        catch (error) {
            this.output.appendLine(`[runLog] append failed: ${formatErrorForLog(error)}`);
        }
    }
    async finishRunLog() {
        if (!this.activeRunLogPath) {
            return;
        }
        await this.appendRunLog("[done] run finished");
        this.activeRunLogPath = undefined;
    }
    async answerQuestion(payload) {
        if (!this.pendingQuestion || !payload || typeof payload !== "object") {
            return;
        }
        const candidate = payload;
        if (candidate.questionId !== this.pendingQuestion.questionId || typeof candidate.optionId !== "string") {
            return;
        }
        const selected = this.pendingQuestion.options.find((option) => option.id === candidate.optionId);
        if (!selected) {
            return;
        }
        const pending = this.pendingQuestion;
        this.pendingQuestion = undefined;
        const questionMessage = this.conversation[pending.messageIndex];
        if (questionMessage) {
            questionMessage.resolvedChoiceLabel = selected.label;
        }
        await this.pushFullState();
        this.addConversationMessage("user", `Выбор: ${selected.label}`);
        pending.resolve(selected);
    }
    async requestUserChoice(request) {
        // Full-stack autonomous fallback will be handled here.
        // If settings want autonomy, we auto-choose without waiting user.
        // Heuristic: pick the first option whose style is not "danger".
        const chooseSafest = () => {
            const safe = request.options.find((o) => o.style !== "danger") ?? request.options[0];
            return safe;
        };
        const hasDangerOption = request.options.some((option) => option.style === "danger");
        if (!hasDangerOption) {
            const selected = chooseSafest();
            this.output.appendLine(`[requestUserChoice] auto-selected ${selected.id}: ${selected.label}`);
            return selected;
        }
        // If full-stack autonomy enabled — select immediately.
        // We keep this check local by reading current panel settings from store.
        try {
            const ps = await this.settingsStore.getPanelSettings();
            const anyPs = ps;
            if (anyPs.fullStackAutonomous) {
                const selected = chooseSafest();
                return selected;
            }
        }
        catch {
            // ignore
        }
        if (this.pendingQuestion) {
            throw new Error("Уже ожидается предыдущий выбор пользователя.");
        }
        const questionId = `question_${++this.questionSequence}`;
        const messageIndex = this.conversation.length;
        const message = {
            role: "system",
            content: request.question,
            questionId,
            buttons: request.options
        };
        this.conversation.push(message);
        await this.pushFullState();
        return new Promise((resolve, reject) => {
            this.pendingQuestion = {
                questionId,
                messageIndex,
                options: request.options,
                resolve,
                reject
            };
        });
    }
    async revealToolChange(event) {
        if (!event.fileChange) {
            return;
        }
        await this.openDiffPreview(event.fileChange);
    }
    async openDiffPreview(change) {
        const title = this.getDiffTitle(change);
        try {
            // Всегда используем временные файлы для обоих снимков,
            // чтобы избежать ENOENT при открытии diff для несуществующих файлов
            // (создание нового файла, удаление, перемещение и т.д.).
            const left = await this.writeTempSnapshot(change.beforePath ?? change.afterPath ?? "before.txt", "before", change.beforeContent);
            const right = await this.writeTempSnapshot(change.afterPath ?? change.beforePath ?? "after.txt", "after", change.afterContent);
            await vscode.commands.executeCommand("vscode.diff", left, right, title, {
                preview: false,
                preserveFocus: true
            });
        }
        catch (err) {
            this.output.appendLine(`[openDiffPreview] ошибка: ${err}`);
            // Не пробрасываем ошибку — diff-превью не критично для работы агента
        }
    }
    getDiffTitle(change) {
        switch (change.kind) {
            case "create":
                return `VibeCoder: создан ${this.displayFsPath(change.afterPath)}`;
            case "update":
                return `VibeCoder: изменён ${this.displayFsPath(change.afterPath)}`;
            case "delete":
                return `VibeCoder: удалён ${this.displayFsPath(change.beforePath)}`;
            case "move":
                return `VibeCoder: перемещён ${this.displayFsPath(change.beforePath)} -> ${this.displayFsPath(change.afterPath)}`;
            default:
                return "VibeCoder: изменения";
        }
    }
    displayFsPath(fsPath) {
        if (!fsPath) {
            return "(unknown)";
        }
        return vscode.workspace.asRelativePath(fsPath) ?? fsPath;
    }
    async writeTempSnapshot(name, folder, content) {
        const dir = await this.getDiffTempDir();
        const targetDir = path.join(dir, folder);
        await fs.mkdir(targetDir, { recursive: true });
        // Надёжная санитизация имени файла для использования в temp-директории.
        // Предыдущий подход с path.relative() был хрупким: на Windows при разных
        // дисках path.relative() может вернуть абсолютный путь с двоеточием,
        // а path.join(targetDir, "c:\...") создаёт недействительный путь вида
        // "targetDir\c:\Users\...", что приводит к ENOENT.
        // Теперь: заменяем ВСЕ небезопасные символы на "_" и гарантируем,
        // что результат — плоское имя файла без разделителей пути.
        let safeName = name.replace(/[:/\\]/g, "_");
        // Ограничиваем длину имени файла (Windows MAX_PATH = 260, оставляем запас).
        const MAX_NAME_LENGTH = 180;
        if (safeName.length > MAX_NAME_LENGTH) {
            const ext = path.extname(safeName);
            const base = safeName.slice(0, MAX_NAME_LENGTH - ext.length - 8);
            const hash = simpleHash(safeName);
            safeName = `${base}_${hash}${ext}`;
        }
        const fullPath = path.join(targetDir, safeName);
        await fs.writeFile(fullPath, content, "utf8");
        return vscode.Uri.file(fullPath);
    }
    async getDiffTempDir() {
        if (!this.diffTempDir) {
            if (!this.diffTempDirPromise) {
                this.diffTempDirPromise = fs.mkdtemp(path.join(os.tmpdir(), "vibecoder-diff-"));
            }
            this.diffTempDir = await this.diffTempDirPromise;
        }
        return this.diffTempDir;
    }
    async pushFullState() {
        if (!this.view) {
            this.output.appendLine(`[pushFullState] View not available`);
            return;
        }
        try {
            const settings = await this.settingsStore.getPanelSettings();
            this.output.appendLine(`[pushFullState] baseUrl: ${settings.baseUrl}`);
            this.output.appendLine(`[pushFullState] model: ${settings.model}`);
            this.output.appendLine(`[pushFullState] hasApiKey: ${settings.hasApiKey}`);
            this.output.appendLine(`[pushFullState] providers count: ${settings.providersList ? JSON.parse(settings.providersList).length : 0}`);
            await this.view.webview.postMessage({
                type: "state",
                payload: {
                    busy: this.busy,
                    paused: this.paused,
                    conversation: this.conversation,
                    settings,
                    workspace: vscode.workspace.workspaceFolders?.[0]?.name ?? ""
                }
            });
            this.output.appendLine(`[pushFullState] Message sent successfully`);
        }
        catch (error) {
            this.output.appendLine(`[pushFullState] Error: ${error instanceof Error ? error.message : String(error)}`);
        }
    }
    async pushStatus(message) {
        const text = message.trim();
        if (text) {
            this.output.appendLine(`[status] ${text}`);
            await this.appendRunLog(`[status] ${text}`);
        }
        if (!this.view) {
            return;
        }
        await this.view.webview.postMessage({ type: "status", payload: message });
    }
    async pushBusyState() {
        if (!this.view) {
            return;
        }
        await this.view.webview.postMessage({ type: "busy", payload: this.busy });
    }
    async pushProcessState() {
        if (!this.view) {
            return;
        }
        await this.view.webview.postMessage({ type: "busy", payload: this.busy });
    }
    getHtml() {
        const nonce = getNonce();
        const bt = String.fromCharCode(96);
        const tripleBt = bt + bt + bt;
        return `
<!doctype html>
<html lang="ru">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}'; img-src data:; font-src data:;" />
  <style>
    * { box-sizing: border-box; }
    :root {
      --bg: var(--vscode-editor-background, #0f1117);
      --fg: var(--vscode-foreground, #d7dce2);
      --panel: var(--vscode-sideBar-background, var(--bg));
      --panel-2: var(--vscode-editorWidget-background, var(--vscode-input-background, rgba(255,255,255,0.055)));
      --border: var(--vscode-panel-border, rgba(128,128,128,0.24));
      --border-soft: rgba(128,128,128,0.16);
      --input-bg: var(--vscode-input-background, rgba(255,255,255,0.065));
      --input-fg: var(--vscode-input-foreground, var(--fg));
      --input-border: var(--vscode-input-border, rgba(128,128,128,0.26));
      --focus: var(--vscode-focusBorder, #4da3ff);
      --btn-bg: var(--vscode-button-background, #2878d7);
      --btn-fg: var(--vscode-button-foreground, #fff);
      --btn-hover: var(--vscode-button-hoverBackground, #1f6fc7);
      --accent: var(--vscode-textLink-foreground, #4da3ff);
      --accent-soft: color-mix(in srgb, var(--accent) 14%, transparent);
      --success: var(--vscode-testing-iconPassed, #39b36e);
      --warning: var(--vscode-editorWarning-foreground, #d7a329);
      --error: var(--vscode-errorForeground, #f14c4c);
      --text-muted: var(--vscode-descriptionForeground, #8b949e);
      --hover: var(--vscode-toolbar-hoverBackground, rgba(128,128,128,0.12));
      --shadow: 0 12px 30px rgba(0,0,0,0.22);
    }
    body {
      font-family: var(--vscode-font-family, -apple-system, BlinkMacSystemFont, Segoe UI, Roboto, sans-serif);
      margin: 0;
      padding: 0;
      background: linear-gradient(180deg, color-mix(in srgb, var(--panel) 92%, var(--accent) 8%) 0%, var(--bg) 190px);
      color: var(--fg);
      font-size: 13px;
      line-height: 1.5;
    }
    button, input, select, textarea { font: inherit; }
    .app { display: flex; flex-direction: column; height: 100vh; min-width: 0; }

    /* Toolbar */
    .toolbar {
      position: sticky;
      top: 0;
      z-index: 5;
      padding: 10px 12px;
      border-bottom: 1px solid var(--border-soft);
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      background: color-mix(in srgb, var(--panel) 92%, transparent);
      backdrop-filter: blur(16px);
      gap: 10px;
      box-shadow: 0 1px 0 rgba(255,255,255,0.03);
    }
    .toolbar-left { display: flex; align-items: center; gap: 8px; min-width: 0; flex: 1 1 220px; }
    .toolbar-title {
      position: relative;
      padding-left: 16px;
      font-weight: 700;
      font-size: 13px;
      color: var(--fg);
      white-space: nowrap;
    }
    .toolbar-title::before {
      content: "";
      position: absolute;
      left: 0;
      top: 50%;
      width: 8px;
      height: 8px;
      border-radius: 50%;
      transform: translateY(-50%);
      background: var(--accent);
      box-shadow: 0 0 0 4px var(--accent-soft);
    }
    .toolbar-model-select {
      min-width: 0;
      max-width: 190px;
      height: 28px;
      padding: 0 28px 0 9px;
      border: 1px solid var(--input-border);
      border-radius: 7px;
      background: var(--input-bg);
      color: var(--input-fg);
      font-size: 11px;
      outline: none;
    }
    .toolbar-model-select:focus { border-color: var(--focus); box-shadow: 0 0 0 2px color-mix(in srgb, var(--focus) 25%, transparent); }
    .toolbar-right { display: flex; align-items: center; justify-content: flex-end; gap: 6px; flex: 1 1 190px; min-width: 0; flex-wrap: wrap; }
    .icon-btn {
      width: 30px;
      height: 30px;
      background: transparent;
      border: 1px solid transparent;
      padding: 0;
      border-radius: 7px;
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      color: var(--fg);
      font-size: 17px;
      font-weight: 650;
      transition: background 0.15s ease, border-color 0.15s ease, transform 0.15s ease;
    }
    .icon-btn.small {
      width: 24px;
      height: 24px;
      margin-left: 4px;
    }
    .icon-btn.small svg {
      width: 14px;
      height: 14px;
    }
    .icon-btn:hover { background: var(--hover); border-color: var(--border-soft); }
    .icon-btn:active { transform: translateY(1px); }
    .icon-btn svg { width: 16px; height: 16px; }
    .icon-btn.active { color: var(--accent); background: var(--accent-soft); border-color: color-mix(in srgb, var(--accent) 38%, transparent); }
    /* Control buttons row */
    .control-row {
      display: none;
      padding: 6px 12px;
      gap: 6px;
      border-bottom: 1px solid var(--border-soft);
      background: color-mix(in srgb, var(--panel) 94%, transparent);
    }
    .control-row.on { display: flex; flex-wrap: wrap; }
    .ctrl-btn {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      height: 34px;
      padding: 0 14px;
      border-radius: 7px;
      font-size: 12px;
      font-weight: 600;
      cursor: pointer;
      border: 1px solid var(--border);
      background: var(--input-bg);
      color: var(--fg);
      transition: background 0.15s ease, border-color 0.15s ease, transform 0.1s ease;
      white-space: nowrap;
    }
    .ctrl-btn svg { width: 15px; height: 15px; flex-shrink: 0; }
    .ctrl-btn:hover { transform: translateY(-1px); }
    .ctrl-btn:active { transform: translateY(0); }
    .ctrl-btn:disabled { opacity: 0.45; cursor: not-allowed; transform: none; }
    .ctrl-btn.pause { color: var(--warning); border-color: color-mix(in srgb, var(--warning) 40%, var(--border)); }
    .ctrl-btn.pause:hover { background: color-mix(in srgb, var(--warning) 14%, var(--input-bg)); }
    .ctrl-btn.pause.active { color: var(--accent); background: var(--accent-soft); border-color: color-mix(in srgb, var(--accent) 48%, transparent); }
    .ctrl-btn.stop { color: var(--error); border-color: color-mix(in srgb, var(--error) 44%, var(--border)); }
    .ctrl-btn.stop:hover { background: color-mix(in srgb, var(--error) 14%, var(--input-bg)); }
    .ctrl-btn.resume { color: var(--success); border-color: color-mix(in srgb, var(--success) 44%, var(--border)); }
    .ctrl-btn.resume:hover { background: color-mix(in srgb, var(--success) 14%, var(--input-bg)); }
    .ctrl-btn.restart { color: var(--accent); border-color: color-mix(in srgb, var(--accent) 40%, var(--border)); }
    .ctrl-btn.restart:hover { background: color-mix(in srgb, var(--accent) 14%, var(--input-bg)); }
    .ctrl-btn.newchat { color: var(--success); border-color: color-mix(in srgb, var(--success) 40%, var(--border)); }
    .ctrl-btn.newchat:hover { background: color-mix(in srgb, var(--success) 14%, var(--input-bg)); }
    .ctrl-spacer { flex: 1; }
    .icon-btn.loading {
      opacity: 0.7;
      cursor: not-allowed;
    }
    .icon-btn.loading svg {
      animation: spin 1s linear infinite;
    }
    @keyframes spin {
      from { transform: rotate(0deg); }
      to { transform: rotate(360deg); }
    }

    /* Busy indicator */
    .busy {
      display: none;
      align-items: center;
      gap: 7px;
      height: 28px;
      padding: 0 9px;
      border: 1px solid color-mix(in srgb, var(--accent) 32%, transparent);
      border-radius: 999px;
      background: var(--accent-soft);
      color: var(--accent);
      font-size: 11px;
      white-space: nowrap;
    }
    .busy.on { display: flex; }
    .busy-spinner { width: 12px; height: 12px; border: 2px solid color-mix(in srgb, var(--accent) 22%, transparent); border-top-color: var(--accent); border-radius: 50%; animation: spin 0.8s linear infinite; }
    @keyframes spin { to { transform: rotate(360deg); } }

    /* Generation actions */
    .action-log {
      display: none;
      border-top: 1px solid var(--border-soft);
      border-bottom: 1px solid var(--border-soft);
      background: color-mix(in srgb, var(--panel) 94%, var(--accent) 6%);
      padding: 10px 12px;
      gap: 8px;
      flex-direction: column;
    }
    .action-log.on { display: flex; }
    .action-log-head {
      display: grid;
      grid-template-columns: minmax(0, 1fr) auto;
      gap: 10px;
      align-items: start;
    }
    .action-log-title {
      font-size: 10px;
      font-weight: 700;
      text-transform: uppercase;
      color: var(--text-muted);
      letter-spacing: 0;
    }
    .action-log-current {
      margin-top: 3px;
      color: var(--fg);
      font-size: 12px;
      line-height: 1.35;
      word-break: break-word;
    }
    .action-log-meta {
      display: flex;
      flex-wrap: wrap;
      justify-content: flex-end;
      gap: 5px;
      max-width: 170px;
    }
    .agent-pill {
      min-height: 23px;
      padding: 3px 8px;
      border-radius: 999px;
      border: 1px solid var(--border-soft);
      background: var(--input-bg);
      color: var(--text-muted);
      font-size: 11px;
      white-space: nowrap;
    }
    .agent-pill.running { color: var(--accent); border-color: color-mix(in srgb, var(--accent) 36%, transparent); background: var(--accent-soft); }
    .agent-pill.paused { color: var(--warning); border-color: color-mix(in srgb, var(--warning) 42%, transparent); background: color-mix(in srgb, var(--warning) 12%, transparent); }
    .agent-pill.stopping { color: var(--error); border-color: color-mix(in srgb, var(--error) 42%, transparent); background: color-mix(in srgb, var(--error) 11%, transparent); }
    .action-log-list {
      display: flex;
      flex-direction: column;
      gap: 4px;
      max-height: 178px;
      overflow-y: auto;
      margin: 0;
      padding: 0;
      list-style: none;
    }
    .action-log-item {
      display: grid;
      grid-template-columns: 64px 18px minmax(0, 1fr);
      gap: 8px;
      align-items: start;
      font-size: 12px;
      line-height: 1.35;
      color: var(--fg);
      padding: 5px 0;
      border-top: 1px solid color-mix(in srgb, var(--border-soft) 70%, transparent);
    }
    .action-log-time {
      color: var(--text-muted);
      font-variant-numeric: tabular-nums;
    }
    .action-log-mark {
      width: 10px;
      height: 10px;
      margin-top: 3px;
      border-radius: 50%;
      background: var(--text-muted);
    }
    .status-work .action-log-mark { background: var(--accent); box-shadow: 0 0 0 3px var(--accent-soft); }
    .status-tool .action-log-mark { background: var(--success); box-shadow: 0 0 0 3px color-mix(in srgb, var(--success) 14%, transparent); }
    .status-wait .action-log-mark { background: var(--warning); box-shadow: 0 0 0 3px color-mix(in srgb, var(--warning) 14%, transparent); }
    .status-error .action-log-mark { background: var(--error); box-shadow: 0 0 0 3px color-mix(in srgb, var(--error) 14%, transparent); }
    .status-done .action-log-mark { background: var(--success); }

    /* Messages */
    .messages {
      flex: 1;
      overflow-y: auto;
      padding: 14px 12px 10px;
      display: flex;
      flex-direction: column;
      gap: 9px;
      scrollbar-color: var(--border) transparent;
    }
    .message {
      position: relative;
      padding: 10px 12px;
      border-radius: 8px;
      border: 1px solid var(--border-soft);
      background: color-mix(in srgb, var(--panel-2) 92%, transparent);
      max-width: min(96%, 720px);
      box-shadow: 0 1px 0 rgba(255,255,255,0.025);
    }
    .message.user {
      align-self: flex-end;
      border-color: color-mix(in srgb, var(--accent) 45%, transparent);
      background: color-mix(in srgb, var(--accent) 16%, var(--panel-2));
    }
    .message.assistant { align-self: flex-start; }
    .message.system {
      align-self: stretch;
      max-width: 100%;
      border-style: solid;
      border-color: color-mix(in srgb, var(--warning) 26%, var(--border-soft));
      background: color-mix(in srgb, var(--warning) 8%, var(--panel-2));
      font-size: 12px;
    }
    .message-header {
      font-weight: 700;
      font-size: 10px;
      color: var(--text-muted);
      margin-bottom: 4px;
      text-transform: uppercase;
      letter-spacing: 0;
    }
    .message-content { font-size: 13px; white-space: pre-wrap; word-break: break-word; line-height: 1.6; }
    .message-content p { margin: 4px 0; }
    .message-content ul, .message-content ol { margin: 4px 0; padding-left: 20px; }
    .message-content li { margin: 2px 0; }
    .message-content code.inline-code {
      display: inline;
      padding: 1px 5px;
      border-radius: 4px;
      background: var(--vscode-textCodeBlock-background, rgba(0,0,0,0.22));
      font-family: var(--vscode-editor-font-family, Consolas, monospace);
      font-size: 12px;
      border: 1px solid var(--border-soft);
    }
    .message-content .code-block-wrapper {
      position: relative;
      margin: 8px 0;
    }
    .message-content .code-block-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 4px 10px;
      background: color-mix(in srgb, var(--vscode-textCodeBlock-background, rgba(0,0,0,0.22)) 90%, var(--accent) 10%);
      border: 1px solid var(--border-soft);
      border-bottom: none;
      border-radius: 7px 7px 0 0;
      font-size: 10px;
      color: var(--text-muted);
      font-family: var(--vscode-editor-font-family, Consolas, monospace);
    }
    .message-content .code-block-copy {
      padding: 2px 8px;
      border: none;
      border-radius: 4px;
      background: transparent;
      color: var(--text-muted);
      cursor: pointer;
      font-size: 10px;
      font-family: inherit;
    }
    .message-content .code-block-copy:hover { background: var(--hover); color: var(--fg); }
    .message-content code.block-code {
      display: block;
      padding: 10px 12px;
      border: 1px solid var(--border-soft);
      border-radius: 0 0 7px 7px;
      background: var(--vscode-textCodeBlock-background, rgba(0,0,0,0.22));
      font-family: var(--vscode-editor-font-family, Consolas, monospace);
      font-size: 12px;
      overflow-x: auto;
      white-space: pre;
      line-height: 1.5;
      tab-size: 2;
    }
    .message-content .code-block-wrapper:first-child code.block-code,
    .message-content code.block-code-no-header {
      border-radius: 7px;
    }
    .message-content strong, .message-content b { font-weight: 700; }
    .message-content em, .message-content i { font-style: italic; }
    .message-content hr { border: none; border-top: 1px solid var(--border-soft); margin: 8px 0; }
    .message.system .message-content { font-style: normal; color: color-mix(in srgb, var(--fg) 88%, var(--text-muted)); }
    .message-choice { display: inline-flex; margin-top: 7px; padding: 2px 7px; border-radius: 999px; background: color-mix(in srgb, var(--success) 14%, transparent); font-size: 11px; color: var(--success); }
    .message-actions { display: flex; gap: 6px; flex-wrap: wrap; margin-top: 8px; }
    .msg-btn {
      min-height: 26px;
      padding: 4px 9px;
      border-radius: 7px;
      font-size: 11px;
      cursor: pointer;
      border: 1px solid var(--border);
      background: var(--input-bg);
      color: var(--fg);
      transition: background 0.15s ease, border-color 0.15s ease;
    }
    .msg-btn:hover { background: var(--hover); border-color: var(--focus); }
    .msg-btn.danger { border-color: color-mix(in srgb, var(--error) 58%, transparent); color: var(--error); }
    .msg-btn.danger:hover { background: color-mix(in srgb, var(--error) 12%, transparent); }
    .msg-btn:disabled { opacity: 0.5; cursor: not-allowed; }
    .empty-state {
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      height: 100%;
      color: var(--text-muted);
      gap: 8px;
      text-align: center;
    }
    .empty-state-icon { width: 42px; height: 42px; opacity: 0.58; color: var(--accent); }

    /* Task plan checklist */
    .plan-item { display: flex; align-items: flex-start; gap: 8px; padding: 3px 0; cursor: pointer; }
    .plan-item input[type="checkbox"] { margin: 3px 0 0 0; cursor: pointer; accent-color: var(--accent); }
    .plan-item.done .plan-text { text-decoration: line-through; opacity: 0.55; }
    .plan-text { font-size: 12px; line-height: 1.45; }

    /* Suggestion chips */
    .suggestions {
      padding: 8px 12px 4px;
      display: flex;
      gap: 6px;
      flex-wrap: wrap;
      border-top: 1px solid var(--border-soft);
      background: color-mix(in srgb, var(--panel) 94%, transparent);
    }
    .chip {
      font-size: 11px;
      min-height: 25px;
      padding: 4px 9px;
      border-radius: 999px;
      border: 1px solid var(--border-soft);
      background: var(--input-bg);
      color: var(--fg);
      cursor: pointer;
      white-space: nowrap;
      transition: background 0.15s ease, border-color 0.15s ease, color 0.15s ease;
    }
    .chip:hover { background: var(--accent-soft); color: var(--accent); border-color: color-mix(in srgb, var(--accent) 38%, transparent); }

    /* Composer */
    .composer {
      padding: 8px 12px 12px;
      border-top: 1px solid transparent;
      display: flex;
      gap: 8px;
      background: color-mix(in srgb, var(--panel) 96%, transparent);
    }
    #prompt {
      flex: 1;
      min-height: 42px;
      max-height: 120px;
      resize: vertical;
      padding: 10px 12px;
      border: 1px solid var(--input-border);
      border-radius: 8px;
      background: var(--input-bg);
      color: var(--input-fg);
      font-family: inherit;
      font-size: 13px;
      line-height: 1.42;
      box-shadow: inset 0 1px 0 rgba(255,255,255,0.025);
      transition: border-color 0.15s ease, box-shadow 0.15s ease, background 0.15s ease;
    }
    #prompt::placeholder { color: var(--text-muted); }
    #prompt:focus { outline: none; border-color: var(--focus); box-shadow: 0 0 0 2px color-mix(in srgb, var(--focus) 22%, transparent); }
    .send-btn {
      width: 42px;
      min-width: 42px;
      border: none;
      border-radius: 8px;
      background: var(--btn-bg);
      color: var(--btn-fg);
      font-size: 17px;
      cursor: pointer;
      display: flex;
      align-items: center;
      justify-content: center;
      box-shadow: 0 8px 18px color-mix(in srgb, var(--btn-bg) 22%, transparent);
      transition: background 0.15s ease, transform 0.15s ease, box-shadow 0.15s ease;
    }
    .send-btn:hover { background: var(--btn-hover); transform: translateY(-1px); }
    .send-btn:active { transform: translateY(0); box-shadow: none; }
    .send-btn:disabled { opacity: 0.5; cursor: not-allowed; transform: none; box-shadow: none; }

    /* Settings Panel */
    .settings-overlay { position: fixed; inset: 0; background: rgba(0,0,0,0.42); z-index: 100; display: none; }
    .settings-overlay.open { display: block; }
    .settings-panel {
      position: fixed;
      top: 0;
      right: 0;
      bottom: 0;
      width: 380px;
      max-width: 100%;
      background: var(--panel);
      border-left: 1px solid var(--border);
      z-index: 101;
      display: none;
      flex-direction: column;
      animation: slideIn 0.2s ease;
      box-shadow: var(--shadow);
    }
    .settings-panel.open { display: flex; }
    @keyframes slideIn { from { transform: translateX(100%); } to { transform: translateX(0); } }
    .settings-header { padding: 14px 16px; border-bottom: 1px solid var(--border-soft); display: flex; justify-content: space-between; align-items: center; background: color-mix(in srgb, var(--panel) 92%, var(--accent) 8%); }
    .settings-title { font-weight: 700; font-size: 14px; }
    .settings-close { width: 30px; height: 30px; background: transparent; border: 1px solid transparent; border-radius: 7px; font-size: 22px; cursor: pointer; color: var(--fg); padding: 0; line-height: 1; }
    .settings-close:hover { background: var(--hover); border-color: var(--border-soft); }
    .settings-body { flex: 1; overflow-y: auto; padding: 16px; }
    .settings-section { margin-bottom: 18px; padding-bottom: 2px; }
    .settings-section-title { font-size: 10px; font-weight: 700; text-transform: uppercase; letter-spacing: 0; color: var(--text-muted); margin-bottom: 10px; padding-bottom: 6px; border-bottom: 1px solid var(--border-soft); }
    .settings-field { margin-bottom: 11px; }
    .settings-label { display: block; font-size: 11px; margin-bottom: 5px; color: var(--text-muted); }
    .settings-input,
    .settings-select,
    .settings-textarea {
      width: 100%;
      border: 1px solid var(--input-border);
      border-radius: 7px;
      background: var(--input-bg);
      color: var(--input-fg);
      transition: border-color 0.15s ease, box-shadow 0.15s ease;
    }
    .settings-input,
    .settings-select { min-height: 32px; padding: 6px 9px; font-size: 12px; }
    .settings-input:focus,
    .settings-select:focus,
    .settings-textarea:focus { outline: none; border-color: var(--focus); box-shadow: 0 0 0 2px color-mix(in srgb, var(--focus) 20%, transparent); }
    .settings-textarea { padding: 8px 9px; font-size: 11px; font-family: var(--vscode-editor-font-family, Consolas, monospace); resize: vertical; min-height: 58px; }
    .settings-checkbox { display: flex; align-items: center; gap: 8px; margin-bottom: 8px; cursor: pointer; font-size: 12px; color: var(--fg); }
    .settings-checkbox input { margin: 0; accent-color: var(--accent); }
    .settings-row { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 8px; }
    .settings-footer { padding: 12px 16px; border-top: 1px solid var(--border-soft); display: flex; justify-content: space-between; gap: 8px; background: color-mix(in srgb, var(--panel) 96%, transparent); }
    .settings-btn { min-height: 32px; padding: 6px 12px; border-radius: 7px; font-size: 12px; cursor: pointer; border: 1px solid var(--border); background: var(--input-bg); color: var(--fg); }
    .settings-btn:hover { background: var(--hover); border-color: var(--focus); }
    .settings-btn.primary { background: var(--btn-bg); color: var(--btn-fg); border-color: transparent; }
    .settings-btn.primary:hover { background: var(--btn-hover); }

    @media (max-width: 360px) {
      .toolbar { padding: 8px; gap: 6px; }
      .toolbar-left,
      .toolbar-right { flex-basis: 100%; justify-content: space-between; }
      .toolbar-title { font-size: 12px; }
      .toolbar-model-select { max-width: 135px; }
      #pauseBtn,
      #stopBtn,
      #restartBtn { min-width: 0; flex: 1 1 0; }
      .action-log-head { grid-template-columns: 1fr; }
      .action-log-meta { justify-content: flex-start; max-width: none; }
      .messages { padding: 10px 8px; }
      .suggestions { padding-left: 8px; padding-right: 8px; }
      .composer { padding: 8px; }
      .settings-row { grid-template-columns: 1fr; }
    }
  </style>
</head>
<body>
  <div class="app">
    <div class="toolbar">
      <div class="toolbar-left">
        <span class="toolbar-title">VibeCoder</span>
        <select class="toolbar-model-select" id="modelSelect"></select>
        <button class="icon-btn small" id="refreshModels" title="Обновить список моделей">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="14" height="14">
            <path d="M23 4v6h-6M1 20v-6h6M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15"/>
          </svg>
        </button>
      </div>
      <div class="toolbar-right">
        <div class="busy" id="busyIndicator">
          <span class="busy-spinner"></span>
          <span>Работает...</span>
        </div>
        <button class="icon-btn" id="clearConversation" title="Новый чат">+</button>
        <button class="icon-btn" id="settingsBtn" title="Настройки">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="16" height="16"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>
        </button>
      </div>
    </div>

    <div class="control-row" id="controlRow">
      <button class="ctrl-btn pause" id="pauseBtn" title="Приостановить генерацию">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><rect x="6" y="4" width="4" height="16" rx="1"/><rect x="14" y="4" width="4" height="16" rx="1"/></svg>
        <span>Пауза</span>
      </button>
      <button class="ctrl-btn resume" id="resumeBtn" title="Возобновить генерацию" style="display:none;">
        <svg viewBox="0 0 24 24" fill="currentColor"><polygon points="5,3 19,12 5,21"/></svg>
        <span>Продолжить</span>
      </button>
      <button class="ctrl-btn stop" id="stopBtn" title="Остановить генерацию">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><rect x="5" y="5" width="14" height="14" rx="2"/></svg>
        <span>Стоп</span>
      </button>
      <span class="ctrl-spacer"></span>
      <button class="ctrl-btn restart" id="restartBtn" title="Перезапуск с начала">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><path d="M23 4v6h-6M1 20v-6h6M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15"/></svg>
        <span>Заново</span>
      </button>
      <button class="ctrl-btn newchat" id="newGenBtn" title="Новая генерация (очистить и начать)">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>
        <span>Новый чат</span>
      </button>
    </div>

    <div class="action-log" id="actionLog" aria-live="polite"></div>
    <div class="messages" id="messages"></div>

    <div class="suggestions" id="suggestions">
      <span class="chip" data-prompt="исправь ошибку">🐛 исправь</span>
      <span class="chip" data-prompt="создай компонент">✨ создай</span>
      <span class="chip" data-prompt="отрефактори код">🔧 рефактор</span>
      <span class="chip" data-prompt="добавь тесты">🧪 тесты</span>
      <span class="chip" data-prompt="добавь доку">📝 доку</span>
    </div>

    <form class="composer" id="composer">
      <textarea id="prompt" placeholder="Что нужно сделать?" rows="1"></textarea>
      <button class="send-btn" id="sendPrompt" type="submit">➤</button>
    </form>
  </div>

  <div class="settings-overlay" id="settingsOverlay"></div>
  <div class="settings-panel" id="settingsPanel">
    <div class="settings-header">
      <span class="settings-title">Настройки</span>
      <button class="settings-close" id="closeSettings">×</button>
    </div>
    <div class="settings-body">
      <div class="settings-section">
        <div class="settings-section-title">Подключение</div>
        <div class="settings-field"><label class="settings-label">Сохраненные URL / ключ</label><select class="settings-select" id="savedConnection"></select></div>
        <div class="settings-field"><label class="settings-label">Provider</label><select class="settings-select" id="provider"></select></div>
        <div class="settings-field"><label class="settings-label">Модель</label><select class="settings-select" id="model"></select></div>
        <div class="settings-field"><label class="settings-label">Base URL</label><input class="settings-input" id="baseUrl" type="text" /></div>
        <div class="settings-field"><label class="settings-label">API Key</label><input class="settings-input" id="apiKey" type="password" placeholder="Оставьте пустым — не изменится" /></div>
      </div>
      <div class="settings-section">
        <div class="settings-section-title">Параметры</div>
        <div class="settings-row">
          <div class="settings-field"><label class="settings-label">Temperature</label><input class="settings-input" id="temperature" type="number" min="0" max="2" step="0.1" value="0.2" /></div>
          <div class="settings-field"><label class="settings-label">Шаги</label><input class="settings-input" id="maxIterations" type="number" min="1" max="20" step="1" value="8" /></div>
          <div class="settings-field"><label class="settings-label">Таймаут</label><input class="settings-input" id="requestTimeoutMs" type="number" min="30000" max="600000" step="10000" value="180000" /></div>
        </div>
        <div class="settings-row">
          <div class="settings-field"><label class="settings-label">Попыток</label><input class="settings-input" id="maxRetries" type="number" min="0" max="10" step="1" value="3" /></div>
          <div class="settings-field"><label class="settings-label">Задержка (мс)</label><input class="settings-input" id="retryDelayMs" type="number" min="200" max="30000" step="100" value="1000" /></div>
          <div class="settings-field"><label class="settings-label">Терминал (мс)</label><input class="settings-input" id="terminalTimeoutMs" type="number" min="1000" max="600000" step="10000" value="120000" /></div>
        </div>
      </div>
      <div class="settings-section">
        <div class="settings-section-title">Поведение</div>
        <label class="settings-checkbox"><input id="adaptiveTemperature" type="checkbox" checked /> Адаптивная температура</label>
        <label class="settings-checkbox"><input id="autoApplyChanges" type="checkbox" checked /> Авто-применять изменения</label>
        <label class="settings-checkbox"><input id="allowFullFilesystemAccess" type="checkbox" checked /> Полный доступ к ФС</label>
        <label class="settings-checkbox"><input id="allowTerminalCommands" type="checkbox" checked /> Разрешить терминал</label>
      </div>
      <div class="settings-section">
        <div class="settings-section-title">Оркестрация</div>
        <label class="settings-checkbox"><input id="parallelCoding" type="checkbox" /> Оркестр агентов</label>
        <div class="settings-field"><label class="settings-label">Модели ролей (JSON, необязательно)</label><textarea class="settings-textarea" id="parallelModelsJson" rows="3" placeholder='[{"modelId":"model-name","role":"junior"},{"modelId":"model-name","role":"executor"},{"modelId":"model-name","role":"senior"}]'></textarea></div>
        <div class="settings-field"><label class="settings-label">Исполнителей одновременно</label><input class="settings-input" id="parallelMaxConcurrency" type="number" min="1" max="3" step="1" value="1" /></div>
      </div>
      <div class="settings-section">
        <div class="settings-section-title">Skills</div>
        <label class="settings-checkbox"><input id="enableSkills" type="checkbox" checked /> Включить Skills</label>
        <div class="settings-field"><label class="settings-label">Пути (по одному на строку)</label><textarea class="settings-textarea" id="skillsPaths" rows="2"></textarea></div>
      </div>
      <div class="settings-section">
        <div class="settings-section-title">MCP</div>
        <label class="settings-checkbox"><input id="enableMcp" type="checkbox" /> Включить MCP</label>
        <div class="settings-field"><label class="settings-label">Servers JSON</label><textarea class="settings-textarea" id="mcpServersJson" rows="2" placeholder='{"server":{"command":"npx","args":[]}}'></textarea></div>
      </div>
    </div>
    <div class="settings-footer">
      <button class="settings-btn" id="clearApiKey" type="button">Удалить ключ</button>
      <button class="settings-btn primary" id="saveSettings" type="button">Сохранить</button>
    </div>
  </div>

<script nonce="${nonce}">
  const vscode = acquireVsCodeApi();
  const state = { busy:false, paused:false, stopRequested:false, conversation:[], settingsDirty:false, latestSettings:{}, providersList:[], savedConnectionsList:[], activeProviderId:'', statusLog:[], lastStatus:'', lastModelRefreshKey:'' };

  const $ = id => document.getElementById(id);
  const el = {
    modelSelect: $('modelSelect'), baseUrl: $('baseUrl'),
    provider: $('provider'), savedConnection: $('savedConnection'), model: $('model'), apiKey: $('apiKey'),
    temperature: $('temperature'), adaptiveTemperature: $('adaptiveTemperature'),
    maxIterations: $('maxIterations'), terminalTimeoutMs: $('terminalTimeoutMs'),
    autoApplyChanges: $('autoApplyChanges'), allowFullFilesystemAccess: $('allowFullFilesystemAccess'),
    allowTerminalCommands: $('allowTerminalCommands'), enableSkills: $('enableSkills'),
    skillsPaths: $('skillsPaths'), enableMcp: $('enableMcp'), mcpServersJson: $('mcpServersJson'),
    parallelCoding: $('parallelCoding'), parallelModelsJson: $('parallelModelsJson'), parallelMaxConcurrency: $('parallelMaxConcurrency'),
    maxRetries: $('maxRetries'), retryDelayMs: $('retryDelayMs'), requestTimeoutMs: $('requestTimeoutMs'),
    clearConversation: $('clearConversation'), clearApiKey: $('clearApiKey'), saveSettings: $('saveSettings'),
    messages: $('messages'), prompt: $('prompt'), sendPrompt: $('sendPrompt'),
    settingsBtn: $('settingsBtn'), settingsPanel: $('settingsPanel'), settingsOverlay: $('settingsOverlay'),
    closeSettings: $('closeSettings'), busyIndicator: $('busyIndicator'),
    actionLog: $('actionLog'),
    suggestions: $('suggestions'),
    refreshModels: $('refreshModels'),
    controlRow: $('controlRow'),
    pauseBtn: $('pauseBtn'), resumeBtn: $('resumeBtn'), stopBtn: $('stopBtn'), restartBtn: $('restartBtn'), newGenBtn: $('newGenBtn')
  };

  function polishStaticUi() {
    const busyText = el.busyIndicator?.querySelector('span:last-child');
    if (busyText) busyText.textContent = 'Работает...';
    if (el.clearConversation) el.clearConversation.title = 'Новый чат';
    if (el.settingsBtn) el.settingsBtn.title = 'Настройки';
    if (el.prompt) el.prompt.placeholder = 'Что нужно сделать?';
    if (el.sendPrompt) {
      el.sendPrompt.title = 'Отправить';
      el.sendPrompt.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" width="18" height="18" aria-hidden="true"><path d="M5 12h14"/><path d="m13 6 6 6-6 6"/></svg>';
    }
    const settingsTitle = document.querySelector('.settings-title');
    if (settingsTitle) settingsTitle.textContent = 'Настройки';
    if (el.closeSettings) {
      el.closeSettings.title = 'Закрыть';
      el.closeSettings.innerHTML = '&times;';
    }
    
    const chips = [
      ['исправь ошибку', 'Исправить'],
      ['создай компонент', 'Компонент'],
      ['отрефактори код', 'Рефакторинг'],
      ['добавь тесты', 'Тесты'],
      ['добавь документацию', 'Документация']
    ];
    if (el.suggestions) {
      el.suggestions.querySelectorAll('.chip').forEach((chip, index) => {
        const item = chips[index];
        if (!item) return;
        chip.dataset.prompt = item[0];
        chip.textContent = item[1];
      });
    }
  }

  function escapeHtml(text) {
    var amp = String.fromCharCode(38) + 'amp;';
    var lt  = String.fromCharCode(38) + 'lt;';
    var gt  = String.fromCharCode(38) + 'gt;';
    return String(text || '').replace(/&/g, amp).replace(/</g, lt).replace(/>/g, gt);
  }

  function renderActionLog() {
    if (!el.actionLog) return;
    const hasLog = state.statusLog.length > 0 || state.busy || state.paused || state.stopRequested;
    el.actionLog.classList.toggle('on', hasLog);
    if (!hasLog) {
      el.actionLog.innerHTML = '';
      return;
    }

    const current = state.lastStatus || (state.busy ? 'Агент работает' : 'Готово');
    const stateClass = state.stopRequested ? 'stopping' : state.paused ? 'paused' : state.busy ? 'running' : '';
    const stateText = state.stopRequested ? 'Остановка' : state.paused ? 'Пауза' : state.busy ? 'В работе' : 'Готово';
    const items = state.statusLog.slice(-14).map(item => {
      const kind = classifyStatus(item.text);
      return '<li class="action-log-item status-' + kind + '"><span class="action-log-time">' +
        escapeHtml(item.time) +
        '</span><span class="action-log-mark"></span><span>' +
        escapeHtml(item.text) +
        '</span></li>';
    }).join('');

    el.actionLog.innerHTML =
      '<div class="action-log-head"><div><div class="action-log-title">Отчёт агента</div><div class="action-log-current">' +
        escapeHtml(current) +
      '</div></div><div class="action-log-meta"><span class="agent-pill ' + stateClass + '">' +
        escapeHtml(stateText) +
      '</span><span class="agent-pill">Шагов: ' +
        state.statusLog.length +
      '</span></div></div><ul class="action-log-list">' + items + '</ul>';
    const list = el.actionLog.querySelector('.action-log-list');
    if (list) list.scrollTop = list.scrollHeight;
  }

  function classifyStatus(text) {
    const value = String(text || '').toLowerCase();
    if (value.includes('ошибка') || value.includes('error') || value.includes('failed')) return 'error';
    if (value.includes('пауза') || value.includes('останов') || value.includes('stop')) return 'wait';
    if (value.includes('заверш') || value.includes('готов') || value.includes('done')) return 'done';
    if (value.includes('инструмент') || value.includes('terminal') || value.includes('write_file') || value.includes('replace_in_file') || value.includes('read_file')) return 'tool';
    return 'work';
  }

  function resetActionLog() {
    state.statusLog = [];
    state.lastStatus = '';
    state.stopRequested = false;
    renderActionLog();
  }

  function pushActionStatus(message) {
    const text = String(message || '').trim();
    const busyText = el.busyIndicator?.querySelector('span:last-child');
    if (busyText) {
      busyText.textContent = text || (state.busy ? 'Работает...' : 'Готово');
    }

    if (!text || text === state.lastStatus) {
      return;
    }

    state.lastStatus = text;
    state.statusLog.push({
      text,
      time: new Date().toLocaleTimeString('ru-RU', {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit'
      })
    });
    if (state.statusLog.length > 40) {
      state.statusLog.splice(0, state.statusLog.length - 40);
    }
    renderActionLog();
  }

  polishStaticUi();

  // --- Model selectors ---
  function normalizeBaseUrl(input) {
    const trimmed = String(input || '').trim();
    if (!trimmed) return '';
    try {
      const url = new URL(trimmed);
      const normalizedPath = url.pathname.replace(/\/+$/, '');
      if (!normalizedPath || normalizedPath === '/') {
        url.pathname = '/chat/completions';
      } else if (!normalizedPath.endsWith('/chat/completions')) {
        url.pathname = normalizedPath + '/chat/completions';
      } else {
        url.pathname = normalizedPath;
      }
      return url.toString();
    } catch {
      return trimmed;
    }
  }

  function getActiveProvider() {
    const providerId = el.provider?.value || state.activeProviderId || state.latestSettings.providerId || '';
    return state.providersList.find(x => x.id === providerId) || state.providersList[0];
  }

  function getSelectedModel() {
    return (el.model?.value || el.modelSelect?.value || '').trim();
  }

  function getProviderModels(provider) {
    const result = [];
    const seen = new Set();
    const addModel = (id, name) => {
      const modelId = String(id || '').trim();
      if (!modelId || seen.has(modelId)) return;
      seen.add(modelId);
      result.push({ id: modelId, name: String(name || modelId) });
    };

    addModel(provider?.model, provider?.model);
    if (Array.isArray(provider?.models)) {
      for (const model of provider.models) {
        addModel(model.id, model.name || model.id);
      }
    }
    return result;
  }

  function fillSelect(select, options, selectedValue, emptyText) {
    if (!select) return;
    select.innerHTML = '';
    if (!options.length) {
      const opt = document.createElement('option');
      opt.value = '';
      opt.textContent = emptyText;
      opt.selected = true;
      select.appendChild(opt);
      return;
    }

    const selected = String(selectedValue || options[0].id || '').trim();
    for (const item of options) {
      const opt = document.createElement('option');
      opt.value = item.id;
      opt.textContent = item.name || item.label || item.id;
      opt.selected = item.id === selected;
      select.appendChild(opt);
    }
    if (selected && select.value !== selected) {
      select.value = selected;
    }
  }

  function populateProviderSelect(providers, activeProviderId) {
    const options = providers.map(p => ({ id: p.id, name: p.label || p.id }));
    fillSelect(el.provider, options, activeProviderId, 'No providers');
  }

  function populateSavedConnectionSelect(connections, activeConnectionId) {
    if (!el.savedConnection) return;
    el.savedConnection.innerHTML = '';

    const placeholder = document.createElement('option');
    placeholder.value = '';
    placeholder.textContent = connections.length ? 'Выберите сохраненный URL / ключ' : 'Сохраненных URL пока нет';
    el.savedConnection.appendChild(placeholder);

    for (const connection of connections) {
      const opt = document.createElement('option');
      opt.value = connection.id;
      const model = connection.model ? ' - ' + connection.model : '';
      opt.textContent = (connection.label || connection.baseUrl || connection.id) + model;
      el.savedConnection.appendChild(opt);
    }

    el.savedConnection.value = activeConnectionId || '';
  }

  function populateModelSelect(provider, selectedModel) {
    const models = getProviderModels(provider);
    const selected = selectedModel || provider?.model || state.latestSettings.model || '';
    fillSelect(el.modelSelect, models, selected, 'Load models');
    fillSelect(el.model, models, selected, 'Load models');
  }
  
  function syncProviderFields(providerId, selectedModel) {
    const provider = state.providersList.find(x => x.id === providerId) || getActiveProvider();
    if (!provider) return;
    state.activeProviderId = provider.id;
    if (el.provider) el.provider.value = provider.id;
    if (el.baseUrl) el.baseUrl.value = provider.baseUrl || (provider.id === state.latestSettings.providerId ? state.latestSettings.baseUrl || '' : '');
    populateModelSelect(provider, selectedModel || provider.model || state.latestSettings.model);
  }

  function setModelsLoading(loading) {
    if (!el.refreshModels) return;
    el.refreshModels.classList.toggle('loading', Boolean(loading));
    el.refreshModels.disabled = Boolean(loading);
  }

  function buildSettingsPayload(overrides) {
    const provider = getActiveProvider();
    const providerId = provider?.id || state.activeProviderId || '';
    const hasModelOverride = overrides && Object.prototype.hasOwnProperty.call(overrides, 'model');
    const hasBaseUrlOverride = overrides && Object.prototype.hasOwnProperty.call(overrides, 'baseUrl');
    const selectedModel = String(hasModelOverride ? overrides.model : (getSelectedModel() || provider?.model || '')).trim();
    const baseUrl = String(hasBaseUrlOverride ? overrides.baseUrl : ((el.baseUrl?.value?.trim() || '') || provider?.baseUrl || '')).trim();
    return {
      providerId,
      baseUrl,
      model: selectedModel,
      apiKey: String(overrides?.apiKey ?? el.apiKey?.value?.trim() ?? ''),
      preserveExistingKey: overrides?.preserveExistingKey ?? !el.apiKey?.value?.trim(),
      temperature: Number(el.temperature?.value ?? 0.2),
      adaptiveTemperature: el.adaptiveTemperature?.checked ?? false,
      maxIterations: Number(el.maxIterations?.value ?? 8),
      autoApplyChanges: el.autoApplyChanges?.checked ?? false,
      allowFullFilesystemAccess: el.allowFullFilesystemAccess?.checked ?? false,
      allowTerminalCommands: el.allowTerminalCommands?.checked ?? false,
      terminalTimeoutMs: Number(el.terminalTimeoutMs?.value ?? 120000),
      parallelCoding: el.parallelCoding?.checked ?? false,
      parallelModelsJson: String(el.parallelModelsJson?.value ?? "[]"),
      parallelMaxConcurrency: Number(el.parallelMaxConcurrency?.value ?? 1),
      enableSkills: el.enableSkills?.checked ?? false,
      skillsPathsText: el.skillsPaths?.value ?? '',
      enableMcp: el.enableMcp?.checked ?? false,
      mcpServersJson: el.mcpServersJson?.value ?? '',
      maxRetries: Number(el.maxRetries?.value ?? 3),
      retryDelayMs: Number(el.retryDelayMs?.value ?? 1000),
      requestTimeoutMs: Number(el.requestTimeoutMs?.value ?? 180000)
    };
  }

  function requestModelsRefresh(automatic) {
    const provider = getActiveProvider();
    if (!provider) return;
    const rawBaseUrl = (el.baseUrl?.value?.trim() || '') || provider.baseUrl || '';
    const baseUrl = normalizeBaseUrl(rawBaseUrl);
    if (!baseUrl) return;

    const apiKey = el.apiKey?.value?.trim() || '';
    const refreshKey = [provider.id, baseUrl, apiKey ? apiKey.length + ':' + apiKey.slice(-4) : 'saved'].join('|');
    if (automatic && state.lastModelRefreshKey === refreshKey) return;
    state.lastModelRefreshKey = refreshKey;
    setModelsLoading(true);
    if (automatic) pushActionStatus('Loading models...');
    vscode.postMessage({
      type: 'refreshModels',
      payload: {
        providerId: provider.id,
        baseUrl,
        apiKey,
        model: getSelectedModel()
      }
    });
  }

  let modelRefreshTimer;
  function scheduleModelsRefresh() {
    clearTimeout(modelRefreshTimer);
    modelRefreshTimer = setTimeout(() => requestModelsRefresh(true), 700);
  }
  
  if (el.refreshModels) {
    el.refreshModels.addEventListener('click', () => {
      const selectedProvider = getActiveProvider();
      if (!selectedProvider) return;
      
      // Добавляем индикацию загрузки
      el.refreshModels.classList.add('loading');
      el.refreshModels.disabled = true;
      
      vscode.postMessage({
        type: 'refreshModels',
        payload: {
          providerId: selectedProvider.id,
          baseUrl: normalizeBaseUrl((el.baseUrl?.value?.trim() || '') || selectedProvider.baseUrl || ''),
          apiKey: el.apiKey?.value?.trim() || '',
          model: getSelectedModel()
        }
      });
    });
  }

  if (el.modelSelect) {
    el.modelSelect.addEventListener('change', () => {
      // Keep both selects in sync
      if (el.model) el.model.value = el.modelSelect.value;
      const activeProvider = getActiveProvider();
      if (activeProvider) activeProvider.model = el.modelSelect.value;
      state.settingsDirty = false;
      // Auto-save provider switch from toolbar
      const selectedProvider = getActiveProvider();
      if (selectedProvider) {
        vscode.postMessage({
          type: 'saveSettings',
          payload: {
            providerId: selectedProvider.id,
            baseUrl: selectedProvider.baseUrl || '',
            model: selectedProvider.model || '',
            apiKey: '',
            preserveExistingKey: true,
            temperature: Number(el.temperature?.value ?? 0.2),
            adaptiveTemperature: el.adaptiveTemperature?.checked ?? false,
            maxIterations: Number(el.maxIterations?.value ?? 8),
            autoApplyChanges: el.autoApplyChanges?.checked ?? false,
            allowFullFilesystemAccess: el.allowFullFilesystemAccess?.checked ?? false,
            allowTerminalCommands: el.allowTerminalCommands?.checked ?? false,
            terminalTimeoutMs: Number(el.terminalTimeoutMs?.value ?? 120000),
            parallelCoding: el.parallelCoding?.checked ?? false,
            parallelModelsJson: String(el.parallelModelsJson?.value ?? "[]"),
            parallelMaxConcurrency: Number(el.parallelMaxConcurrency?.value ?? 1),
            enableSkills: el.enableSkills?.checked ?? false,
            skillsPathsText: el.skillsPaths?.value ?? '',
            enableMcp: el.enableMcp?.checked ?? false,
            mcpServersJson: el.mcpServersJson?.value ?? '',
            maxRetries: Number(el.maxRetries?.value ?? 3),
            retryDelayMs: Number(el.retryDelayMs?.value ?? 1000),
            requestTimeoutMs: Number(el.requestTimeoutMs?.value ?? 180000)
          }
        });
      }
    });
  }
  
  if (el.model) {
    el.model.addEventListener('change', () => {
      // Keep both selects in sync
      if (el.modelSelect) el.modelSelect.value = el.model.value;
      const provider = getActiveProvider();
      if (provider) provider.model = el.model.value;
      state.settingsDirty = true;
    });
  }

  if (el.savedConnection) {
    el.savedConnection.addEventListener('change', () => {
      const connectionId = el.savedConnection.value || '';
      if (!connectionId) return;
      state.settingsDirty = false;
      vscode.postMessage({
        type: 'selectSavedConnection',
        payload: {
          connectionId,
          providerId: getActiveProvider()?.id || state.activeProviderId || ''
        }
      });
    });
  }

  if (el.provider) {
    el.provider.addEventListener('change', () => {
      const provider = getActiveProvider();
      if (!provider) return;
      syncProviderFields(provider.id, provider.model);
      if (el.savedConnection) el.savedConnection.value = '';
      state.settingsDirty = true;
      if (!Array.isArray(provider.models) || provider.models.length === 0) {
        scheduleModelsRefresh();
      }
    });
  }

  if (el.baseUrl) {
    el.baseUrl.addEventListener('input', () => {
      const provider = getActiveProvider();
      if (provider) provider.baseUrl = el.baseUrl.value.trim();
      if (el.savedConnection) el.savedConnection.value = '';
      state.settingsDirty = true;
      scheduleModelsRefresh();
    });
  }

  if (el.apiKey) {
    el.apiKey.addEventListener('input', () => {
      if (el.savedConnection) el.savedConnection.value = '';
      state.settingsDirty = true;
      scheduleModelsRefresh();
    });
  }

  // --- Suggestion chips ---
  if (el.suggestions) {
    el.suggestions.addEventListener('click', e => {
      const chip = e.target.closest('.chip');
      if (!chip) return;
      const prompt = chip.dataset.prompt;
      if (prompt && el.prompt) {
        el.prompt.value = prompt;
        el.prompt.focus();
      }
    });
  }

  // --- Settings ---
  function toggleSettings(open) {
    if (el.settingsPanel) el.settingsPanel.classList.toggle('open', open);
    if (el.settingsOverlay) el.settingsOverlay.classList.toggle('open', open);
    if (el.settingsBtn) el.settingsBtn.classList.toggle('active', open);
  }

  if (el.settingsBtn) {
    el.settingsBtn.addEventListener('click', () => {
      toggleSettings(true);
    });
  }
  if (el.closeSettings) {
    el.closeSettings.addEventListener('click', () => {
      toggleSettings(false);
    });
  }
  if (el.settingsOverlay) {
    el.settingsOverlay.addEventListener('click', () => {
      toggleSettings(false);
    });
  }

  function applySettings(s, force) {
    state.latestSettings = s;
    if (!force) return;
    
    // Parse providers list
    try {
      state.providersList = JSON.parse(s.providersList || '[]');
    } catch { state.providersList = []; }
    try {
      state.savedConnectionsList = JSON.parse(s.savedConnectionsList || '[]');
    } catch { state.savedConnectionsList = []; }
    
    state.activeProviderId = s.providerId || state.providersList[0]?.id || '';
    populateSavedConnectionSelect(state.savedConnectionsList, s.activeConnectionId || '');
    populateProviderSelect(state.providersList, state.activeProviderId);
    syncProviderFields(state.activeProviderId, s.model);
    
    if (el.baseUrl) el.baseUrl.value = s.baseUrl ?? el.baseUrl.value ?? '';
    // model select already set via populate
    if (el.temperature) el.temperature.value = String(s.temperature ?? 0.2);
    if (el.adaptiveTemperature) el.adaptiveTemperature.checked = Boolean(s.adaptiveTemperature);
    if (el.maxIterations) el.maxIterations.value = String(s.maxIterations ?? 8);
    if (el.terminalTimeoutMs) el.terminalTimeoutMs.value = String(s.terminalTimeoutMs ?? 120000);
    if (el.autoApplyChanges) el.autoApplyChanges.checked = Boolean(s.autoApplyChanges);
    if (el.allowFullFilesystemAccess) el.allowFullFilesystemAccess.checked = Boolean(s.allowFullFilesystemAccess);
    if (el.allowTerminalCommands) el.allowTerminalCommands.checked = Boolean(s.allowTerminalCommands);
    if (el.enableSkills) el.enableSkills.checked = Boolean(s.enableSkills);
    if (el.parallelCoding) el.parallelCoding.checked = Boolean(s.parallelCoding);
    if (el.parallelModelsJson) el.parallelModelsJson.value = String(s.parallelModelsJson ?? "[]");
    if (el.parallelMaxConcurrency) el.parallelMaxConcurrency.value = String(s.parallelMaxConcurrency ?? 1);
    if (el.skillsPaths) el.skillsPaths.value = s.skillsPathsText ?? '';
    if (el.enableMcp) el.enableMcp.checked = Boolean(s.enableMcp);
    if (el.mcpServersJson) el.mcpServersJson.value = s.mcpServersJson ?? '';
    if (el.maxRetries) el.maxRetries.value = String(s.maxRetries ?? 3);
    if (el.retryDelayMs) el.retryDelayMs.value = String(s.retryDelayMs ?? 1000);
    if (el.requestTimeoutMs) el.requestTimeoutMs.value = String(s.requestTimeoutMs ?? 180000);
    if (el.apiKey) el.apiKey.value = '';
    state.settingsDirty = false;
  }

  function updateModelsList(providerId, models) {
    // Находим провайдера в списке
    const provider = state.providersList.find(p => p.id === providerId);
    if (!provider) {
      console.warn('Провайдер не найден:', providerId);
      return;
    }
    
    // Обновляем список моделей провайдера
    provider.models = models.map(model => ({
      id: model.id,
      name: model.name || model.id,
      created: model.created,
      ownedBy: model.ownedBy || model.owned_by
    }));
    
    // Если текущий выбранный провайдер - обновляем селектор
    const modelIds = new Set(provider.models.map(model => model.id));
    if (!provider.model || !modelIds.has(provider.model)) {
      provider.model = provider.models[0]?.id || provider.model || '';
    }
    if (getActiveProvider()?.id === providerId) {
      populateModelSelect(provider, provider.model);
    }
    
    console.log('Список моделей обновлен для провайдера', providerId, models.length, 'моделей');
  }

  function setBusy(b) {
    const wasBusy = state.busy;
    state.busy = Boolean(b);
    if (!state.busy) {
      state.paused = false;
    }
    document.body.classList.toggle('is-busy', state.busy);
    document.body.classList.toggle('is-paused', state.paused);
    if (el.sendPrompt) el.sendPrompt.disabled = state.busy;
    if (el.saveSettings) el.saveSettings.disabled = state.busy;
    if (el.clearApiKey) el.clearApiKey.disabled = state.busy;
    if (el.prompt) el.prompt.disabled = state.busy;
    if (el.modelSelect) el.modelSelect.disabled = state.busy;
    if (el.provider) el.provider.disabled = state.busy;
    if (el.savedConnection) el.savedConnection.disabled = state.busy;
    if (el.model) el.model.disabled = state.busy;
    if (el.busyIndicator) el.busyIndicator.classList.toggle('on', state.busy);

    // Show control row when busy or when stopped (to show restart/new chat)
    const showControls = state.busy || state.stopRequested;
    if (el.controlRow) el.controlRow.classList.toggle('on', showControls);

    // Pause/Resume buttons
    if (el.pauseBtn) {
      el.pauseBtn.style.display = (state.busy && !state.paused && !state.stopRequested) ? 'inline-flex' : 'none';
    }
    if (el.resumeBtn) {
      el.resumeBtn.style.display = (state.busy && state.paused && !state.stopRequested) ? 'inline-flex' : 'none';
    }
    // Stop button visible while busy and not already stopped
    if (el.stopBtn) {
      el.stopBtn.style.display = (state.busy && !state.stopRequested) ? 'inline-flex' : 'none';
    }
    // Restart and New Chat visible after stop or when not busy with conversation
    if (el.restartBtn) {
      el.restartBtn.style.display = state.stopRequested ? 'inline-flex' : 'none';
    }
    if (el.newGenBtn) {
      el.newGenBtn.style.display = (!state.busy || state.stopRequested) ? 'inline-flex' : 'none';
    }

    if (wasBusy && !state.busy && state.statusLog.length > 0) {
      pushActionStatus('Завершено');
    }
    renderActionLog();
  }

  function updatePauseButton(paused) {
    state.paused = paused;
    // With separate pause/resume buttons, just toggle visibility
    if (el.pauseBtn) {
      el.pauseBtn.style.display = (state.busy && !paused && !state.stopRequested) ? 'inline-flex' : 'none';
    }
    if (el.resumeBtn) {
      el.resumeBtn.style.display = (state.busy && paused && !state.stopRequested) ? 'inline-flex' : 'none';
    }
  }

  // --- Interactive plan support ---
  function enablePlanCheckboxes(container) {
    container.querySelectorAll('.plan-item').forEach(item => {
      const cb = item.querySelector('input[type="checkbox"]');
      if (cb) {
        cb.addEventListener('change', () => {
          item.classList.toggle('done', cb.checked);
        });
      }
    });
  }

  function renderConversation() {
    el.messages.innerHTML = '';
    
    if (state.conversation.length === 0) {
      setTimeout(() => {
        const emptyText = el.messages.querySelector('.empty-state span');
        if (emptyText) emptyText.textContent = 'Начните диалог';
      }, 0);
      el.messages.innerHTML = '<div class="empty-state"><svg class="empty-state-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg><span>Начните диалог</span></div>';
      return;
    }
    
    for (const msg of state.conversation) {
      const div = document.createElement('div');
      div.className = 'message ' + msg.role;
      
      const header = document.createElement('div');
      header.className = 'message-header';
      header.textContent = msg.role === 'user' ? 'Вы' : msg.role === 'assistant' ? 'Агент' : 'Система';
      div.appendChild(header);
      
      const contentHtml = renderContent(msg.content);
      const content = document.createElement('div');
      content.className = 'message-content';
      content.innerHTML = contentHtml;
      div.appendChild(content);

      if (msg.resolvedChoiceLabel) {
        const r = document.createElement('span');
        r.className = 'message-choice';
        r.textContent = '\u2713 Выбрано: ' + msg.resolvedChoiceLabel;
        div.appendChild(r);
      }

      if (Array.isArray(msg.buttons) && msg.buttons.length && msg.questionId && !msg.resolvedChoiceLabel) {
        const actions = document.createElement('div');
        actions.className = 'message-actions';
        for (const opt of msg.buttons) {
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.textContent = opt.label;
          btn.className = 'msg-btn' + (opt.style === 'danger' ? ' danger' : '');
          btn.onclick = () => {
            actions.querySelectorAll('button').forEach(b => b.disabled = true);
            vscode.postMessage({type:'answerQuestion', payload:{questionId: msg.questionId, optionId: opt.id}});
          };
          actions.appendChild(btn);
        }
        div.appendChild(actions);
      }
      el.messages.appendChild(div);
    }
    
    // Enable interactive checkboxes across all rendered messages
    enablePlanCheckboxes(el.messages);
    
    el.messages.scrollTop = el.messages.scrollHeight;
  }

  // Delegated click for copy buttons on code blocks
  document.addEventListener('click', function(e) {
    var btn = e.target.closest('[data-copy]');
    if (!btn) return;
    var wrapper = btn.closest('.code-block-wrapper');
    if (!wrapper) return;
    var codeEl = wrapper.querySelector('code');
    if (!codeEl) return;
    navigator.clipboard.writeText(codeEl.textContent || '').then(function() {
      btn.textContent = 'Скопировано';
      setTimeout(function() { btn.textContent = 'Копировать'; }, 1500);
    });
  });

  // Markdown to HTML converter with proper code blocks, inline code, lists, and formatting
  function renderContent(text) {
    if (!text) return '';
    var bt = String.fromCharCode(96);
    var triple = bt + bt + bt;

    // First, extract code blocks to protect them from other processing
    var codeBlocks = [];
    var placeholder = '\x00CB';
    var blockRegex = new RegExp(triple + '(\\w*)\\n?([\\s\\S]*?)' + triple, 'g');
    var processed = text.replace(blockRegex, function(match, lang, code) {
      var index = codeBlocks.length;
      codeBlocks.push({ lang: lang || '', code: code.replace(/\n$/, '') });
      return placeholder + index + placeholder;
    });

    // Escape HTML
    var amp = String.fromCharCode(38) + 'amp;';
    var lt  = String.fromCharCode(38) + 'lt;';
    var gt  = String.fromCharCode(38) + 'gt;';
    processed = processed.replace(/&/g, amp).replace(/</g, lt).replace(/>/g, gt);

    // Inline code (single backtick)
    var inlineRe = new RegExp(bt + '([^' + bt + '\\n]+)' + bt, 'g');
    processed = processed.replace(inlineRe, '<code class="inline-code">$1</code>');

    // Headings
    processed = processed.replace(/^#### (.+)$/gm, '<strong style="font-size:12px;display:block;margin:6px 0 2px;">$1</strong>');
    processed = processed.replace(/^### (.+)$/gm, '<strong style="font-size:13px;display:block;margin:8px 0 2px;">$1</strong>');
    processed = processed.replace(/^## (.+)$/gm, '<strong style="font-size:14px;display:block;margin:10px 0 3px;">$1</strong>');
    processed = processed.replace(/^# (.+)$/gm, '<strong style="font-size:15px;display:block;margin:12px 0 4px;">$1</strong>');

    // Bold and italic
    processed = processed.replace(/\*\*\*(.+?)\*\*\*/g, '<strong><em>$1</em></strong>');
    processed = processed.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
    processed = processed.replace(/\*(.+?)\*/g, '<em>$1</em>');

    // Checklist items
    processed = processed.replace(/^\\s*- \\[ \\]/gm, '\u2610 ');
    processed = processed.replace(/^\\s*- \\[x\\]/gim, '\u2611 ');

    // Horizontal rule
    processed = processed.replace(/^---$/gm, '<hr/>');

    // Numbered lists (basic)
    processed = processed.replace(/^(\d+)\.\s+(.+)$/gm, '<div style="padding-left:4px;margin:1px 0;"><span style="color:var(--text-muted);margin-right:4px;">$1.</span>$2</div>');

    // Bullet lists
    processed = processed.replace(/^[\-\*]\s+(.+)$/gm, '<div style="padding-left:4px;margin:1px 0;"><span style="color:var(--accent);margin-right:6px;">\u2022</span>$1</div>');

    // Restore code blocks with nice rendering
    for (var i = 0; i < codeBlocks.length; i++) {
      var block = codeBlocks[i];
      var escapedCode = block.code.replace(/&/g, amp).replace(/</g, lt).replace(/>/g, gt);
      var langLabel = block.lang ? block.lang : '';
      var codeHtml;
      if (langLabel) {
        codeHtml = '<div class="code-block-wrapper"><div class="code-block-header"><span>' + escapeHtml(langLabel) + '</span><button class="code-block-copy" data-copy="true">Копировать</button></div><code class="block-code">' + escapedCode + '</code></div>';
      } else {
        codeHtml = '<div class="code-block-wrapper"><code class="block-code">' + escapedCode + '</code></div>';
      }
      processed = processed.replace(placeholder + i + placeholder, codeHtml);
    }

    return processed;
  }

  window.addEventListener('message', e => {
    const {type, payload} = e.data || {};
    console.log('[VibeCoder] Received message:', type, payload);
    if (type === 'state') {
      state.conversation = Array.isArray(payload.conversation) ? payload.conversation : [];
      console.log('[VibeCoder] Settings received:', JSON.stringify(payload.settings).slice(0,200));
      applySettings(payload.settings || {}, !state.settingsDirty);
      renderConversation();
      setBusy(payload.busy);
      state.paused = Boolean(payload.paused);
      updatePauseButton(state.paused);
    } else if (type === 'busy') {
      setBusy(payload);
    } else if (type === 'status') {
      pushActionStatus(payload);
    } else if (type === 'settingsSaved') {
      applySettings(state.latestSettings, true);
      toggleSettings(false);
      pushActionStatus('Настройки сохранены');
    } else if (type === 'modelsRefreshed') {
      // Обработка обновленного списка моделей
      const { providerId, models } = payload || {};
      
      // Сбрасываем индикацию загрузки
      if (el.refreshModels) {
        el.refreshModels.classList.remove('loading');
        el.refreshModels.disabled = false;
      }
      
      if (providerId && Array.isArray(models)) {
        // Обновляем список моделей для данного провайдера
        updateModelsList(providerId, models);
        pushActionStatus('Список моделей обновлён: ' + models.length);
      }
    } else if (type === 'modelsRefreshFailed') {
      setModelsLoading(false);
      state.lastModelRefreshKey = '';
      pushActionStatus('Model loading failed');
    }
  });

  if (el.clearConversation) {
    el.clearConversation.onclick = () => {
      state.stopRequested = false;
      resetActionLog();
      vscode.postMessage({type:'clearConversation'});
    };
  }
  if (el.clearApiKey) {
    el.clearApiKey.onclick = () => {
      vscode.postMessage({type:'clearApiKey'});
    };
  }
  
  if (el.pauseBtn) {
    el.pauseBtn.onclick = () => {
      vscode.postMessage({type:'togglePause'});
    };
  }
  if (el.resumeBtn) {
    el.resumeBtn.onclick = () => {
      vscode.postMessage({type:'togglePause'});
    };
  }
  if (el.stopBtn) {
    el.stopBtn.onclick = () => {
      state.stopRequested = true;
      setBusy(state.busy); // update button visibility
      vscode.postMessage({type:'stopProcess'});
    };
  }
  if (el.restartBtn) {
    el.restartBtn.onclick = () => {
      resetActionLog();
      state.stopRequested = false;
      vscode.postMessage({type:'restartProcess'});
    };
  }
  if (el.newGenBtn) {
    el.newGenBtn.onclick = () => {
      state.stopRequested = false;
      resetActionLog();
      vscode.postMessage({type:'clearConversation'});
    };
  }

  if (el.saveSettings) {
    el.saveSettings.onclick = () => {
      vscode.postMessage({
        type: 'saveSettings',
        payload: buildSettingsPayload({
          baseUrl: normalizeBaseUrl(el.baseUrl?.value?.trim() ?? ''),
          model: getSelectedModel(),
          apiKey: el.apiKey?.value?.trim() ?? '',
          preserveExistingKey: !el.apiKey?.value?.trim()
        })
      });
    };
  }

  const composer = $('composer');
  if (composer && el.prompt) {
    composer.onsubmit = (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (state.busy) return false;
      const prompt = el.prompt.value.trim();
      if (!prompt) return false;
      // Сбрасываем stopRequested при отправке нового промпта
      state.stopRequested = false;
      resetActionLog();
      
      // Also send selected model
      vscode.postMessage({
        type:'sendPrompt',
        payload:{
          prompt,
          requestedMode:'auto',
          temperatureOverride: undefined
        }
      });
      el.prompt.value = '';
      el.prompt.style.height = 'auto';
      return false;
    };
  }

  if (el.prompt) {
    el.prompt.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        if (composer) {
          composer.dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));
        }
      }
    });

    // Auto-resize textarea
    el.prompt.addEventListener('input', () => {
      el.prompt.style.height = 'auto';
      el.prompt.style.height = Math.min(el.prompt.scrollHeight, 100) + 'px';
    });
  }
  
  // Отправляем сообщение о готовности после инициализации всех обработчиков
  vscode.postMessage({type:'ready'});
</script>
</body>
</html>`;
    }
}
exports.ChatSidebarProvider = ChatSidebarProvider;
function simpleHash(input) {
    let hash = 0;
    for (let i = 0; i < input.length; i++) {
        const ch = input.charCodeAt(i);
        hash = ((hash << 5) - hash + ch) | 0;
    }
    return (hash >>> 0).toString(36);
}
function formatRunLogTimestamp(date) {
    const pad = (value) => String(value).padStart(2, "0");
    return [
        date.getFullYear(),
        pad(date.getMonth() + 1),
        pad(date.getDate()),
        "-",
        pad(date.getHours()),
        pad(date.getMinutes()),
        pad(date.getSeconds())
    ].join("");
}
function formatErrorForLog(error) {
    if (error instanceof Error) {
        const code = error.code;
        const codeText = code ? ` code=${code}` : "";
        return `${error.name}: ${error.message}${codeText}${error.stack ? `\n${error.stack}` : ""}`;
    }
    return String(error);
}
function getNonce() {
    const possible = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
    let text = "";
    for (let i = 0; i < 32; i++) {
        text += possible.charAt(Math.floor(Math.random() * possible.length));
    }
    return text;
}
//# sourceMappingURL=chatView.js.map