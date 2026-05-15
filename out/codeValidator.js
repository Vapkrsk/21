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
exports.CodeValidator = void 0;
const fs = __importStar(require("node:fs/promises"));
const path = __importStar(require("node:path"));
class CodeValidator {
    output;
    rules = [];
    constructor(output) {
        this.output = output;
        this.initializeDefaultRules();
    }
    /**
     * Инициализация стандартных правил валидации
     */
    initializeDefaultRules() {
        this.rules = [
            {
                id: "no-console",
                name: "Запрет console.log в продакшн коде",
                description: "Обнаружены вызовы console.log, console.error и т.д.",
                severity: "warning",
                check: async (filePath, content) => {
                    const lines = content.split('\n');
                    const issues = [];
                    lines.forEach((line, index) => {
                        if (line.includes('console.log(') ||
                            line.includes('console.error(') ||
                            line.includes('console.warn(') ||
                            line.includes('console.info(')) {
                            // Проверяем, не является ли это комментарием
                            const trimmedLine = line.trim();
                            if (!trimmedLine.startsWith('//') && !trimmedLine.startsWith('*')) {
                                issues.push({
                                    ruleId: "no-console",
                                    message: `Обнаружен вызов console в строке ${index + 1}`,
                                    line: index + 1,
                                    severity: "warning",
                                    suggestion: "Используйте логгер или удалите отладочный вывод"
                                });
                            }
                        }
                    });
                    return {
                        passed: issues.length === 0,
                        issues,
                        suggestions: issues.length > 0 ? [
                            "Замените console.log на системный логгер или удалите отладочный код"
                        ] : []
                    };
                },
                autoFix: async (filePath, content) => {
                    // Просто удаляем console.log вызовы (упрощённая реализация)
                    return content.replace(/console\.(log|error|warn|info)\([^)]*\);?\s*/g, '');
                }
            },
            {
                id: "typescript-strict",
                name: "Проверка TypeScript strict режима",
                description: "Проверка на явные any типы и нестрогие проверки",
                severity: "error",
                check: async (filePath, content) => {
                    if (!filePath.endsWith('.ts') && !filePath.endsWith('.tsx')) {
                        return { passed: true, issues: [], suggestions: [] };
                    }
                    const lines = content.split('\n');
                    const issues = [];
                    lines.forEach((line, index) => {
                        // Проверка на any тип
                        if (line.includes(': any') && !line.trim().startsWith('//')) {
                            issues.push({
                                ruleId: "typescript-strict",
                                message: `Использование типа 'any' в строке ${index + 1}`,
                                line: index + 1,
                                severity: "error",
                                suggestion: "Замените 'any' на конкретный тип или используйте unknown"
                            });
                        }
                        // Проверка на неявные any
                        if (line.includes('function(') || line.includes('=>')) {
                            const hasTypeAnnotation = line.includes(':') || line.includes('=>');
                            if (!hasTypeAnnotation && line.includes(')') && !line.trim().startsWith('//')) {
                                // Упрощённая проверка - в реальности нужен парсер
                            }
                        }
                    });
                    return {
                        passed: issues.length === 0,
                        issues,
                        suggestions: issues.length > 0 ? [
                            "Избегайте использования типа 'any' в TypeScript коде",
                            "Включите strict режим в tsconfig.json"
                        ] : []
                    };
                }
            },
            {
                id: "async-handling",
                name: "Правильная обработка асинхронных операций",
                description: "Проверка на неправильную обработку промисов",
                severity: "error",
                check: async (filePath, content) => {
                    const lines = content.split('\n');
                    const issues = [];
                    lines.forEach((line, index) => {
                        // Проверка на необработанные промисы
                        if ((line.includes('.then(') || line.includes('.catch(')) &&
                            !line.includes('await') &&
                            !line.includes('return') &&
                            !line.trim().startsWith('//')) {
                            issues.push({
                                ruleId: "async-handling",
                                message: `Необработанный промис в строке ${index + 1}`,
                                line: index + 1,
                                severity: "error",
                                suggestion: "Добавьте обработку ошибок или используйте async/await"
                            });
                        }
                        // Проверка на пустые catch блоки
                        if (line.includes('catch') && line.includes('{}')) {
                            issues.push({
                                ruleId: "async-handling",
                                message: `Пустой catch блок в строке ${index + 1}`,
                                line: index + 1,
                                severity: "warning",
                                suggestion: "Добавьте обработку ошибок в catch блок"
                            });
                        }
                    });
                    return {
                        passed: issues.length === 0,
                        issues,
                        suggestions: issues.length > 0 ? [
                            "Всегда обрабатывайте ошибки асинхронных операций",
                            "Используйте try/catch с async/await для лучшей читаемости"
                        ] : []
                    };
                }
            },
            {
                id: "security-basics",
                name: "Базовые проверки безопасности",
                description: "Проверка на потенциальные уязвимости",
                severity: "error",
                check: async (filePath, content) => {
                    const lines = content.split('\n');
                    const issues = [];
                    lines.forEach((line, index) => {
                        const lowerLine = line.toLowerCase();
                        // Проверка на eval
                        if (lowerLine.includes('eval(') && !line.trim().startsWith('//')) {
                            issues.push({
                                ruleId: "security-basics",
                                message: `Использование eval() в строке ${index + 1}`,
                                line: index + 1,
                                severity: "error",
                                suggestion: "Никогда не используйте eval() - это критическая уязвимость"
                            });
                        }
                        // Проверка на innerHTML без санитизации
                        if ((lowerLine.includes('.innerhtml') || lowerLine.includes('.outerhtml')) &&
                            !line.includes('sanitize') &&
                            !line.trim().startsWith('//')) {
                            issues.push({
                                ruleId: "security-basics",
                                message: `Прямое присвоение innerHTML в строке ${index + 1}`,
                                line: index + 1,
                                severity: "error",
                                suggestion: "Используйте textContent или санитизацию ввода"
                            });
                        }
                    });
                    return {
                        passed: issues.length === 0,
                        issues,
                        suggestions: issues.length > 0 ? [
                            "Избегайте eval() и прямого присвоения innerHTML",
                            "Используйте библиотеки санитизации для пользовательского ввода"
                        ] : []
                    };
                }
            },
            {
                id: "import-order",
                name: "Порядок импортов",
                description: "Проверка правильного порядка импортов",
                severity: "warning",
                check: async (filePath, content) => {
                    if (!filePath.endsWith('.ts') && !filePath.endsWith('.tsx') &&
                        !filePath.endsWith('.js') && !filePath.endsWith('.jsx')) {
                        return { passed: true, issues: [], suggestions: [] };
                    }
                    const lines = content.split('\n');
                    let foundImport = false;
                    let foundNonImportAfterImport = false;
                    let lastImportLine = 0;
                    const issues = [];
                    for (let i = 0; i < lines.length; i++) {
                        const line = lines[i].trim();
                        if (line.startsWith('import ') || line.startsWith('import{') || line.startsWith('import *')) {
                            foundImport = true;
                            lastImportLine = i + 1;
                            if (foundNonImportAfterImport) {
                                issues.push({
                                    ruleId: "import-order",
                                    message: `Импорт после другого кода в строке ${i + 1}`,
                                    line: i + 1,
                                    severity: "warning",
                                    suggestion: "Все импорты должны быть в начале файла"
                                });
                            }
                        }
                        else if (line && !line.startsWith('//') && !line.startsWith('/*')) {
                            if (foundImport) {
                                foundNonImportAfterImport = true;
                            }
                        }
                    }
                    return {
                        passed: issues.length === 0,
                        issues,
                        suggestions: issues.length > 0 ? [
                            "Группируйте импорты: сначала сторонние библиотеки, затем внутренние модули",
                            "Добавляйте пустую строку между группами импортов"
                        ] : []
                    };
                }
            }
        ];
    }
    /**
     * Добавление пользовательского правила
     */
    addRule(rule) {
        this.rules.push(rule);
    }
    /**
     * Валидация файла
     */
    async validateFile(filePath, settings) {
        this.output.appendLine(`[validator] Валидация файла: ${filePath}`);
        try {
            const content = await fs.readFile(filePath, 'utf-8');
            const results = [];
            const allIssues = [];
            let canAutoFix = true;
            for (const rule of this.rules) {
                if (!this.shouldRunRule(rule, settings)) {
                    this.output.appendLine(`[validator] Правило пропущено: ${rule.id}`);
                    continue;
                }
                const result = await rule.check(filePath, content);
                results.push({ rule, result });
                allIssues.push(...result.issues);
                // Если у правила нет автофикса, то полный автофикс невозможен
                if (result.issues.length > 0 && !rule.autoFix) {
                    canAutoFix = false;
                }
            }
            const overallPassed = allIssues.filter(issue => issue.severity === "error").length === 0;
            return {
                overallPassed,
                results,
                allIssues,
                canAutoFix
            };
        }
        catch (error) {
            this.output.appendLine(`[validator] Ошибка при валидации файла ${filePath}: ${error}`);
            return {
                overallPassed: false,
                results: [],
                allIssues: [{
                        ruleId: "file-error",
                        message: `Не удалось прочитать файл: ${error}`,
                        severity: "error"
                    }],
                canAutoFix: false
            };
        }
    }
    shouldRunRule(rule, settings) {
        if (rule.severity === "info" && !settings.autoApplyChanges) {
            return false;
        }
        return true;
    }
    /**
     * Валидация нескольких файлов
     */
    async validateFiles(filePaths, settings) {
        const files = new Map();
        let totalIssues = 0;
        let errorIssues = 0;
        let warningIssues = 0;
        let canAutoFixAll = true;
        for (const filePath of filePaths) {
            const result = await this.validateFile(filePath, settings);
            files.set(filePath, result);
            totalIssues += result.allIssues.length;
            errorIssues += result.allIssues.filter(issue => issue.severity === "error").length;
            warningIssues += result.allIssues.filter(issue => issue.severity === "warning").length;
            if (!result.canAutoFix) {
                canAutoFixAll = false;
            }
        }
        const passedFiles = Array.from(files.values()).filter(r => r.overallPassed).length;
        return {
            files,
            summary: {
                totalFiles: filePaths.length,
                passedFiles,
                totalIssues,
                errorIssues,
                warningIssues,
                canAutoFixAll
            }
        };
    }
    /**
     * Автоматическое исправление проблем в файле
     */
    async autoFixFile(filePath, settings) {
        try {
            const content = await fs.readFile(filePath, 'utf-8');
            let newContent = content;
            const fixedIssues = [];
            const remainingIssues = [];
            for (const rule of this.rules) {
                if (!rule.autoFix)
                    continue;
                const result = await rule.check(filePath, newContent);
                if (result.issues.length > 0) {
                    const fixedContent = await rule.autoFix(filePath, newContent);
                    if (fixedContent !== null) {
                        newContent = fixedContent;
                        fixedIssues.push(...result.issues);
                    }
                    else {
                        remainingIssues.push(...result.issues);
                    }
                }
            }
            if (fixedIssues.length > 0) {
                await fs.writeFile(filePath, newContent, 'utf-8');
                return {
                    fixed: true,
                    fixedIssues,
                    remainingIssues,
                    newContent
                };
            }
            return {
                fixed: false,
                fixedIssues: [],
                remainingIssues
            };
        }
        catch (error) {
            this.output.appendLine(`[validator] Ошибка при автофиксе файла ${filePath}: ${error}`);
            return {
                fixed: false,
                fixedIssues: [],
                remainingIssues: [{
                        ruleId: "auto-fix-error",
                        message: `Ошибка автофикса: ${error}`,
                        severity: "error"
                    }]
            };
        }
    }
    /**
     * Создание отчёта о валидации
     */
    generateReport(validationResults) {
        const { summary } = validationResults;
        let report = `# Отчёт валидации кода\n\n`;
        report += `## Статистика\n`;
        report += `- Файлов проверено: ${summary.totalFiles}\n`;
        report += `- Файлов без ошибок: ${summary.passedFiles}\n`;
        report += `- Всего проблем: ${summary.totalIssues}\n`;
        report += `  - Ошибки: ${summary.errorIssues}\n`;
        report += `  - Предупреждения: ${summary.warningIssues}\n`;
        report += `- Автофикс возможен: ${summary.canAutoFixAll ? 'да' : 'нет'}\n\n`;
        report += `## Детали по файлам\n`;
        for (const [filePath, result] of validationResults.files) {
            const fileName = path.basename(filePath);
            const errorCount = result.allIssues.filter((i) => i.severity === "error").length;
            const warningCount = result.allIssues.filter((i) => i.severity === "warning").length;
            report += `### ${fileName}\n`;
            report += `- Статус: ${result.overallPassed ? '✅ Пройдено' : '❌ Есть ошибки'}\n`;
            report += `- Ошибки: ${errorCount}, Предупреждения: ${warningCount}\n`;
            if (result.allIssues.length > 0) {
                report += `- Проблемы:\n`;
                for (const issue of result.allIssues) {
                    const lineInfo = issue.line ? ` строка ${issue.line}` : '';
                    report += `  - [${issue.severity.toUpperCase()}] ${issue.message}${lineInfo}\n`;
                    if (issue.suggestion) {
                        report += `    → ${issue.suggestion}\n`;
                    }
                }
            }
            report += `\n`;
        }
        return report;
    }
}
exports.CodeValidator = CodeValidator;
//# sourceMappingURL=codeValidator.js.map