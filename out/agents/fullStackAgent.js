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
exports.FullStackAgent = void 0;
exports.createFullStackAgent = createFullStackAgent;
exports.formatFullStackResult = formatFullStackResult;
const vscode = __importStar(require("vscode"));
const fs = __importStar(require("node:fs/promises"));
const path = __importStar(require("node:path"));
const agent_1 = require("../agent");
const codeValidator_1 = require("../codeValidator");
const terminalRunner_1 = require("../terminalRunner");
const DEFAULT_FULLSTACK_CONFIG = {
    maxPlanningIterations: 3,
    maxExecutionIterations: 10,
    enableSelfCorrection: true,
    enableValidation: true,
    autoFixErrors: true,
    planningTemperature: 0.3,
    executionTemperature: 0.4
};
/**
 * Создает полностью автономный агент, который сам планирует и выполняет задачи
 */
function createFullStackAgent(output, extensionUri, config) {
    return new FullStackAgent(output, extensionUri, { ...DEFAULT_FULLSTACK_CONFIG, ...config });
}
/**
 * FullStackAgent - полностью автономный агент
 *
 * Основные возможности:
 * 1. Автоматическое планирование задач на основе запроса пользователя
 * 2. Самостоятельное выполнение задач без внешнего управления
 * 3. Встроенная самокоррекция и валидация
 * 4. Отслеживание состояния задач
 */
