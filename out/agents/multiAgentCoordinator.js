"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.buildDefaultParallelConfig = buildDefaultParallelConfig;
exports.parseParallelModelsJson = parseParallelModelsJson;
exports.runMultiAgentCycle = runMultiAgentCycle;
exports.runParallelAgents = runParallelAgents;
exports.runOrchestratedAgents = runOrchestratedAgents;
exports.formatMultiAgentHeader = formatMultiAgentHeader;
exports.formatParallelHeader = formatParallelHeader;
const roles_1 = require("./roles");
const agent_1 = require("../agent");
/**
 * Конфигурация для параллельного выполнения
 */
function buildDefaultParallelConfig() {
    return {
        enabled: false,
        models: [],
        maxConcurrency: 3,
        mergeStrategy: "sequential"
    };
}
/**
 * Парсит JSON с параллельными моделями из строки
 */
function parseParallelModelsJson(json) {
    if (!json || !json.trim()) {
        return [];
    }
    try {
        const parsed = JSON.parse(json);
        if (!Array.isArray(parsed)) {
            return [];
        }
        return parsed.filter((item) => {
            return Boolean(item && typeof item === "object" && item.modelId && item.role);
        });
    }
    catch {
        return [];
    }
}
/**
 * Выбирает роли в зависимости от режима
 */
function pickRoles(mode) {
    // В архитектуре/плане можно ограничиться контролёром + сеньором.
    if (mode === "plan" || mode === "architecture" || mode === "review" || mode === "verify") {
        return ["controller", "senior"];
    }
    return ["author", "controller", "senior"];
}
/**
 * Выполняет мульти-агент цикл (последовательный режим)
 */
async function runMultiAgentCycle(params) {
    const roles = pickRoles(params.mode);
    let mergedThread = [...params.baseThread];
    let authorText = "";
    let controllerText = "";
    let seniorText = "";
    const agent = new agent_1.CodingAgent(params.output, params.extensionUri);
    try {
        for (const role of roles) {
            await params.callbacks?.onStatus?.(`Мульти-агент: роль ${role} анализирует задачу`);
            const roleThread = [
                ...mergedThread,
                { role: "system", content: (0, roles_1.roleSystemMessage)(role) }
            ];
            const result = await agent.run(roleThread, {
                ...params.prompt,
                prompt: buildRolePrompt(role, params.prompt.prompt)
            }, params.settings, params.callbacks);
            mergedThread = result.thread;
            switch (role) {
                case "author":
                    authorText = result.assistantText;
                    break;
                case "controller":
                    controllerText = result.assistantText;
                    break;
                case "senior":
                    seniorText = result.assistantText;
                    break;
            }
        }
    }
    finally {
        agent.dispose();
    }
    return { authorText, controllerText, seniorText, mergedThread };
}
/**
 * Выполняет задачи параллельно разными моделями
 */
