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
exports.SelfCorrectionSystem = void 0;
const vscode = __importStar(require("vscode"));
const fs = __importStar(require("node:fs/promises"));
const path = __importStar(require("node:path"));
class SelfCorrectionSystem {
    output;
    filesystemTools;
    skillManager;
    mcpManager;
    terminalRunner;
    constructor(output, filesystemTools, skillManager, mcpManager, terminalRunner) {
        this.output = output;
        this.filesystemTools = filesystemTools;
        this.skillManager = skillManager;
        this.mcpManager = mcpManager;
        this.terminalRunner = terminalRunner;
    }
    /**
     * Основной метод для перепроверки и автоисправления ошибок
     */
    async verifyAndAutoCorrect(context, settings) {
        this.output.appendLine("[self-correction] Начинаю перепроверку и автоисправление");
        // 1. Сбор информации о последних изменениях
        const recentChanges = await this.collectRecentChanges(context);
        // 2. Валидация кода
        const validationResults = await this.validateCode(recentChanges, settings);
        // 3. Анализ результатов валидации
        const criticalIssues = validationResults.issues.filter(issue => issue.severity === "error");
        const warnings = validationResults.issues.filter(issue => issue.severity === "warning");
        // 4. Если нет критических ошибок - возвращаем успех
        if (criticalIssues.length === 0) {
            this.output.appendLine("[self-correction] Критических ошибок не найдено");
            return {
                corrected: false,
                issuesRemaining: warnings,
                summary: `Проверка пройдена. Предупреждений: ${warnings.length}`
            };
        }
        // 5. Попытка автоисправления
        this.output.appendLine(`[self-correction] Найдено критических ошибок: ${criticalIssues.length}. Пытаюсь исправить...`);
        const fixResults = await this.attemptAutoFix(criticalIssues, context, settings);
        // 6. Повторная валидация после исправлений
        const revalidationResults = await this.validateCode(await this.collectRecentChanges(context), settings);
        const remainingCritical = revalidationResults.issues.filter(issue => issue.severity === "error");
        // 7. Формирование результата
        const wasCorrected = fixResults.fixedIssues.length > 0;
        const summary = wasCorrected
            ? `Исправлено ${fixResults.fixedIssues.length} из ${criticalIssues.length} ошибок. Осталось критических: ${remainingCritical.length}`
            : `Не удалось исправить ошибки автоматически. Осталось критических: ${remainingCritical.length}`;
        return {
            corrected: wasCorrected,
            issuesRemaining: [...remainingCritical, ...warnings],
            summary,
            newThread: fixResults.newThreadAdditions
        };
    }
    /**
     * Собирает информацию о недавних изменениях в файлах
     */
    async collectRecentChanges(context) {
        const modifiedFiles = [];
        const createdFiles = [];
        const deletedFiles = [];
        // Анализируем результаты выполнения инструментов
        for (const toolResult of context.executedTools) {
            if (toolResult.fileChange) {
                switch (toolResult.fileChange.kind) {
                    case "create":
                        createdFiles.push(toolResult.fileChange.afterPath || "");
                        break;
                    case "update":
                        modifiedFiles.push(toolResult.fileChange.afterPath || toolResult.fileChange.beforePath || "");
                        break;
                    case "delete":
                        deletedFiles.push(toolResult.fileChange.beforePath || "");
                        break;
                    case "move":
                        deletedFiles.push(toolResult.fileChange.beforePath || "");
                        createdFiles.push(toolResult.fileChange.afterPath || "");
                        break;
                }
            }
        }
        return {
            modifiedFiles: modifiedFiles.filter(Boolean),
            createdFiles: createdFiles.filter(Boolean),
            deletedFiles: deletedFiles.filter(Boolean),
            toolResults: context.executedTools
        };
    }
    /**
     * Выполняет валидацию кода с использованием доступных инструментов
     */
    async validateCode(changes, settings) {
        const issues = [];
        const suggestions = [];
        let canAutoFix = true;
        // 1. Проверка синтаксиса TypeScript/JavaScript
        if (changes.modifiedFiles.length > 0 || changes.createdFiles.length > 0) {
            const tsIssues = await this.validateTypeScriptSyntax([
                ...changes.modifiedFiles,
                ...changes.createdFiles
            ]);
            issues.push(...tsIssues);
        }
        // 2. Проверка через терминальные команды (если разрешено)
        if (settings.allowTerminalCommands) {
            const terminalIssues = await this.validateViaTerminal(changes);
            issues.push(...terminalIssues);
        }
        // 3. Проверка через MCP инструменты
        if (settings.enableMcp) {
            const mcpIssues = await this.validateViaMCP(changes);
            issues.push(...mcpIssues);
        }
        // 4. Проверка через Skills
        if (settings.enableSkills) {
            const skillIssues = await this.validateViaSkills(changes);
            issues.push(...skillIssues);
        }
        // Определяем, можно ли автоматически исправить
        canAutoFix = issues.every(issue => issue.type === "syntax" ||
            issue.type === "style" ||
            (issue.type === "type" && issue.severity === "warning"));
        return {
            isValid: issues.filter(i => i.severity === "error").length === 0,
            issues,
            suggestions,
            canAutoFix
        };
    }
    /**
     * Проверка синтаксиса TypeScript
     */
    async validateTypeScriptSyntax(filePaths) {
        const issues = [];
        // Фильтруем только TypeScript/JavaScript файлы
        const tsFiles = filePaths.filter(path => path.endsWith('.ts') ||
            path.endsWith('.tsx') ||
            path.endsWith('.js') ||
            path.endsWith('.jsx'));
        if (tsFiles.length === 0) {
            return issues;
        }
        try {
            this.output.appendLine(`[validation] Проверка синтаксиса для ${tsFiles.length} файлов`);
            for (const filePath of tsFiles) {
                const content = await this.readFile(filePath);
                if (!content) {
                    continue;
                }
                issues.push(...validateJavaScriptLikeSyntax(filePath, content));
            }
        }
        catch (error) {
            this.output.appendLine(`[validation] Ошибка при проверке синтаксиса: ${error}`);
        }
        return issues;
    }
    /**
     * Проверка через терминальные команды
     */
    async validateViaTerminal(changes) {
        const issues = [];
        try {
            const workspaceRoot = getWorkspaceRoot();
            const packageJsonPath = path.join(workspaceRoot, "package.json");
            const hasPackageJson = await this.hasFile(packageJsonPath);
            if (hasPackageJson) {
                const packageJson = JSON.parse(await fs.readFile(packageJsonPath, "utf8"));
                const scripts = packageJson.scripts ?? {};
                const commands = selectValidationCommands(scripts);
                for (const command of commands) {
                    this.output.appendLine(`[validation] Запуск проверки: ${command}`);
                    const result = await this.terminalRunner.run({
                        command,
                        cwd: workspaceRoot,
                        timeoutMs: 120_000
                    });
                    if (result.exitCode !== 0 || result.timedOut) {
                        issues.push({
                            type: command.includes("lint") ? "style" : "type",
                            severity: "error",
                            filePath: workspaceRoot,
                            message: `Команда проверки завершилась неуспешно: ${command}`,
                            suggestion: summarizeTerminalFailure(result.output, result.timedOut)
                        });
                    }
                }
            }
            const hasEslintConfig = await this.hasFile(path.join(workspaceRoot, ".eslintrc.js")) ||
                await this.hasFile(path.join(workspaceRoot, ".eslintrc.json")) ||
                await this.hasFile(path.join(workspaceRoot, "eslint.config.js"));
            if (hasEslintConfig && !issues.some((issue) => issue.message.includes("npm run lint"))) {
                this.output.appendLine("[validation] Запуск ESLint для проверки стиля");
                const result = await this.terminalRunner.run({
                    command: "npx eslint . --max-warnings=0",
                    cwd: workspaceRoot,
                    timeoutMs: 120_000
                });
                if (result.exitCode !== 0 || result.timedOut) {
                    issues.push({
                        type: "style",
                        severity: "error",
                        filePath: workspaceRoot,
                        message: "ESLint нашёл проблемы.",
                        suggestion: summarizeTerminalFailure(result.output, result.timedOut)
                    });
                }
            }
        }
        catch (error) {
            this.output.appendLine(`[validation] Ошибка при терминальной проверке: ${error}`);
        }
        return issues;
    }
    /**
     * Проверка через MCP инструменты
     */
    async validateViaMCP(changes) {
        const issues = [];
        try {
            const mcpTools = this.mcpManager.getDefinitions();
            const files = [...changes.modifiedFiles, ...changes.createdFiles];
            for (const tool of mcpTools) {
                if (tool.function.name.includes('validate') ||
                    tool.function.name.includes('check') ||
                    tool.function.name.includes('lint')) {
                    this.output.appendLine(`[validation] Использую MCP инструмент: ${tool.function.name}`);
                    try {
                        const result = await this.mcpManager.execute(tool.function.name, JSON.stringify({
                            files,
                            changedFiles: files
                        }));
                        issues.push(...parseExternalValidationResult("mcp", tool.function.name, result.content, files));
                    }
                    catch (error) {
                        this.output.appendLine(`[validation] MCP инструмент ${tool.function.name} недоступен для автопроверки: ${error}`);
                    }
                }
            }
        }
        catch (error) {
            this.output.appendLine(`[validation] Ошибка при MCP проверке: ${error}`);
        }
        return issues;
    }
    /**
     * Проверка через Skills
     */
    async validateViaSkills(changes) {
        const issues = [];
        try {
            if (this.skillManager.hasTool("read_skill")) {
                this.output.appendLine("[validation] Использую verify skill для перепроверки");
                const result = await this.skillManager.execute("read_skill", JSON.stringify({ skill: "verify" }));
                const files = [...changes.modifiedFiles, ...changes.createdFiles];
                issues.push(...parseExternalValidationResult("skill", "verify", result.content, files));
            }
        }
        catch (error) {
            this.output.appendLine(`[validation] Ошибка при проверке через skills: ${error}`);
        }
        return issues;
    }
    /**
     * Попытка автоматического исправления ошибок
     */
    async attemptAutoFix(issues, context, settings) {
        const fixedIssues = [];
        const failedIssues = [];
        const newThreadAdditions = [];
        // Группируем ошибки по типу и файлу
        const issuesByFile = new Map();
        for (const issue of issues) {
            if (!issuesByFile.has(issue.filePath)) {
                issuesByFile.set(issue.filePath, []);
            }
            issuesByFile.get(issue.filePath).push(issue);
        }
        // Пытаемся исправить каждую группу
        for (const [filePath, fileIssues] of issuesByFile) {
            try {
                const canFix = fileIssues.every(issue => issue.type === "syntax" ||
                    issue.type === "style" ||
                    (issue.type === "type" && issue.severity === "warning"));
                if (!canFix) {
                    failedIssues.push(...fileIssues);
                    continue;
                }
                // Читаем текущее содержимое файла
                const currentContent = await this.readFile(filePath);
                if (!currentContent) {
                    failedIssues.push(...fileIssues);
                    continue;
                }
                // Генерируем исправления
                const fixes = await this.generateFixes(fileIssues, currentContent, context);
                if (fixes.length > 0) {
                    // Применяем исправления
                    const fixedContent = this.applyFixes(currentContent, fixes);
                    // Записываем исправленный файл
                    await this.writeFile(filePath, fixedContent);
                    fixedIssues.push(...fileIssues);
                    // Добавляем запись в thread
                    newThreadAdditions.push({
                        role: "system",
                        content: `Автоисправление: исправлены ${fileIssues.length} проблем в файле ${filePath}`
                    });
                    this.output.appendLine(`[auto-fix] Исправлен файл: ${filePath}`);
                }
                else {
                    failedIssues.push(...fileIssues);
                }
            }
            catch (error) {
                this.output.appendLine(`[auto-fix] Ошибка при исправлении файла ${filePath}: ${error}`);
                failedIssues.push(...fileIssues);
            }
        }
        return {
            fixedIssues,
            failedIssues,
            newThreadAdditions: newThreadAdditions.length > 0 ? newThreadAdditions : undefined
        };
    }
    /**
     * Генерирует исправления для ошибок
     */
    async generateFixes(issues, currentContent, context) {
        const fixes = [];
        for (const issue of issues) {
            if (issue.type === "syntax" && issue.line) {
                const lines = currentContent.split('\n');
                if (issue.line <= lines.length) {
                    const lineContent = lines[issue.line - 1];
                    if (shouldAppendSemicolon(issue, lineContent)) {
                        fixes.push({
                            line: issue.line,
                            oldText: lineContent,
                            newText: lineContent + ';'
                        });
                    }
                }
            }
        }
        return fixes;
    }
    /**
     * Применяет исправления к содержимому файла
     */
    applyFixes(content, fixes) {
        const lines = content.split('\n');
        for (const fix of fixes) {
            if (fix.line >= 1 && fix.line <= lines.length) {
                lines[fix.line - 1] = fix.newText;
            }
        }
        return lines.join('\n');
    }
    /**
     * Проверяет существование файла через fs
     */
    async hasFile(filePath) {
        try {
            await fs.access(filePath);
            return true;
        }
        catch {
            return false;
        }
    }
    /**
     * Читает файл через fs
     */
    async readFile(filePath) {
        try {
            return await fs.readFile(filePath, 'utf-8');
        }
        catch {
            return '';
        }
    }
    /**
     * Записывает файл через fs
     */
    async writeFile(filePath, content) {
        try {
            await fs.writeFile(filePath, content, 'utf-8');
        }
        catch (error) {
            this.output.appendLine(`[self-correction] Ошибка записи файла ${filePath}: ${error}`);
            throw error;
        }
    }
}
exports.SelfCorrectionSystem = SelfCorrectionSystem;
function getWorkspaceRoot() {
    return vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? process.cwd();
}
function selectValidationCommands(scripts) {
    const preferredScripts = ["compile", "typecheck", "check", "test", "lint", "build"];
    const selected = [];
    for (const scriptName of preferredScripts) {
        const script = scripts[scriptName];
        if (!script || isPlaceholderNpmScript(script)) {
            continue;
        }
        selected.push(`npm run ${scriptName}`);
        if (selected.length >= 3) {
            break;
        }
    }
    return selected;
}
function isPlaceholderNpmScript(script) {
    const normalized = script.toLowerCase();
    const markers = ["no test specified", ["not", "implemented"].join(" ")];
    return markers.some((marker) => normalized.includes(marker));
}
function summarizeTerminalFailure(output, timedOut) {
    const lines = output
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean);
    const important = lines.filter((line) => /error|failed|fail|ошибка|ошибки|cannot|не удалось/i.test(line));
    const source = important.length ? important : lines.slice(-8);
    const summary = source.slice(0, 8).join(" | ");
    return timedOut
        ? `Проверка завершилась по таймауту. Последний вывод: ${summary || "(нет вывода)"}`
        : summary || "Команда вернула ненулевой код без вывода.";
}
function validateJavaScriptLikeSyntax(filePath, content) {
    const issues = [];
    const stack = [];
    let line = 1;
    let column = 0;
    let state = "code";
    let escaped = false;
    const openers = {
        "(": ")",
        "[": "]",
        "{": "}"
    };
    const closers = new Set(Object.values(openers));
    for (let index = 0; index < content.length; index += 1) {
        const char = content[index];
        const next = content[index + 1];
        column += 1;
        if (char === "\n") {
            line += 1;
            column = 0;
            if (state === "line-comment") {
                state = "code";
            }
            escaped = false;
            continue;
        }
        if (state === "line-comment") {
            continue;
        }
        if (state === "block-comment") {
            if (char === "*" && next === "/") {
                state = "code";
                index += 1;
                column += 1;
            }
            continue;
        }
        if (state === "single" || state === "double" || state === "template") {
            if (escaped) {
                escaped = false;
                continue;
            }
            if (char === "\\") {
                escaped = true;
                continue;
            }
            if ((state === "single" && char === "'") || (state === "double" && char === "\"") || (state === "template" && char === "`")) {
                state = "code";
            }
            continue;
        }
        if (char === "/" && next === "/") {
            state = "line-comment";
            index += 1;
            column += 1;
            continue;
        }
        if (char === "/" && next === "*") {
            state = "block-comment";
            index += 1;
            column += 1;
            continue;
        }
        if (char === "'") {
            state = "single";
            continue;
        }
        if (char === "\"") {
            state = "double";
            continue;
        }
        if (char === "`") {
            state = "template";
            continue;
        }
        if (openers[char]) {
            stack.push({ char, line, column });
            continue;
        }
        if (closers.has(char)) {
            const last = stack.pop();
            if (!last || openers[last.char] !== char) {
                issues.push({
                    type: "syntax",
                    severity: "error",
                    filePath,
                    line,
                    column,
                    message: `Лишний или неверный закрывающий символ "${char}".`,
                    suggestion: "Проверьте баланс скобок рядом с этой строкой."
                });
            }
        }
    }
    if (state === "single" || state === "double" || state === "template" || state === "block-comment") {
        issues.push({
            type: "syntax",
            severity: "error",
            filePath,
            line,
            column,
            message: "Незавершённая строка, шаблонная строка или блочный комментарий.",
            suggestion: "Закройте строковый литерал или комментарий."
        });
    }
    for (const entry of stack.reverse()) {
        issues.push({
            type: "syntax",
            severity: "error",
            filePath,
            line: entry.line,
            column: entry.column,
            message: `Незакрытый символ "${entry.char}".`,
            suggestion: `Добавьте закрывающий символ "${openers[entry.char]}" в корректном месте.`
        });
    }
    return issues;
}
function parseExternalValidationResult(source, toolName, content, files) {
    const issueLines = content
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => /^(error|failed|fail|critical|ошибка|ошибки)\b/i.test(line));
    return issueLines.slice(0, 10).map((message) => ({
        type: source === "mcp" ? "logic" : "style",
        severity: "error",
        filePath: files[0] ?? getWorkspaceRoot(),
        message: `${source}:${toolName}: ${message}`,
        suggestion: "Проверьте вывод внешней проверки и исправьте указанную проблему."
    }));
}
function shouldAppendSemicolon(issue, lineContent) {
    const trimmed = lineContent.trim();
    if (!trimmed || trimmed.endsWith(";") || trimmed.endsWith("{") || trimmed.endsWith("}") || trimmed.endsWith(",")) {
        return false;
    }
    const hint = `${issue.message} ${issue.suggestion ?? ""}`.toLowerCase();
    return hint.includes("semicolon") || hint.includes("точк") || hint.includes("';'") || hint.includes("; expected");
}
//# sourceMappingURL=selfCorrection.js.map