class FullStackAgent {
    output;
    extensionUri;
    config;
    terminalRunner;
    tasks = new Map();
    executionLog = [];
    taskIdCounter = 0;
    planningCompleted = false;
    executionCompleted = false;
    constructor(output, extensionUri, config) {
        this.output = output;
        this.extensionUri = extensionUri;
        this.config = config;
        this.terminalRunner = new terminalRunner_1.TerminalCommandRunner((message) => this.output.appendLine(message));
    }
    dispose() {
        this.terminalRunner.dispose();
    }
    /**
     * Выполняет полный цикл: планирование -> выполнение -> самокоррекция
     */
    async run(prompt, settings, callbacks) {
        const startTime = Date.now();
        const agent = new agent_1.CodingAgent(this.output, this.extensionUri);
        this.log("=== FullStack Agent Start ===");
        this.log(`Prompt: ${prompt.slice(0, 100)}...`);
        try {
            // Фаза 1: Планирование
            await callbacks?.onStatus?.("Фаза планирования...");
            this.log("--- Planning Phase ---");
            const plan = await this.runPlanningPhase(prompt, agent, settings, callbacks);
            this.planningCompleted = true;
            this.log(`Plan generated: ${plan.slice(0, 200)}...`);
            await callbacks?.onStatus?.("Планирование завершено");
            // Фаза 2: Выполнение
            await callbacks?.onStatus?.("Фаза выполнения...");
            this.log("--- Execution Phase ---");
            await this.runExecutionPhase(prompt, plan, agent, settings, callbacks);
            this.executionCompleted = true;
            await callbacks?.onStatus?.("Выполнение завершено");
            // Фаза 3: Самокоррекция (если включена)
            if (this.config.enableSelfCorrection) {
                await callbacks?.onStatus?.("Фаза самокоррекции...");
                this.log("--- Self-Correction Phase ---");
                await this.runSelfCorrectionPhase(agent, settings, callbacks);
                await callbacks?.onStatus?.("Самокоррекция завершена");
            }
            // Фаза 4: Валидация (если включена)
            if (this.config.enableValidation) {
                await callbacks?.onStatus?.("Фаза валидации...");
                this.log("--- Validation Phase ---");
                await this.runValidationPhase(settings, callbacks);
                await callbacks?.onStatus?.("Валидация завершена");
            }
            const duration = Date.now() - startTime;
            this.log(`=== FullStack Agent Complete in ${duration}ms ===`);
            return {
                success: true,
                tasks: Array.from(this.tasks.values()),
                plan,
                executionLog: [...this.executionLog],
                totalDurationMs: duration
            };
        }
        catch (error) {
            const errorMessage = error instanceof Error ? error.message : "Unknown error";
            this.log(`Error: ${errorMessage}`);
            return {
                success: false,
                tasks: Array.from(this.tasks.values()),
                plan: "Ошибка при выполнении",
                executionLog: [...this.executionLog],
                totalDurationMs: Date.now() - startTime
            };
        }
    }
    /**
     * Фаза планирования - генерация списка задач
     */
    async runPlanningPhase(prompt, agent, settings, callbacks) {
        const planningSettings = {
            ...settings,
            temperature: this.config.planningTemperature,
        };
        const planningPrompt = this.buildPlanningPrompt(prompt);
        const result = await agent.run([], { prompt: planningPrompt, temperatureOverride: planningSettings.temperature }, planningSettings, callbacks);
        // Парсим задачи из результата
        const tasks = this.parseTasksFromResult(result.assistantText);
        for (const task of tasks) {
            this.tasks.set(task.id, task);
        }
        return result.assistantText;
    }
    /**
     * Фаза выполнения - выполнение всех задач
     */
    async runExecutionPhase(prompt, plan, agent, settings, callbacks) {
        const executionSettings = {
            ...settings,
            temperature: this.config.executionTemperature,
        };
        const pendingTasks = this.getPendingTasks();
        for (let i = 0; i < pendingTasks.length; i++) {
            const task = pendingTasks[i];
            // Проверяем зависимости
            if (!this.canExecuteTask(task)) {
                this.log(`Task ${task.id} waiting for dependencies`);
                continue;
            }
            await callbacks?.onStatus?.(`Выполнение задачи ${i + 1}/${pendingTasks.length}: ${task.description.slice(0, 50)}...`);
            task.status = "in_progress";
            this.tasks.set(task.id, task);
            try {
                const taskPrompt = this.buildTaskPrompt(prompt, plan, task);
                const result = await agent.run([], { prompt: taskPrompt, temperatureOverride: executionSettings.temperature }, executionSettings, callbacks);
                task.status = "completed";
                this.log(`Task ${task.id} completed: ${result.assistantText.slice(0, 100)}...`);
            }
            catch (error) {
                const errorMessage = error instanceof Error ? error.message : "Unknown error";
                task.status = "failed";
                this.log(`Task ${task.id} failed: ${errorMessage}`);
                if (this.config.autoFixErrors) {
                    // Пытаемся исправить ошибку
                    this.log(`Attempting auto-fix for task ${task.id}`);
                }
            }
            this.tasks.set(task.id, task);
        }
    }
    /**
     * Фаза самокоррекции - проверка и исправление ошибок
     */
    async runSelfCorrectionPhase(agent, settings, callbacks) {
        const failedTasks = Array.from(this.tasks.values()).filter(t => t.status === "failed");
        if (failedTasks.length === 0) {
            this.log("No failed tasks to correct");
            return;
        }
        this.log(`Found ${failedTasks.length} failed tasks, attempting correction...`);
        // Повторяем неудавшиеся задачи с другими параметрами
        for (const task of failedTasks) {
            task.status = "pending"; // Сбрасываем статус для повторной попытки
            try {
                const correctionPrompt = `Исправь ошибку в задаче: ${task.description}\nПредыдущая ошибка была связана с выполнением задачи. Попробуй другой подход.`;
                await agent.run([], { prompt: correctionPrompt, temperatureOverride: 0.5 }, settings, callbacks);
                task.status = "completed";
                this.log(`Task ${task.id} corrected and completed`);
            }
            catch (error) {
                const errorMessage = error instanceof Error ? error.message : "Unknown error";
                this.log(`Task ${task.id} correction failed: ${errorMessage}`);
            }
            this.tasks.set(task.id, task);
        }
    }
    /**
     * Фаза валидации - проверка изменённых файлов
     */
    async runValidationPhase(settings, callbacks) {
        const completedTasks = Array.from(this.tasks.values()).filter(t => t.status === "completed");
        if (completedTasks.length === 0) {
            this.log("No completed tasks to validate");
            return;
        }
        this.log(`Validating ${completedTasks.length} completed tasks...`);
        const targets = await this.findValidationTargets();
        if (targets.length === 0) {
            this.log("Validation skipped: no supported source files found");
            await callbacks?.onStatus?.("Валидация: подходящие файлы не найдены");
            return;
        }
        const validator = new codeValidator_1.CodeValidator(this.output);
        const validation = await validator.validateFiles(targets, settings);
        const report = validator.generateReport(validation);
        this.log(report);
        await callbacks?.onStatus?.(`Валидация: ${validation.summary.passedFiles}/${validation.summary.totalFiles} файлов без ошибок, проблем: ${validation.summary.totalIssues}`);
    }
    async findValidationTargets() {
        const workspaceRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
        if (!workspaceRoot) {
            return [];
        }
        const results = [];
        const queue = [workspaceRoot];
        const ignored = new Set(["node_modules", ".git", "out", "dist", "coverage", ".vscode"]);
        const supported = new Set([".ts", ".tsx", ".js", ".jsx"]);
        while (queue.length && results.length < 40) {
            const current = queue.shift();
            if (!current) {
                break;
            }
            let entries;
            try {
                entries = await fs.readdir(current, { withFileTypes: true });
            }
            catch {
                continue;
            }
            for (const entry of entries) {
                const nextPath = path.join(current, entry.name);
                if (entry.isDirectory()) {
                    if (!ignored.has(entry.name)) {
                        queue.push(nextPath);
                    }
                    continue;
                }
                if (entry.isFile() && supported.has(path.extname(entry.name).toLowerCase())) {
                    results.push(nextPath);
                    if (results.length >= 40) {
                        break;
                    }
                }
            }
        }
        return results;
    }
    /**
     * Строит промпт для фазы планирования
     */
    buildPlanningPrompt(userPrompt) {
        return [
            "Ты автономный планировщик разработки.",
            "Проанализируй запрос пользователя и составь исполнимый план задач без пустых имитаций реализации.",
            "Для каждой задачи укажи id, описание, приоритет и зависимости.",
            "Задачи должны быть конкретными: чтение контекста, изменение файлов, проверка результата.",
            "",
            "Запрос пользователя:",
            userPrompt,
            "",
            "Верни только JSON-массив без Markdown:",
            "[",
            '  {"id": "task-1", "description": "...", "priority": 1, "dependencies": []},',
            '  {"id": "task-2", "description": "...", "priority": 2, "dependencies": ["task-1"]}',
            "]"
        ].join("\n");
    }
    /**
     * Строит промпт для выполнения конкретной задачи
     */
    buildTaskPrompt(userPrompt, plan, task) {
        return [
            "Полный план:",
            plan,
            "",
            "Текущая задача:",
            task.description,
            "",
            "Выполни эту задачу доступными инструментами.",
            "Не оставляй пустые имитации реализации. После выполнения перечитай изменённые места и запусти релевантную проверку.",
            "В финале сообщи: что изменено, какие файлы затронуты, какая проверка выполнена."
        ].join("\n");
    }
    /**
     * Парсит задачи из результата планирования
     */
    parseTasksFromResult(text) {
        const tasks = [];
        // Пытаемся найти JSON в тексте
        const jsonMatch = text.match(/\[[\s\S]*\]/);
        if (!jsonMatch) {
            // Если JSON не найден, создаем одну задачу из всего текста
            const task = {
                id: this.nextTaskId(),
                description: text,
                status: "pending",
                priority: 1,
                dependencies: []
            };
            tasks.push(task);
            return tasks;
        }
        try {
            const parsed = JSON.parse(jsonMatch[0]);
            if (Array.isArray(parsed)) {
                for (const item of parsed) {
                    if (item.description) {
                        tasks.push({
                            id: item.id || this.nextTaskId(),
                            description: item.description,
                            status: "pending",
                            priority: item.priority || 1,
                            dependencies: item.dependencies || []
                        });
                    }
                }
            }
        }
        catch {
            // Если JSON не распознан, создаем задачу из текста
            tasks.push({
                id: this.nextTaskId(),
                description: text,
                status: "pending",
                priority: 1,
                dependencies: []
            });
        }
        return tasks;
    }
    /**
     * Проверяет, может ли задача быть выполнена (зависимости удовлетворены)
     */
    canExecuteTask(task) {
        if (task.dependencies.length === 0) {
            return true;
        }
        for (const depId of task.dependencies) {
            const depTask = this.tasks.get(depId);
            if (!depTask || depTask.status !== "completed") {
                return false;
            }
        }
        return true;
    }
    /**
     * Возвращает список ожидающих задач
     */
    getPendingTasks() {
        return Array.from(this.tasks.values())
            .filter(t => t.status === "pending")
            .sort((a, b) => a.priority - b.priority);
    }
    /**
     * Генерирует следующий ID задачи
     */
    nextTaskId() {
        return `task-${++this.taskIdCounter}`;
    }
    /**
     * Логирует сообщение
     */
    log(message) {
        const timestamp = new Date().toISOString().slice(11, 19);
        const logMessage = `[${timestamp}] ${message}`;
        this.executionLog.push(logMessage);
        this.output.appendLine(logMessage);
    }
}
exports.FullStackAgent = FullStackAgent;
/**
 * Форматирует результат FullStackAgent для отображения пользователю
 */
function formatFullStackResult(result) {
    const lines = [];
    lines.push("=== Полный цикл FullStack Agent ===");
    lines.push(`Длительность: ${result.totalDurationMs}ms`);
    lines.push(`Статус: ${result.success ? "✓ Успех" : "✗ Ошибка"}`);
    lines.push("");
    lines.push("Задачи:");
    for (const task of result.tasks) {
        const statusIcon = task.status === "completed" ? "✓" :
            task.status === "failed" ? "✗" :
                task.status === "in_progress" ? "▶" : "○";
        lines.push(`  ${statusIcon} [${task.priority}] ${task.description}`);
    }
    if (result.plan) {
        lines.push("");
        lines.push("План:");
        lines.push(result.plan.slice(0, 500) + (result.plan.length > 500 ? "..." : ""));
    }
    return lines.join("\n");
}
//# sourceMappingURL=fullStackAgent.js.map