async function runParallelAgents(params) {
    const startTime = Date.now();
    const results = [];
    if (params.parallelConfig.models.length === 0) {
        return {
            success: true,
            results: [],
            mergedText: "Параллельные модели не настроены.",
            mergedThread: [...params.baseThread],
            totalDurationMs: Date.now() - startTime,
            filesModified: [],
        };
    }
    const concurrency = Math.max(1, Math.min(Math.max(1, params.parallelConfig.maxConcurrency), params.parallelConfig.models.length));
    // Выполняем модели группами по concurrency
    for (let i = 0; i < params.parallelConfig.models.length; i += concurrency) {
        const batch = params.parallelConfig.models.slice(i, i + concurrency);
        await params.callbacks?.onStatus?.(`Запуск ${batch.length} агентов параллельно (${i + 1}-${i + batch.length} из ${params.parallelConfig.models.length})...`);
        // Запускаем все агенты в батче одновременно
        const batchPromises = batch.map(async (modelConfig) => {
            const modelStartTime = Date.now();
            const agent = new agent_1.CodingAgent(params.output, params.extensionUri);
            try {
                // Создаем настройки для конкретной модели
                const modelSettings = {
                    ...params.baseSettings,
                    providerId: modelConfig.modelId,
                    model: modelConfig.modelId,
                    temperature: modelConfig.temperature ?? params.baseSettings.temperature,
                };
                // Создаем специфичный для роли промпт
                const rolePrompt = buildRolePrompt(modelConfig.role, params.prompt.prompt);
                const result = await agent.run([...params.baseThread], {
                    ...params.prompt,
                    prompt: rolePrompt,
                }, modelSettings, params.callbacks);
                const modelDurationMs = Date.now() - modelStartTime;
                return {
                    modelId: modelConfig.modelId,
                    role: modelConfig.role,
                    success: true,
                    text: result.assistantText,
                    thread: result.thread,
                    durationMs: modelDurationMs,
                    filesModified: result.filesModified?.length ? result.filesModified : extractModifiedFiles(result.thread),
                    toolResults: result.toolResults,
                };
            }
            catch (error) {
                const modelDurationMs = Date.now() - modelStartTime;
                const errorMessage = error instanceof Error ? error.message : "Unknown error";
                params.output.appendLine(`[parallel] Model ${modelConfig.modelId} failed: ${formatErrorForLog(error)}`);
                return {
                    modelId: modelConfig.modelId,
                    role: modelConfig.role,
                    success: false,
                    text: `Ошибка: ${errorMessage}`,
                    thread: [],
                    durationMs: modelDurationMs,
                };
            }
            finally {
                agent.dispose();
            }
        });
        const batchResults = await Promise.all(batchPromises);
        results.push(...batchResults);
    }
    const totalDurationMs = Date.now() - startTime;
    // Объединяем результаты
    const mergedText = mergeResults(results, params.parallelConfig.mergeStrategy);
    const mergedThread = mergeThreads(results);
    // Приводим тип для результата
    const parallelResults = results;
    return {
        success: results.every(r => r.success),
        results: parallelResults,
        mergedText,
        mergedThread,
        totalDurationMs,
        filesModified: collectParallelModifiedFiles(parallelResults),
    };
}
/**
 * Формирует специфичный для роли промпт
 */
