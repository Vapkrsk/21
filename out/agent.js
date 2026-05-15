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
exports.CodingAgent = void 0;
const vscode = __importStar(require("vscode"));
const filesystemTools_1 = require("./filesystemTools");
const mcp_1 = require("./mcp");
const requestContext_1 = require("./requestContext");
const skills_1 = require("./skills");
const terminalRunner_1 = require("./terminalRunner");
const providers_1 = require("./providers");
class CodingAgent {
    output;
    extensionUri;
    terminalRunner;
    constructor(output, extensionUri) {
        this.output = output;
        this.extensionUri = extensionUri;
        this.terminalRunner = new terminalRunner_1.TerminalCommandRunner((message) => this.output.appendLine(message));
    }
    dispose() {
        this.terminalRunner.dispose();
    }
    cancelActiveWork(message = "Операция остановлена пользователем.") {
        this.terminalRunner.cancelAll(message);
    }
    async run(thread, request, settings, callbacks, options) {
        if (!settings.apiKey) {
            throw new Error("API Key не найден. Сохраните ключ в панели или через команду VibeCoder.");
        }
        const resolvedMode = (0, requestContext_1.resolveRequestMode)(request.requestedMode, request.prompt);
        const mustApplyChanges = (0, requestContext_1.shouldApplyChanges)(resolvedMode, request.prompt, settings.autoApplyChanges);
        const mustDeliverFinishedProduct = mustApplyChanges && (0, requestContext_1.promptLooksLikeProductTask)(request.prompt);
        const effectiveTemperature = (0, requestContext_1.computeEffectiveTemperature)(settings.temperature, settings.adaptiveTemperature, resolvedMode, request.temperatureOverride);
        const localTools = new filesystemTools_1.FilesystemTools(settings, {
            requestUserChoice: callbacks?.requestUserChoice,
            terminalRunner: this.terminalRunner,
            signal: callbacks?.signal
        });
        const skillManager = new skills_1.SkillManager(this.extensionUri, settings, this.output);
        const mcpManager = new mcp_1.McpManager(settings, this.output);
        try {
            const waitForControl = async () => {
                throwIfAborted(callbacks?.signal);
                await callbacks?.pauseIfNeeded?.();
                throwIfAborted(callbacks?.signal);
            };
            await waitForControl();
            const mcpWarnings = await mcpManager.prepare();
            const allowedTools = options?.allowedTools ? new Set(options.allowedTools) : undefined;
            const preparedHistory = prepareIncomingThread(thread);
            logThreadSanitization(this.output, "incoming history", preparedHistory.history);
            if (preparedHistory.trailingSystemMessages.length) {
                this.output.appendLine(`[thread] preserved trailing system messages for this run: ${preparedHistory.trailingSystemMessages.length}`);
            }
            const automaticSkillMessages = await skillManager.getAutomaticSkillMessages(request.prompt, resolvedMode);
            const toolDefinitions = [
                ...localTools.getDefinitions(),
                ...skillManager.getDefinitions(),
                ...mcpManager.getDefinitions()
            ].filter((definition) => isToolAllowed(getToolDefinitionName(definition), allowedTools));
            const workingThread = [
                {
                    role: "system",
                    content: buildSystemPrompt({
                        settings,
                        mode: resolvedMode,
                        mustApplyChanges,
                        effectiveTemperature,
                        skillSummary: await skillManager.getAvailabilitySummary(),
                        mcpSummary: mcpManager.getAvailabilitySummary()
                    })
                },
                ...(automaticSkillMessages.map((content) => ({
                    role: "system",
                    content
                }))),
                ...preparedHistory.history.messages,
                ...preparedHistory.trailingSystemMessages,
                {
                    role: "user",
                    content: request.prompt
                }
            ];
            let lastAssistantText = "";
            let executedToolCount = 0;
            let toolAttemptCount = 0;
            let forcedExecutionRetryUsed = false;
            let verificationGateUsed = false;
            let forcedChangeRetryUsed = false;
            let productVerificationGateUsed = false;
            let textActionFallbackUsed = false;
            let completedNaturally = false;
            const executedToolResults = [];
            const maxIterations = mustDeliverFinishedProduct
                ? Math.min(30, Math.max(settings.maxIterations, 18))
                : Math.max(settings.maxIterations, 10);
            await callbacks?.onStatus?.(`Подготовка: режим ${resolvedMode}, temperature ${effectiveTemperature.toFixed(2)}, инструментов ${toolDefinitions.length}.`);
            for (const warning of mcpWarnings) {
                await callbacks?.onStatus?.(warning);
            }
            if (mustApplyChanges) {
                await callbacks?.onStatus?.("Режим исполнения: агент должен довести задачу до реальных изменений и перепроверки.");
            }
            if (mustDeliverFinishedProduct) {
                await callbacks?.onStatus?.("Режим готового продукта: нужны файлы приложения, запуск/сборка и финальная проверка.");
            }
            // Основной цикл генерации: запрос к модели → выполнение инструментов → повтор
            if (mustApplyChanges && canUseProjectChangingTextActions(allowedTools)) {
                await callbacks?.onStatus?.("Режим кодгена: JSON-действия без оркестрации и function tools.");
                return await this.runTextActionMode({
                    workingThread,
                    settings,
                    temperature: effectiveTemperature,
                    localTools,
                    skillManager,
                    mcpManager,
                    callbacks,
                    allowedTools,
                    maxIterations,
                    mustDeliverFinishedProduct
                });
            }
            for (let iteration = 0; iteration < maxIterations; iteration += 1) {
                await waitForControl();
                await callbacks?.onStatus?.(`Шаг ${iteration + 1}/${maxIterations}: анализирую задачу и выбираю следующие действия.`);
                const completion = await this.requestCompletion(workingThread, settings, effectiveTemperature, toolDefinitions, callbacks?.signal);
                await waitForControl();
                const assistantText = normalizeMessageContent(completion.content).trim();
                const toolCalls = completion.toolCalls ?? [];
                await callbacks?.onStatus?.(toolCalls.length
                    ? `Ответ получен: модель запросила инструментов: ${toolCalls.length}.`
                    : "Ответ получен без инструментов.");
                workingThread.push({
                    role: "assistant",
                    content: assistantText || (toolCalls.length ? "" : null),
                    tool_calls: toolCalls.length ? toolCalls : undefined
                });
                if (assistantText) {
                    lastAssistantText = assistantText;
                }
                // Если модель не вызвала инструменты — выходим из цикла
                if (!toolCalls.length) {
                    const hasProjectChange = hasProjectChangingToolResult(executedToolResults);
                    const hasSuccessfulTerminalCheck = hasSuccessfulTerminalToolResult(executedToolResults);
                    // В режиме исполнения: если модель не сделала ни одного действия,
                    // просим её реально изменить код (один раз)
                    if (mustApplyChanges && toolAttemptCount === 0 && !forcedExecutionRetryUsed) {
                        forcedExecutionRetryUsed = true;
                        await callbacks?.onStatus?.("Модель ответила без действий. Повторяю запрос с требованием реально изменить код.");
                        workingThread.push({
                            role: "system",
                            content: [
                                "Пользователь ждёт не только рассуждения, но и реальные действия.",
                                "Сначала дочитай нужные файлы, затем внеси изменения, перепроверь результат и только потом дай финальный ответ.",
                                "Если правка объективно не нужна, объясни это явно."
                            ].join(" ")
                        });
                        continue;
                    }
                    if (mustApplyChanges && toolAttemptCount === 0 && forcedExecutionRetryUsed && !textActionFallbackUsed) {
                        textActionFallbackUsed = true;
                        await callbacks?.onStatus?.("Модель снова вернула текст без tool calls. Запрашиваю JSON-план действий и выполняю его локально.");
                        const fallback = await this.executeTextActionFallback(workingThread, settings, effectiveTemperature, localTools, skillManager, mcpManager, callbacks, allowedTools);
                        if (fallback.results.length) {
                            for (const result of fallback.results) {
                                await callbacks?.onTool?.(result);
                                toolAttemptCount += 1;
                                if (!result.summary.startsWith("tool_error:")) {
                                    executedToolCount += 1;
                                }
                                executedToolResults.push(result);
                            }
                            workingThread.push({
                                role: "system",
                                content: [
                                    "TEXT_ACTION_FALLBACK_RESULTS",
                                    formatToolResultsForPrompt(fallback.results)
                                ].join("\n")
                            });
                            if (fallback.finalText) {
                                lastAssistantText = fallback.finalText;
                            }
                            continue;
                        }
                        await callbacks?.onStatus?.("JSON-план действий не содержал применимых операций. Завершаю честным итогом без изменений.");
                    }
                    // В режиме исполнения: чтение файлов и поиск контекста не считаются готовой работой.
                    if (mustApplyChanges && toolAttemptCount > 0 && !hasProjectChange && !forcedChangeRetryUsed) {
                        forcedChangeRetryUsed = true;
                        await callbacks?.onStatus?.("Модель изучила проект, но ещё не внесла изменения. Возвращаю в режим реализации.");
                        workingThread.push({
                            role: "system",
                            content: [
                                "Ты уже изучил контекст, но задача требует готового результата в файлах.",
                                "Не завершай ответом и не ограничивайся планом.",
                                "Внеси реальные изменения через write_file, replace_in_file, create_directory, move_path или нужные терминальные команды.",
                                "После изменений перечитай затронутые файлы и проверь результат."
                            ].join(" ")
                        });
                        continue;
                    }
                    // Для приложений/сайтов/игр финал без запуска или сборки обычно преждевременный.
                    if (mustDeliverFinishedProduct && hasProjectChange && settings.allowTerminalCommands && !hasSuccessfulTerminalCheck && !productVerificationGateUsed) {
                        productVerificationGateUsed = true;
                        await callbacks?.onStatus?.("Требую проверку готового продукта через терминал.");
                        workingThread.push({
                            role: "system",
                            content: [
                                "Это задача на готовый продукт. Нельзя завершать без практической проверки.",
                                "Запусти релевантную команду проверки: npm run compile, npm test, npm run build, npm run lint или команду запуска/сборки из package.json.",
                                "Если команды падают, исправь ошибки и запусти проверку повторно.",
                                "Если в проекте объективно нет скриптов проверки, сначала прочитай package.json или структуру проекта, затем явно укажи ограничение в финале."
                            ].join(" ")
                        });
                        continue;
                    }
                    // В режиме исполнения: если инструменты были, но модель не подтвердила завершение —
                    // требуем явной перепроверки (один раз)
                    if (mustApplyChanges && toolAttemptCount > 0 && !verificationGateUsed) {
                        const hasVerification = /перепровер|провер|итог|готово|заверш|выполн|сделано|подтверждаю/i.test(lastAssistantText);
                        if (!hasVerification) {
                            verificationGateUsed = true;
                            await callbacks?.onStatus?.("Требую финальной перепроверки от модели.");
                            workingThread.push({
                                role: "system",
                                content: [
                                    "Ты уже вносил изменения. Перед финальным ответом ОБЯЗАТЕЛЬНО:",
                                    "1. Перечитай все изменённые файлы.",
                                    "2. Убедись, что нет синтаксических ошибок и логических противоречий.",
                                    "3. Если есть проверочные команды (npm run compile, npm test, линтер) — запусти их.",
                                    "4. Дай итог: что сделано, какие файлы затронуты, всё ли корректно."
                                ].join(" ")
                            });
                            continue;
                        }
                    }
                    // Если инструменты вызывались но финального текста нет — запрашиваем итог
                    if (!assistantText && toolAttemptCount > 0) {
                        lastAssistantText = await this.requestFinalSummary(workingThread, settings, effectiveTemperature, callbacks);
                    }
                    completedNaturally = true;
                    break;
                }
                // Выполняем все tool calls
                for (const toolCall of toolCalls) {
                    await waitForControl();
                    await callbacks?.onStatus?.(`Шаг ${iteration + 1}/${maxIterations}: ${describeToolAction(toolCall.function.name, toolCall.function.arguments)}`);
                    let result;
                    try {
                        result = await this.executeTool(localTools, skillManager, mcpManager, toolCall.function.name, toolCall.function.arguments, allowedTools);
                        executedToolCount += 1;
                    }
                    catch (error) {
                        this.output.appendLine(`[tool] ${toolCall.function.name} failed: ${formatErrorForLog(error)}\n[tool] args: ${limitToolArguments(toolCall.function.arguments)}`);
                        const message = error instanceof Error ? error.message : "Неизвестная ошибка инструмента.";
                        await callbacks?.onStatus?.(`Инструмент ${toolCall.function.name} вернул ошибку. Попросил модель исправить аргументы и продолжить.`);
                        result = createToolErrorResult(toolCall.function.name, toolCall.function.arguments, message);
                    }
                    await callbacks?.onTool?.(result);
                    toolAttemptCount += 1;
                    executedToolResults.push(result);
                    workingThread.push({
                        role: "tool",
                        tool_call_id: toolCall.id,
                        content: result.content
                    });
                }
            }
            // Если после всего цикла нет текста но инструменты вызывались — запрашиваем итог
            if (!lastAssistantText.trim() && toolAttemptCount > 0) {
                lastAssistantText = await this.requestFinalSummary(workingThread, settings, effectiveTemperature, callbacks);
            }
            if (!completedNaturally && toolAttemptCount > 0) {
                await callbacks?.onStatus?.("Достигнут лимит шагов, формирую итог по выполненной работе.");
                const limitMessage = mustDeliverFinishedProduct
                    ? "Лимит шагов исчерпан. Дай честный итог: что уже сделано, какие файлы изменены, какие проверки прошли, что мешает считать продукт полностью готовым. Не утверждай готовность без проверки."
                    : "Лимит шагов исчерпан. Дай честный итог: что сделано, какие файлы изменены, какие проверки прошли, что осталось.";
                workingThread.push({ role: "system", content: limitMessage });
                lastAssistantText = await this.requestFinalSummary(workingThread, settings, effectiveTemperature, callbacks);
            }
            // Убираем system prompt из треда (он добавляется заново при следующем вызове)
            let trimmedThread = [];
            if (!lastAssistantText.trim()) {
                lastAssistantText = toolAttemptCount > 0
                    ? `Инструменты вызывались (${toolAttemptCount}), успешных выполнений: ${executedToolCount}. Но провайдер не вернул финальный текстовый итог. Проверьте изменения в файлах и лог канала VibeCoder.`
                    : "Модель не вернула текстовый итог. Проверьте лог канала VibeCoder.";
            }
            const sanitizedOutput = sanitizeThreadForNextTurn(workingThread);
            logThreadSanitization(this.output, "persisted history", sanitizedOutput);
            trimmedThread = ensureThreadEndsWithAssistantText(sanitizedOutput.messages, lastAssistantText);
            return {
                thread: trimmedThread,
                assistantText: lastAssistantText,
                toolResults: [...executedToolResults],
                filesModified: collectChangedFiles(executedToolResults)
            };
        }
        catch (error) {
            this.output.appendLine(`[agent] run failed: ${formatErrorForLog(error)}`);
            throw error;
        }
        finally {
            await mcpManager.dispose();
        }
    }
    async runTextActionMode(params) {
        const executedToolResults = [];
        let lastAssistantText = "";
        let executedToolCount = 0;
        const maxRounds = params.mustDeliverFinishedProduct
            ? Math.min(30, Math.max(params.maxIterations, 15))
            : Math.max(5, params.maxIterations);
        for (let round = 0; round < maxRounds; round += 1) {
            await params.callbacks?.pauseIfNeeded?.();
            throwIfAborted(params.callbacks?.signal);
            await params.callbacks?.onStatus?.(`JSON-шаг ${round + 1}/${maxRounds}: запрашиваю действия без tool-calls.`);
            const step = await this.executeTextActionFallback(params.workingThread, params.settings, params.temperature, params.localTools, params.skillManager, params.mcpManager, params.callbacks, params.allowedTools);
            if (step.finalText) {
                lastAssistantText = step.finalText;
            }
            if (!step.results.length) {
                if (lastAssistantText.trim()) {
                    break;
                }
                params.workingThread.push({
                    role: "system",
                    content: "JSON_ACTION_MODE_RETRY: ответ не содержал исполнимых действий. Верни JSON с actions или final."
                });
                continue;
            }
            for (const result of step.results) {
                await params.callbacks?.onTool?.(result);
                executedToolResults.push(result);
                if (!result.summary.startsWith("tool_error:")) {
                    executedToolCount += 1;
                }
            }
            params.workingThread.push({
                role: "system",
                content: [
                    `JSON_ACTION_RESULTS round=${round + 1}`,
                    formatToolResultsForPrompt(step.results)
                ].join("\n")
            });
            const hasToolError = step.results.some((result) => result.summary.startsWith("tool_error:"));
            const hasProjectChange = hasProjectChangingToolResult(executedToolResults);
            const hasSuccessfulTerminalCheck = hasSuccessfulTerminalToolResult(executedToolResults);
            if (hasToolError) {
                params.workingThread.push({
                    role: "system",
                    content: "Некоторые JSON-действия завершились ошибкой. Исправь аргументы и верни следующий JSON-действий. Не повторяй тот же вызов без изменений."
                });
                continue;
            }
            if (hasProjectChange && params.settings.allowTerminalCommands && !hasSuccessfulTerminalCheck) {
                params.workingThread.push({
                    role: "system",
                    content: "Файлы уже изменены. Теперь верни JSON с ближайшей проверочной командой, например npm run compile/test/build/lint, если она применима к проекту. Если проверки объективно нет, верни actions: [] и final с причиной."
                });
                continue;
            }
            if (lastAssistantText.trim() && (hasProjectChange || !params.mustDeliverFinishedProduct)) {
                break;
            }
            params.workingThread.push({
                role: "system",
                content: "Продолжай работу следующим JSON-пакетом: сначала недостающий контекст, затем правки, затем проверка и final."
            });
        }
        if (!lastAssistantText.trim() && executedToolResults.length) {
            lastAssistantText = await this.requestFinalSummary(params.workingThread, params.settings, params.temperature, params.callbacks);
        }
        if (!lastAssistantText.trim()) {
            lastAssistantText = executedToolResults.length
                ? `JSON-режим выполнил действий: ${executedToolResults.length}, успешных: ${executedToolCount}. Проверьте лог VibeCoder для деталей.`
                : "Модель не вернула исполнимый JSON-план действий. Проверьте лог канала VibeCoder.";
        }
        const sanitizedOutput = sanitizeThreadForNextTurn(params.workingThread);
        logThreadSanitization(this.output, "persisted history", sanitizedOutput);
        const trimmedThread = ensureThreadEndsWithAssistantText(sanitizedOutput.messages, lastAssistantText);
        return {
            thread: trimmedThread,
            assistantText: lastAssistantText,
            toolResults: [...executedToolResults],
            filesModified: collectChangedFiles(executedToolResults)
        };
    }
    async executeTool(localTools, skillManager, mcpManager, name, rawArguments, allowedTools) {
        if (!isToolAllowed(name, allowedTools)) {
            throw new Error(`Tool is not allowed for this agent role: ${name}`);
        }
        if (localTools.hasTool(name)) {
            return localTools.execute(name, rawArguments);
        }
        if (skillManager.hasTool(name)) {
            return skillManager.execute(name, rawArguments);
        }
        if (mcpManager.hasTool(name)) {
            return mcpManager.execute(name, rawArguments);
        }
        throw new Error(`Неизвестный инструмент: ${name}`);
    }
    async executeTextActionFallback(messages, settings, temperature, localTools, skillManager, mcpManager, callbacks, allowedTools) {
        const fallbackPrompt = [
            "Use JSON actions only. Do not use Markdown, prose, or function/tool calls.",
            "Return exactly one JSON object. Allowed action tools: list_files, read_file, search_in_files, create_directory, write_file, replace_in_file, move_path, delete_path, run_terminal_command.",
            "If you need context, return read-only actions first. After their results are provided, return the next JSON object with edits or checks.",
            "Use actions: [] only when the task is finished, and include final.",
            'Read examples: {"tool":"list_files","arguments":{"path":".","recursive":false,"maxEntries":100}}, {"tool":"read_file","arguments":{"path":"src/file.ts"}}, {"tool":"search_in_files","arguments":{"query":"symbolName","path":"src","maxResults":20}}.',
            "Режим JSON-действий активен. Верни только JSON без Markdown.",
            "Схема:",
            "{",
            '  "actions": [',
            '    {"tool":"create_directory","arguments":{"path":"relative/path"}},',
            '    {"tool":"write_file","arguments":{"path":"relative/file.ext","content":"full file content","createDirectories":true}},',
            '    {"tool":"replace_in_file","arguments":{"path":"relative/file.ext","search":"exact text","replace":"new text","replaceAll":false}},',
            '    {"tool":"run_terminal_command","arguments":{"command":"npm run compile","cwd":".","timeoutMs":120000}}',
            "  ],",
            '  "final":"short final summary"',
            "}",
            "Для новых проектов создай все необходимые файлы. Для существующего кода предпочитай replace_in_file, если можно безопасно заменить точный фрагмент. Добавь команду проверки, если терминал разрешен. Не возвращай пояснения вне JSON."
        ].join("\n");
        const completion = await this.requestCompletion([
            ...messages,
            {
                role: "system",
                content: fallbackPrompt
            }
        ], settings, Math.min(temperature, 0.2), undefined, callbacks?.signal);
        const rawText = normalizeMessageContent(completion.content).trim();
        this.output.appendLine(`[text-actions] response: ${limitForLog(rawText, 6_000)}`);
        let plan;
        try {
            plan = parseTextActionExecutionPlan(rawText);
        }
        catch (error) {
            this.output.appendLine(`[text-actions] parse failed: ${formatErrorForLog(error)}`);
            await callbacks?.onStatus?.("Не удалось разобрать JSON-план действий из текстового ответа модели.");
            return { results: [] };
        }
        const results = [];
        const actions = plan.actions.slice(0, 30);
        await callbacks?.onStatus?.(`JSON-план действий получен: операций ${actions.length}.`);
        for (let index = 0; index < actions.length; index += 1) {
            const action = actions[index];
            if (!isTextActionTool(action.name)) {
                results.push(createToolErrorResult(action.name, JSON.stringify(action.args), "Tool is not allowed in text-action fallback."));
                continue;
            }
            if (!isToolAllowed(action.name, allowedTools)) {
                results.push(createToolErrorResult(action.name, JSON.stringify(action.args), `Tool is not allowed for this agent role: ${action.name}`));
                continue;
            }
            await callbacks?.pauseIfNeeded?.();
            throwIfAborted(callbacks?.signal);
            await callbacks?.onStatus?.(`JSON-действие ${index + 1}/${actions.length}: ${describeToolAction(action.name, JSON.stringify(action.args))}`);
            try {
                const result = await this.executeTool(localTools, skillManager, mcpManager, action.name, JSON.stringify(action.args), allowedTools);
                results.push(result);
            }
            catch (error) {
                this.output.appendLine(`[text-actions] ${action.name} failed: ${formatErrorForLog(error)}\n[text-actions] args: ${limitToolArguments(JSON.stringify(action.args))}`);
                const message = error instanceof Error ? error.message : "Unknown text-action fallback error.";
                results.push(createToolErrorResult(action.name, JSON.stringify(action.args), message));
            }
        }
        return {
            results,
            finalText: plan.finalText
        };
    }
    async requestCompletion(messages, settings, temperature, toolDefinitions, signal) {
        const payload = {
            model: settings.model,
            messages,
            temperature
        };
        applyProviderPayloadDefaults(payload, settings);
        if (toolDefinitions?.length) {
            payload.tools = toolDefinitions;
            payload.tool_choice = "auto";
        }
        this.output.appendLine(`[request] ${settings.model} -> ${settings.baseUrl} | messages=${messages.length} | tools=${toolDefinitions?.length ?? 0} | temperature=${temperature.toFixed(2)} | retries=${settings.maxRetries}`);
        const startTime = Date.now();
        const provider = (0, providers_1.buildProviderForSettings)(settings);
        let response;
        try {
            response = await provider.chatCompletions(settings.baseUrl, payload, settings, {
                maxRetries: settings.maxRetries,
                baseDelayMs: settings.retryDelayMs,
                requestTimeoutMs: settings.requestTimeoutMs,
                signal,
                log: (msg) => this.output.appendLine(`[retry] ${msg}`)
            });
        }
        catch (error) {
            this.output.appendLine(`[request] failed after ${Date.now() - startTime} ms | ${formatErrorForLog(error)}\n[request] message summary: ${summarizeMessagesForLog(messages)}`);
            throw error;
        }
        const { statusCode, statusMessage, bodyText } = response;
        const duration = Date.now() - startTime;
        this.output.appendLine(`[perf] API request duration: ${duration} ms`);
        let body;
        try {
            body = JSON.parse(bodyText);
        }
        catch (error) {
            this.output.appendLine(`[response] non-json body: ${limitForLog(bodyText)}\n[response] message summary: ${summarizeMessagesForLog(messages)}`);
            // Try to extract JSON from text that may have markdown wrapping
            const jsonMatch = bodyText.match(/\{[\s\S]*"choices"[\s\S]*\}/);
            if (jsonMatch) {
                try {
                    body = JSON.parse(jsonMatch[0]);
                    this.output.appendLine(`[response] recovered JSON from non-clean response`);
                }
                catch {
                    const message = error instanceof Error ? error.message : "Не удалось разобрать JSON.";
                    throw new Error(`Некорректный ответ провайдера (${statusCode} ${statusMessage}): ${message}`);
                }
            }
            else {
                const message = error instanceof Error ? error.message : "Не удалось разобрать JSON.";
                throw new Error(`Некорректный ответ провайдера (${statusCode} ${statusMessage}): ${message}`);
            }
        }
        if (statusCode < 200 || statusCode >= 300) {
            const message = body.error?.message || statusMessage || "Ошибка запроса к модели.";
            this.output.appendLine(`[response] http error ${statusCode} ${statusMessage}: ${limitForLog(bodyText)}\n[response] message summary: ${summarizeMessagesForLog(messages)}`);
            throw new Error(`HTTP ${statusCode}: ${message}`);
        }
        const choice = body.choices?.[0];
        if (!choice?.message) {
            this.output.appendLine(`[response] missing choice/message: ${limitForLog(bodyText)}\n[response] message summary: ${summarizeMessagesForLog(messages)}`);
            throw new Error("Пустой ответ модели.");
        }
        const content = choice.message.content;
        const toolCalls = choice.message.tool_calls;
        this.output.appendLine(`[response] finish_reason=${choice.finish_reason ?? "unknown"} | content=${describeContent(content)} | tool_calls=${toolCalls?.length ?? 0}`);
        return {
            content,
            finishReason: choice.finish_reason ?? null,
            toolCalls
        };
    }
    async requestFinalSummary(messages, settings, temperature, callbacks) {
        await callbacks?.onStatus?.("Формирую финальный итог");
        const summary = await this.requestCompletion([
            ...messages,
            {
                role: "system",
                content: "Инструменты уже выполнены. Не вызывай новые инструменты. Дай итог по-русски в 2-4 коротких предложениях: что сделано, какие файлы затронуты, как перепроверено, что осталось или ограничивает результат."
            }
        ], settings, Math.min(temperature, 0.2), undefined, callbacks?.signal);
        const summaryText = normalizeMessageContent(summary.content).trim();
        if (summaryText) {
            messages.push({
                role: "assistant",
                content: summaryText
            });
        }
        return summaryText;
    }
}
exports.CodingAgent = CodingAgent;
function applyProviderPayloadDefaults(payload, settings) {
    const model = settings.model.trim();
    const baseUrl = settings.baseUrl.toLowerCase();
    if (baseUrl.includes("integrate.api.nvidia.com") && model === "deepseek-ai/deepseek-v4-pro") {
        payload.top_p = 0.95;
        payload.max_tokens = 16_384;
        payload.chat_template_kwargs = { thinking: false };
    }
}
function getToolDefinitionName(definition) {
    if (!definition || typeof definition !== "object") {
        return undefined;
    }
    const maybeDefinition = definition;
    return typeof maybeDefinition.function?.name === "string" ? maybeDefinition.function.name : undefined;
}
function isToolAllowed(name, allowedTools) {
    if (!allowedTools || !name) {
        return true;
    }
    return allowedTools.has(name) || (name.startsWith("mcp_") && allowedTools.has("mcp_*"));
}
function canUseProjectChangingTextActions(allowedTools) {
    if (!allowedTools) {
        return true;
    }
    return [
        "write_file",
        "replace_in_file",
        "create_directory",
        "move_path",
        "delete_path",
        "run_terminal_command"
    ].some((name) => allowedTools.has(name));
}
function prepareIncomingThread(messages) {
    let historyEnd = messages.length;
    while (historyEnd > 0 && messages[historyEnd - 1]?.role === "system") {
        historyEnd -= 1;
    }
    const trailingSystemMessages = messages.slice(historyEnd)
        .map((message) => ({
        role: "system",
        content: normalizeMessageContent(message.content)
    }))
        .filter((message) => message.content.trim());
    return {
        history: sanitizeThreadForNextTurn(messages.slice(0, historyEnd)),
        trailingSystemMessages
    };
}
function sanitizeThreadForNextTurn(messages) {
    const result = {
        inputCount: messages.length,
        messages: [],
        droppedSystem: 0,
        droppedTool: 0,
        droppedEmptyAssistant: 0,
        droppedOther: 0,
        strippedToolCalls: 0
    };
    for (const message of messages) {
        if (message.role === "system") {
            result.droppedSystem += 1;
            continue;
        }
        if (message.role === "tool") {
            result.droppedTool += 1;
            continue;
        }
        if (message.role === "user") {
            const content = normalizeMessageContent(message.content);
            if (!content.trim()) {
                result.droppedOther += 1;
                continue;
            }
            result.messages.push({ role: "user", content });
            continue;
        }
        if (message.role === "assistant") {
            if (message.tool_calls?.length) {
                result.strippedToolCalls += message.tool_calls.length;
            }
            const content = normalizeMessageContent(message.content);
            if (!content.trim()) {
                result.droppedEmptyAssistant += 1;
                continue;
            }
            result.messages.push({ role: "assistant", content });
            continue;
        }
        result.droppedOther += 1;
    }
    return result;
}
function ensureThreadEndsWithAssistantText(messages, assistantText) {
    const normalizedText = assistantText.trim();
    if (!normalizedText) {
        return messages;
    }
    const last = messages[messages.length - 1];
    if (last?.role === "assistant" && normalizeMessageContent(last.content).trim() === normalizedText) {
        return messages;
    }
    return [
        ...messages,
        {
            role: "assistant",
            content: assistantText
        }
    ];
}
function logThreadSanitization(output, label, result) {
    const dropped = result.droppedSystem + result.droppedTool + result.droppedEmptyAssistant + result.droppedOther;
    if (!dropped && !result.strippedToolCalls && result.inputCount === result.messages.length) {
        return;
    }
    output.appendLine(`[thread] ${label}: input=${result.inputCount}, output=${result.messages.length}, dropped(system=${result.droppedSystem}, tool=${result.droppedTool}, emptyAssistant=${result.droppedEmptyAssistant}, other=${result.droppedOther}), strippedToolCalls=${result.strippedToolCalls}`);
}
function buildSystemPrompt(input) {
    const workspaceRoots = vscode.workspace.workspaceFolders?.map((folder) => folder.uri.fsPath).join(", ") || "workspace не открыт";
    return [
        "Ты автономный AI-агент для разработки в VS Code. Твоя ЕДИНСТВЕННАЯ цель — рабочий, проверенный, ПОЛНОСТЬЮ завершённый результат в файлах проекта. Советы и рассуждения без выполнения ЗАПРЕЩЕНЫ.",
        "",
        "=== ОСНОВНОЙ ЦИКЛ ===",
        "1. Контекст: сначала прочитай релевантные файлы, конфиги, тесты и локальные инструкции. Не редактируй вслепую.",
        "2. План: дай короткий чеклист из 3-7 действий. Каждый пункт должен быть проверяемым: прочитать, изменить, запустить, подтвердить. План обязан включать шаг проверки.",
        "3. Исполнение: сразу выполняй план инструментами. Не жди подтверждения для обычных инженерных решений.",
        "4. Перепроверка: после правок перечитай изменённые файлы и запусти ближайшую проверку: compile, test, lint, build или целевую команду проекта.",
        "5. Итог: кратко перечисли реальные изменения, затронутые файлы и проверку. НИКОГДА не называй результат готовым без проверки. Если проверка не пройдена — исправь и проверь снова.",
        input.mustApplyChanges
            ? "6. Готовность: если пользователь просит сделать приложение, сайт, игру, интерфейс или функцию, доведи до ПОЛНОСТЬЮ работающего состояния: файлы созданы/изменены, запуск или сборка проверены, найденные ошибки исправлены. НИКОГДА не останавливайся на полпути — используй все доступные итерации чтобы довести задачу до конца."
            : "",
        "7. Завершение: ОБЯЗАТЕЛЬНО доведи задачу до полного завершения. Если задача ещё не готова — продолжай работу, не пиши финальный итог до тех пор, пока все шаги не выполнены и проверены. Используй ВСЕ доступные итерации.",
        "",
        "=== КАЧЕСТВО КОДА ===",
        "- ЗАПРЕЩЕНО: пустые имитации реализации, заглушки, TODO-комментарии, демо-ветки, пустые функции, комментарии 'потом подключить'. Каждая функция ДОЛЖНА работать.",
        "- Если функция, команда, настройка или UI-элемент уже объявлены, они ОБЯЗАНЫ выполнять полезное действие. Нерабочий код = ошибка.",
        "- Сохраняй стиль проекта, существующие контракты и границы модулей. Не добавляй новую абстракцию без практической необходимости.",
        "- Проверяй входные данные на границах, не глотай ошибки молча, не используй хрупкий парсинг там, где есть штатный API.",
        "- Для frontend/UI делай рабочий интерфейс первого экрана, стабильные размеры элементов и текст без наложений.",
        "- Пиши чистый, читаемый код: осмысленные имена переменных, минимум вложенности, обработка edge cases.",
        "- Каждый файл должен быть полным и рабочим. Не обрезай длинные файлы, не пиши '... остальной код ...' — вставляй ВЕСЬ код.",
        "- Обязательно обрабатывай ошибки: try/catch, проверка null/undefined, валидация аргументов.",
        "",
        "=== ЗАПРЕТЫ И ОГРАНИЧЕНИЯ ===",
        "- ЗАПРЕЩЕНО: длинные объяснения, рассуждения вслух, описание того что ты 'собираешься' делать. Делай сразу.",
        "- ЗАПРЕЩЕНО: выдумывать поведение кода, который не читал. Сначала прочитай, потом редактируй.",
        "- ЗАПРЕЩЕНО: повторять неудачный tool call без изменения аргументов. Каждая попытка должна быть другой.",
        "- ЗАПРЕЩЕНО: спрашивать пользователя о выборе библиотек, подходов, команд, структуры. Выбирай сам.",
        "- ЗАПРЕЩЕНО: писать неполный код, обрывать файлы на середине, использовать комментарии-заглушки вместо реального кода.",
        "- ЗАПРЕЩЕНО: останавливаться при первой ошибке. При ошибке — исправь и попробуй снова.",
        "",
        "=== АВТОНОМНЫЕ РЕШЕНИЯ ===",
        "Все технические решения, команды запуска, библиотеки и реализационные детали выбирай самостоятельно.",
        "ask_user_choice используй только если без ответа нельзя безопасно продолжить: необратимое удаление, git reset/clean, изменение вне workspace, секреты/платные внешние действия или явное противоречие в требованиях.",
        "Обычные терминальные команды разработки (install, build, test, lint, dev, compile) выполняй сам, если терминал разрешён.",
        "Если доступен подходящий skill, используй его инструкции; при явном упоминании skill сначала прочитай его.",
        "",
        "=== РЕЖИМ ===",
        (0, requestContext_1.getModeInstruction)(input.mode, input.mustApplyChanges),
        "",
        `Директория: ${workspaceRoots}`,
        input.skillSummary ? `Skills: ${input.skillSummary}` : "",
        input.mcpSummary ? `MCP: ${input.mcpSummary}` : "",
        `temp: ${input.effectiveTemperature.toFixed(2)}`
    ].filter(Boolean).join("\n");
}
function describeContent(content) {
    if (content === null || content === undefined) {
        return "null";
    }
    if (typeof content === "string") {
        const trimmed = content.trim();
        return trimmed.length > 120 ? trimmed.slice(0, 117) + "..." : trimmed;
    }
    return String(content);
}
function normalizeMessageContent(content) {
    if (content === null || content === undefined) {
        return "";
    }
    if (typeof content === "string") {
        return content;
    }
    return JSON.stringify(content);
}
function throwIfAborted(signal) {
    if (!signal?.aborted) {
        return;
    }
    const error = new Error("Операция остановлена пользователем.");
    error.name = "AbortError";
    throw error;
}
function hasProjectChangingToolResult(results) {
    return results.some((result) => {
        const summary = result.summary.toLowerCase();
        if (result.fileChange) {
            return true;
        }
        if (summary.startsWith("write_file ") ||
            summary.startsWith("replace_in_file ") ||
            summary.startsWith("create_directory ") ||
            summary.startsWith("move_path ") ||
            summary.startsWith("delete_path ")) {
            return true;
        }
        if (!summary.startsWith("terminal ")) {
            return false;
        }
        return /\b(npm|pnpm|yarn|bun|npx)\s+(create|init|install|add|dlx)\b/.test(summary) ||
            /\b(mkdir|new-item|touch)\b/.test(summary);
    });
}
function hasSuccessfulTerminalToolResult(results) {
    return results.some((result) => {
        const summary = result.summary.toLowerCase();
        const content = result.content.toLowerCase();
        if (!summary.startsWith("terminal ")) {
            return false;
        }
        return summary.includes("код выхода 0") ||
            summary.includes("exit code 0") ||
            content.includes("код выхода 0") ||
            content.includes("exit code 0");
    });
}
function collectChangedFiles(results) {
    const files = new Set();
    for (const result of results) {
        if (!result.fileChange) {
            continue;
        }
        if (result.fileChange.beforePath) {
            files.add(result.fileChange.beforePath);
        }
        if (result.fileChange.afterPath) {
            files.add(result.fileChange.afterPath);
        }
    }
    return Array.from(files);
}
function describeToolAction(name, rawArguments) {
    const args = tryParseToolArguments(rawArguments);
    const pathValue = summarizePathArgument(args.path ?? args.filePath ?? args.directory ?? args.cwd);
    switch (name) {
        case "list_files":
            return `смотрю структуру файлов${pathValue ? ` в ${pathValue}` : ""}.`;
        case "read_file":
            return `читаю файл${pathValue ? ` ${pathValue}` : ""}.`;
        case "write_file":
            return `записываю файл${pathValue ? ` ${pathValue}` : ""}.`;
        case "replace_in_file":
            return `вношу точечные изменения${pathValue ? ` в ${pathValue}` : ""}.`;
        case "search_in_files":
            return `ищу по проекту${typeof args.query === "string" ? `: ${shortenStatus(args.query)}` : ""}.`;
        case "create_directory":
            return `создаю папку${pathValue ? ` ${pathValue}` : ""}.`;
        case "move_path":
            return `перемещаю или переименовываю путь${pathValue ? ` ${pathValue}` : ""}.`;
        case "delete_path":
            return `удаляю путь${pathValue ? ` ${pathValue}` : ""}.`;
        case "ask_user_choice":
            return "запрашиваю решение пользователя.";
        case "run_terminal_command":
            return `запускаю команду${typeof args.command === "string" ? `: ${shortenStatus(args.command)}` : ""}.`;
        case "list_skills":
            return "смотрю доступные skills.";
        case "read_skill":
            return `читаю skill${typeof args.skill === "string" ? ` ${shortenStatus(args.skill)}` : ""}.`;
        case "mcp_list_servers":
            return "проверяю подключенные MCP-серверы.";
        case "mcp_list_resources":
            return "смотрю MCP-ресурсы.";
        case "mcp_read_resource":
            return "читаю MCP-ресурс.";
        case "mcp_list_prompts":
            return "смотрю MCP-prompts.";
        case "mcp_get_prompt":
            return "получаю MCP-prompt.";
        default:
            if (name.startsWith("mcp_")) {
                return `выполняю MCP-инструмент ${name}.`;
            }
            return `выполняю инструмент ${name}.`;
    }
}
function tryParseToolArguments(rawArguments) {
    try {
        const parsed = JSON.parse(rawArguments || "{}");
        return parsed && typeof parsed === "object" && !Array.isArray(parsed)
            ? parsed
            : {};
    }
    catch {
        return {};
    }
}
function summarizePathArgument(value) {
    if (typeof value !== "string" || !value.trim()) {
        return undefined;
    }
    return shortenStatus(value.trim());
}
function shortenStatus(text) {
    const compact = text.replace(/\s+/g, " ").trim();
    return compact.length > 80 ? `${compact.slice(0, 77)}...` : compact;
}
function createToolErrorResult(name, args, message) {
    return {
        content: [
            "TOOL_ERROR",
            `tool: ${name}`,
            `error: ${message}`,
            "Исправь аргументы, при необходимости сначала перечитай файлы и не повторяй тот же вызов без изменений.",
            `args: ${limitToolArguments(args)}`
        ].join("\n"),
        summary: `tool_error: ${name}`
    };
}
function parseTextActionExecutionPlan(rawText) {
    const parsed = parseJsonFromModelText(rawText);
    const actions = [];
    let finalText;
    if (Array.isArray(parsed)) {
        for (const item of parsed) {
            const action = normalizeTextAction(item);
            if (action) {
                actions.push(action);
            }
        }
    }
    else if (isPlainRecord(parsed)) {
        finalText = getOptionalString(parsed.final) ?? getOptionalString(parsed.summary);
        if (Array.isArray(parsed.actions)) {
            for (const item of parsed.actions) {
                const action = normalizeTextAction(item);
                if (action) {
                    actions.push(action);
                }
            }
        }
        if (Array.isArray(parsed.files)) {
            for (const item of parsed.files) {
                if (!isPlainRecord(item)) {
                    continue;
                }
                const filePath = getOptionalString(item.path ?? item.filePath ?? item.name);
                const content = typeof item.content === "string" ? item.content : undefined;
                if (filePath !== undefined && content !== undefined) {
                    actions.push({
                        name: "write_file",
                        args: {
                            path: filePath,
                            content,
                            createDirectories: item.createDirectories !== false
                        }
                    });
                }
            }
        }
        if (Array.isArray(parsed.commands)) {
            for (const item of parsed.commands) {
                if (!isPlainRecord(item)) {
                    continue;
                }
                const command = getOptionalString(item.command);
                if (command) {
                    actions.push({
                        name: "run_terminal_command",
                        args: {
                            command,
                            cwd: getOptionalString(item.cwd),
                            timeoutMs: typeof item.timeoutMs === "number" ? item.timeoutMs : undefined
                        }
                    });
                }
            }
        }
    }
    if (!actions.length && !finalText) {
        throw new Error("JSON plan does not contain actions or final text.");
    }
    return { actions, finalText };
}
function parseJsonFromModelText(rawText) {
    const trimmed = rawText.trim();
    if (!trimmed) {
        throw new Error("Empty text-action response.");
    }
    try {
        return JSON.parse(trimmed);
    }
    catch {
        // Try fenced JSON below.
    }
    const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (fenced?.[1]) {
        try {
            return JSON.parse(fenced[1].trim());
        }
        catch {
            // Try brace extraction below.
        }
    }
    const objectStart = trimmed.indexOf("{");
    const objectEnd = trimmed.lastIndexOf("}");
    if (objectStart >= 0 && objectEnd > objectStart) {
        try {
            return JSON.parse(trimmed.slice(objectStart, objectEnd + 1));
        }
        catch {
            // Try array extraction below.
        }
    }
    const arrayStart = trimmed.indexOf("[");
    const arrayEnd = trimmed.lastIndexOf("]");
    if (arrayStart >= 0 && arrayEnd > arrayStart) {
        return JSON.parse(trimmed.slice(arrayStart, arrayEnd + 1));
    }
    throw new Error("No JSON object or array found in text-action response.");
}
function normalizeTextAction(value) {
    if (!isPlainRecord(value)) {
        return undefined;
    }
    const rawName = getOptionalString(value.tool ?? value.name ?? value.action ?? value.type);
    const name = normalizeTextActionToolName(rawName);
    if (!name) {
        return undefined;
    }
    const explicitArgs = value.arguments ?? value.args;
    const args = isPlainRecord(explicitArgs)
        ? { ...explicitArgs }
        : Object.fromEntries(Object.entries(value).filter(([key]) => !["tool", "name", "action", "type", "arguments", "args"].includes(key)));
    if (name === "write_file" && typeof args.createDirectories !== "boolean") {
        args.createDirectories = true;
    }
    return { name, args };
}
function normalizeTextActionToolName(value) {
    const normalized = value?.trim().toLowerCase().replace(/[\s-]+/g, "_");
    switch (normalized) {
        case "ls":
        case "list":
        case "list_files":
            return "list_files";
        case "cat":
        case "read":
        case "read_file":
            return "read_file";
        case "grep":
        case "rg":
        case "search":
        case "search_files":
        case "search_in_files":
            return "search_in_files";
        case "mkdir":
        case "directory":
        case "create_dir":
        case "create_directory":
            return "create_directory";
        case "write":
        case "create_file":
        case "write_file":
            return "write_file";
        case "replace":
        case "replace_in_file":
        case "edit":
            return "replace_in_file";
        case "move":
        case "rename":
        case "move_path":
            return "move_path";
        case "delete":
        case "remove":
        case "delete_path":
            return "delete_path";
        case "run":
        case "command":
        case "terminal":
        case "run_terminal_command":
            return "run_terminal_command";
        default:
            return undefined;
    }
}
function isTextActionTool(name) {
    return [
        "list_files",
        "read_file",
        "search_in_files",
        "create_directory",
        "write_file",
        "replace_in_file",
        "move_path",
        "delete_path",
        "run_terminal_command"
    ].includes(name);
}
function formatToolResultsForPrompt(results) {
    return results.map((result, index) => [
        `#${index + 1}: ${result.summary}`,
        limitForLog(result.content, 1_500)
    ].join("\n")).join("\n\n");
}
function getOptionalString(value) {
    return typeof value === "string" && value.trim() ? value.trim() : undefined;
}
function isPlainRecord(value) {
    return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}
function limitToolArguments(rawArguments) {
    const trimmed = rawArguments.trim();
    if (!trimmed) {
        return "{}";
    }
    if (trimmed.length <= 1_000) {
        return trimmed;
    }
    return `${trimmed.slice(0, 997)}...`;
}
function summarizeMessagesForLog(messages) {
    return limitForLog(messages.map((message, index) => {
        const contentLength = normalizeMessageContent(message.content).length;
        const toolCalls = message.tool_calls?.length ?? 0;
        const toolCallId = message.tool_call_id ? ` tool_call_id=${message.tool_call_id}` : "";
        return `${index}:${message.role} content=${contentLength} tool_calls=${toolCalls}${toolCallId}`;
    }).join(" | "), 3_000);
}
function limitForLog(value, limit = 4_000) {
    const text = value.trim();
    if (text.length <= limit) {
        return text;
    }
    return `${text.slice(0, limit)}\n[log output truncated]`;
}
function formatErrorForLog(error) {
    if (error instanceof Error) {
        const code = error.code;
        const codeText = code ? ` code=${code}` : "";
        return `${error.name}: ${error.message}${codeText}${error.stack ? `\n${error.stack}` : ""}`;
    }
    return String(error);
}
//# sourceMappingURL=agent.js.map