const ORCHESTRA_EXECUTOR_COUNT = 3;
const ORCHESTRA_MAX_REWORK_ROUNDS = 1;
const READ_ONLY_AGENT_TOOLS = [
    "list_files",
    "read_file",
    "search_in_files",
    "run_terminal_command",
    "ask_user_choice",
    "list_skills",
    "read_skill",
    "mcp_list_servers",
    "mcp_list_resources",
    "mcp_read_resource",
    "mcp_list_prompts",
    "mcp_get_prompt"
];
async function runOrchestratedAgents(params) {
    const startTime = Date.now();
    const plan = buildOrchestraPlan(params.parallelConfig.models, params.baseSettings.model);
    const results = [];
    params.output.appendLine(`[orchestra] start model=${params.baseSettings.model} baseThread=${params.baseThread.length} configuredModels=${params.parallelConfig.models.length}`);
    await params.callbacks?.onStatus?.("Оркестр: младший агент изучает код и готовит контекст.");
    const juniorResult = await runOrchestraRole({
        params,
        modelConfig: plan.junior,
        role: "junior",
        prompt: buildJuniorPrompt(params.prompt.prompt),
        allowedTools: READ_ONLY_AGENT_TOOLS,
        temperature: 0.15
    });
    results.push(juniorResult);
    let accepted = false;
    let seniorText = "";
    let reworkFeedback = "";
    const executorConcurrency = clampExecutorConcurrency(params.parallelConfig.maxConcurrency, plan.executors.length);
    for (let round = 0; round <= ORCHESTRA_MAX_REWORK_ROUNDS; round += 1) {
        const roundLabel = round === 0 ? "основной проход" : `доработка ${round}`;
        await params.callbacks?.onStatus?.(`Оркестр: запускаю 3 исполнителей (${roundLabel}), одновременно: ${executorConcurrency}.`);
        const executorInputs = plan.executors.map((executor, index) => ({
            params,
            modelConfig: executor,
            role: `executor-${index + 1}`,
            prompt: buildExecutorPrompt({
                userPrompt: params.prompt.prompt,
                juniorText: juniorResult.text,
                executorIndex: index,
                round,
                reworkFeedback
            }),
            temperature: executor.temperature ?? params.baseSettings.temperature
        }));
        const executorResults = await runExecutorInputs(executorInputs, executorConcurrency);
        if (executorConcurrency > 1) {
            await retryFailedExecutorsSequentially(executorInputs, executorResults, params.callbacks);
        }
        results.push(...executorResults);
        await params.callbacks?.onStatus?.("Оркестр: младший агент перепроверяет ход работ и процессы.");
        const juniorCheckResult = await runOrchestraRole({
            params,
            modelConfig: plan.junior,
            role: round === 0 ? "junior-check" : `junior-check-${round}`,
            prompt: buildJuniorCheckPrompt(params.prompt.prompt, juniorResult.text, executorResults),
            allowedTools: READ_ONLY_AGENT_TOOLS,
            temperature: 0.1
        });
        results.push(juniorCheckResult);
        await params.callbacks?.onStatus?.("Оркестр: сеньор проверяет итоговое качество.");
        const seniorResult = await runOrchestraRole({
            params,
            modelConfig: plan.senior,
            role: round === 0 ? "senior" : `senior-recheck-${round}`,
            prompt: buildSeniorGatePrompt(params.prompt.prompt, juniorResult, juniorCheckResult, executorResults, reworkFeedback),
            allowedTools: READ_ONLY_AGENT_TOOLS,
            temperature: 0.1
        });
        results.push(seniorResult);
        seniorText = seniorResult.text;
        if (isSeniorAccepted(seniorText)) {
            accepted = true;
            break;
        }
        reworkFeedback = seniorText.trim();
        if (round < ORCHESTRA_MAX_REWORK_ROUNDS) {
            await params.callbacks?.onStatus?.("Оркестр: сеньор отправил результат на переработку.");
        }
    }
    const totalDurationMs = Date.now() - startTime;
    const mergedText = formatOrchestraResult(accepted, seniorText, results, totalDurationMs);
    const failedCount = results.filter((result) => !result.success).length;
    params.output.appendLine(`[orchestra] finished accepted=${accepted} results=${results.length} failed=${failedCount} duration=${totalDurationMs}ms`);
    const mergedThread = [
        ...params.baseThread,
        { role: "user", content: params.prompt.prompt },
        { role: "assistant", content: mergedText }
    ];
    return {
        success: accepted,
        results,
        mergedText,
        mergedThread,
        totalDurationMs,
        filesModified: collectParallelModifiedFiles(results)
    };
}
function buildRolePrompt(role, basePrompt) {
    switch (role) {
        case "author":
        case "coder":
            return `${basePrompt}\n\nРоль: Автор кода. Реализуй изменения в файлах, сохрани стиль проекта, не оставляй пустые имитации реализации и проверь результат.`;
        case "controller":
            return `${basePrompt}\n\nРоль: Контролёр. Проверь соответствие изменений запросу, найди лишние или пропущенные действия, укажи конкретные риски.`;
        case "senior":
        case "reviewer":
            return `${basePrompt}\n\nРоль: Сеньор. Дай финальную инженерную оценку качества, безопасности, типизации, edge cases и проверок.`;
        case "planner":
            return `${basePrompt}\n\nРоль: Планировщик. Составь детальный исполнимый план с зависимостями, рисками и проверками.`;
        default:
            return basePrompt;
    }
}
/**
 * Извлекает список изменённых файлов из треда
 */
function buildOrchestraPlan(configuredModels, fallbackModel) {
    const fallback = fallbackModel.trim();
    const makeModel = (role, modelId = fallback) => ({
        modelId,
        role,
        temperature: role === "senior" || role === "junior" ? 0.1 : undefined
    });
    const junior = configuredModels.find((model) => model.role === "junior" || model.role === "planner" || model.role === "controller")
        ?? makeModel("junior");
    const senior = configuredModels.find((model) => model.role === "senior" || model.role === "reviewer")
        ?? makeModel("senior");
    const configuredExecutors = configuredModels.filter((model) => (model.role === "executor" ||
        model.role === "worker" ||
        model.role === "author" ||
        model.role === "coder"));
    const executors = [];
    for (let i = 0; i < ORCHESTRA_EXECUTOR_COUNT; i += 1) {
        executors.push(configuredExecutors[i] ?? makeModel("executor"));
    }
    return { junior, executors, senior };
}
async function runOrchestraRole(input) {
    const startTime = Date.now();
    const agent = new agent_1.CodingAgent(input.params.output, input.params.extensionUri);
    const roleCallbacks = createRoleCallbacks(input.role, input.params.callbacks);
    const roleLabel = formatRoleLabel(input.role);
    try {
        await input.params.callbacks?.onStatus?.(`${roleLabel}: старт.`);
        const modelSettings = {
            ...input.params.baseSettings,
            providerId: input.modelConfig.modelId || input.params.baseSettings.providerId,
            model: input.modelConfig.modelId || input.params.baseSettings.model,
            temperature: input.temperature ?? input.modelConfig.temperature ?? input.params.baseSettings.temperature
        };
        const result = await agent.run([...input.params.baseThread], {
            ...input.params.prompt,
            prompt: input.prompt,
            requestedMode: input.allowedTools ? "verify" : input.params.prompt.requestedMode,
            temperatureOverride: modelSettings.temperature
        }, modelSettings, roleCallbacks, { allowedTools: input.allowedTools });
        const filesModified = result.filesModified?.length ? result.filesModified : extractModifiedFiles(result.thread);
        await input.params.callbacks?.onStatus?.(`${roleLabel}: завершён за ${Date.now() - startTime} мс${filesModified.length ? `, файлов: ${filesModified.length}` : ""}.`);
        return {
            modelId: modelSettings.model,
            role: input.role,
            success: true,
            text: result.assistantText,
            thread: result.thread,
            durationMs: Date.now() - startTime,
            filesModified,
            toolResults: result.toolResults
        };
    }
    catch (error) {
        if (isAbortLike(error) || input.params.callbacks?.signal?.aborted) {
            throw error;
        }
        const errorMessage = error instanceof Error ? error.message : "Unknown error";
        input.params.output.appendLine(`[orchestra] ${input.role} failed: ${formatErrorForLog(error)}`);
        await input.params.callbacks?.onStatus?.(`${roleLabel}: ошибка: ${errorMessage}`);
        return {
            modelId: input.modelConfig.modelId || input.params.baseSettings.model,
            role: input.role,
            success: false,
            text: `Ошибка ${input.role}: ${errorMessage}`,
            thread: [],
            durationMs: Date.now() - startTime,
            filesModified: []
        };
    }
    finally {
        agent.dispose();
    }
}
async function runExecutorInputs(inputs, concurrency) {
    const results = new Array(inputs.length);
    let nextIndex = 0;
    const workerCount = Math.min(concurrency, inputs.length);
    const workers = Array.from({ length: workerCount }, async () => {
        while (true) {
            const index = nextIndex;
            nextIndex += 1;
            if (index >= inputs.length) {
                return;
            }
            results[index] = await runOrchestraRole(inputs[index]);
        }
    });
    await Promise.all(workers);
    return results;
}
async function retryFailedExecutorsSequentially(inputs, results, callbacks) {
    const failedIndexes = results
        .map((result, index) => result.success ? -1 : index)
        .filter((index) => index >= 0);
    if (!failedIndexes.length) {
        return;
    }
    await callbacks?.onStatus?.(`Оркестр: ${failedIndexes.length} исполнитель(ей) завершились с ошибкой, повторяю их последовательно.`);
    for (const index of failedIndexes) {
        if (callbacks?.signal?.aborted) {
            throw createAbortError();
        }
        await callbacks?.onStatus?.(`Оркестр: повтор ${inputs[index].role}.`);
        results[index] = await runOrchestraRole(inputs[index]);
    }
}
function createRoleCallbacks(role, callbacks) {
    if (!callbacks) {
        return undefined;
    }
    const roleLabel = formatRoleLabel(role);
    return {
        ...callbacks,
        onStatus: async (message) => {
            await callbacks.onStatus?.(`${roleLabel}: ${message}`);
        },
        onTool: async (event) => {
            await callbacks.onTool?.({
                ...event,
                summary: `${roleLabel}: ${event.summary}`
            });
        }
    };
}
function formatRoleLabel(role) {
    if (role === "junior") {
        return "Младший агент";
    }
    if (role.startsWith("junior-check")) {
        return "Младший агент, проверка";
    }
    if (role.startsWith("executor-")) {
        const number = role.match(/\d+/)?.[0];
        return number ? `Исполнитель ${number}` : "Исполнитель";
    }
    if (role.startsWith("senior")) {
        return "Сеньор";
    }
    return role;
}
function clampExecutorConcurrency(value, max) {
    if (!Number.isFinite(value)) {
        return 1;
    }
    return Math.min(max, Math.max(1, Math.round(value)));
}
function createAbortError() {
    const error = new Error("Операция остановлена пользователем.");
    error.name = "AbortError";
    return error;
}
function isAbortLike(error) {
    return error instanceof Error && (error.name === "AbortError" ||
        /aborted|abort|остановлена пользователем|прервана пользователем/i.test(error.message));
}
function buildJuniorPrompt(userPrompt) {
    return [
        "Ты младший агент в оркестре разработки.",
        "Задача: изучить кодовую базу, найти релевантные файлы, команды проверки, риски и границы изменения.",
        "Файлы менять нельзя. Можно читать файлы, искать по проекту и запускать безопасные команды проверки/инспекции.",
        "Верни краткий отчет для исполнителей: файлы, наблюдения, план проверки, риски.",
        "",
        "Запрос пользователя:",
        userPrompt
    ].join("\n");
}
function buildExecutorPrompt(input) {
    const focus = [
        "основная реализация и минимальный рабочий путь",
        "краевые случаи, ошибки, устойчивость и типы",
        "интеграция, проверки, сборка и отсутствие регрессий"
    ][input.executorIndex] ?? "реализация";
    return [
        "Ты агент-исполнитель в оркестре. Вы работаете втроем одновременно в одной кодовой базе.",
        "Не откатывай чужие изменения. Перед правкой перечитай целевой файл и делай минимальные точечные изменения.",
        `Твой фокус: ${focus}.`,
        "Нужно принести сеньору работающий код: реальные изменения в файлах, проверка результата и честный отчет.",
        input.round > 0 ? "Это раунд переработки после замечаний сеньора. Исправь замечания, не переписывая лишнее." : "",
        input.reworkFeedback ? `Замечания сеньора:\n${input.reworkFeedback}` : "",
        "",
        "Контекст младшего агента:",
        input.juniorText || "(нет отчета)",
        "",
        "Запрос пользователя:",
        input.userPrompt
    ].filter(Boolean).join("\n");
}
function buildJuniorCheckPrompt(userPrompt, juniorText, executorResults) {
    return [
        "Ты младший агент контроля процесса.",
        "Перепроверь, что исполнители действительно работали с кодом, не оставили очевидные пропуски и запустили подходящие проверки.",
        "Файлы менять нельзя. Читай код и запускай безопасные команды проверки, если нужно.",
        "",
        "Исходный запрос:",
        userPrompt,
        "",
        "Первичный отчет младшего агента:",
        juniorText || "(нет отчета)",
        "",
        "Отчеты исполнителей:",
        summarizeResultsForPrompt(executorResults),
        "",
        "Верни короткий отчет для сеньора: что проверить, что подозрительно, какие команды уже прошли или не прошли."
    ].join("\n");
}
function buildSeniorGatePrompt(userPrompt, juniorResult, juniorCheckResult, executorResults, previousFeedback) {
    return [
        "Ты обязательный сеньор в оркестре разработки. Твоя задача - финальный gate качества.",
        "Файлы менять нельзя. Проверяй код чтением файлов и безопасными командами проверки. Если качество недостаточно, отправь на переработку.",
        "Первая строка ответа строго одна из двух:",
        "VERDICT: ACCEPT",
        "VERDICT: REWORK",
        "ACCEPT разрешен только если результат соответствует запросу, код реально внесен при необходимости, проверки разумны, нет очевидных регрессий.",
        "REWORK обязателен, если есть ошибки, нет рабочих изменений, слабая проверка, конфликт изменений или риск поломки.",
        "",
        "Запрос пользователя:",
        userPrompt,
        "",
        previousFeedback ? `Предыдущие замечания сеньора:\n${previousFeedback}\n` : "",
        "Отчет младшего агента:",
        juniorResult.text || "(нет отчета)",
        "",
        "Отчет младшего агента после исполнителей:",
        juniorCheckResult.text || "(нет отчета)",
        "",
        "Отчеты трех исполнителей:",
        summarizeResultsForPrompt(executorResults),
        "",
        "После VERDICT дай кратко: что принято или что конкретно переделать."
    ].filter(Boolean).join("\n");
}
function summarizeResultsForPrompt(results) {
    return results.map((result, index) => [
        `--- ${index + 1}. ${result.role} / ${result.modelId} / ${result.success ? "success" : "failed"} / ${result.durationMs}ms ---`,
        result.filesModified?.length ? `files: ${result.filesModified.join(", ")}` : "files: none detected",
        result.text || "(empty)"
    ].join("\n")).join("\n\n");
}
function isSeniorAccepted(text) {
    return /^VERDICT:\s*ACCEPT\b/im.test(text);
}
function collectParallelModifiedFiles(results) {
    const files = new Set();
    for (const result of results) {
        for (const file of result.filesModified ?? []) {
            files.add(file);
        }
        for (const toolResult of result.toolResults ?? []) {
            const change = toolResult.fileChange;
            if (change?.beforePath) {
                files.add(change.beforePath);
            }
            if (change?.afterPath) {
                files.add(change.afterPath);
            }
        }
    }
    return Array.from(files);
}
function formatOrchestraResult(accepted, seniorText, results, totalDurationMs) {
    const successfulExecutors = results.filter((result) => result.role.startsWith("executor-") && result.success).length;
    const failed = results.filter((result) => !result.success);
    const modifiedFiles = new Set();
    for (const result of results) {
        for (const file of result.filesModified ?? []) {
            modifiedFiles.add(file);
        }
    }
    return [
        `Оркестр завершен: ${accepted ? "сеньор принял итог" : "сеньор оставил замечания"}.`,
        `Исполнители: ${successfulExecutors}/3 успешных. Время: ${totalDurationMs}ms.`,
        modifiedFiles.size ? `Затронутые файлы: ${Array.from(modifiedFiles).slice(0, 12).join(", ")}` : "Затронутые файлы не определены автоматически.",
        failed.length ? `Ошибки ролей: ${failed.map((result) => `${result.role}: ${result.text.slice(0, 120)}`).join("; ")}` : "",
        "",
        seniorText.trim() || "Сеньор не вернул текстовый итог."
    ].filter(Boolean).join("\n");
}
function extractModifiedFiles(thread) {
    const files = new Set();
    for (const msg of thread) {
        if (msg.role === "tool" && msg.content) {
            const content = msg.content.toString();
            // Простой поиск путей к файлам
            const pathMatches = content.match(/(?:[A-Za-z]:\\|\/)?(?:[\w\-\.]+\/)*[\w\-\.]+\.[\w]+/g);
            if (pathMatches) {
                for (const path of pathMatches) {
                    files.add(path);
                }
            }
        }
    }
    return Array.from(files);
}
/**
 * Объединяет результаты согласно стратегии
 */
function mergeResults(results, strategy) {
    const successfulResults = results.filter(r => r.success);
    if (successfulResults.length === 0) {
        return "Все агенты завершились с ошибкой.";
    }
    switch (strategy) {
        case "first_complete":
            const first = successfulResults.reduce((prev, curr) => curr.durationMs < prev.durationMs ? curr : prev);
            return `[Первый результат за ${first.durationMs}ms]\n${first.text}`;
        case "best_result":
            const best = successfulResults
                .map((result) => ({ result, score: scoreParallelResult(result) }))
                .sort((left, right) => right.score - left.score || left.result.durationMs - right.result.durationMs)[0].result;
            return `[Лучший результат: ${best.modelId} (${best.role}) за ${best.durationMs}ms]\n${best.text}`;
        case "vote":
            // Голосование - упрощенная версия
            return `[Голосование] Успешных результатов: ${successfulResults.length}/${results.length}\n` +
                successfulResults.map(r => `- ${r.modelId}: ${r.text.slice(0, 100)}...`).join("\n");
        case "sequential":
        default:
            // Последовательное объединение
            return results.map(r => {
                const status = r.success ? "✓" : "✗";
                return `${status} ${r.modelId} [${r.role}]: ${r.text}`;
            }).join("\n\n");
    }
}
function scoreParallelResult(result) {
    const text = result.text.toLowerCase();
    let score = 0;
    if (result.filesModified?.length) {
        score += Math.min(result.filesModified.length, 10) * 3;
    }
    if (/провер|test|compile|build|lint|валид/i.test(result.text)) {
        score += 8;
    }
    if (/исправ|готов|сделан|implemented|fixed|completed/i.test(result.text)) {
        score += 5;
    }
    if (/ошибка|failed|error|не удалось|blocked/i.test(text)) {
        score -= 6;
    }
    score += Math.min(result.text.length / 500, 6);
    return score;
}
/**
 * Объединяет треды
 */
function mergeThreads(results) {
    const merged = [];
    for (const result of results) {
        merged.push(...result.thread);
    }
    return merged;
}
/**
 * Формирует заголовок мульти-агент режима
 */
function formatMultiAgentHeader(mode) {
    return [
        "Мульти-агент режим:",
        `- Режим: ${mode}`,
        "- Роли: Автор кода -> Контролёр -> Сеньор (в implement/refactor), либо Контролёр + Сеньор (в planning/architecture/review/verify)"
    ].join("\n");
}
/**
 * Форматирует заголовок параллельного режима
 */
function formatParallelHeader(config) {
    if (!config.enabled) {
        return "Параллельный режим: выключен";
    }
    return [
        "Параллельный режим:",
        `- Моделей: ${config.models.length}`,
        `- Макс. параллельность: ${config.maxConcurrency}`,
        `- Стратегия объединения: ${config.mergeStrategy}`,
        "- Модели:"
    ].concat(config.models.map(m => `  - ${m.modelId} [${m.role}]`)).join("\n");
}
function formatErrorForLog(error) {
    if (error instanceof Error) {
        const code = error.code;
        const codeText = code ? ` code=${code}` : "";
        return `${error.name}: ${error.message}${codeText}${error.stack ? `\n${error.stack}` : ""}`;
    }
    return String(error);
}
//# sourceMappingURL=multiAgentCoordinator.js.map