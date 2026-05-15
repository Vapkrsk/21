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
exports.FilesystemTools = void 0;
const fs = __importStar(require("node:fs/promises"));
const path = __importStar(require("node:path"));
const vscode = __importStar(require("vscode"));
const MAX_FILE_CHARS = 60_000;
const MAX_SEARCH_FILE_SIZE = 2 * 1024 * 1024;
const MAX_LIST_ENTRIES = 200;
function clampInteger(value, min, max, fallback) {
    if (!Number.isFinite(value)) {
        return fallback;
    }
    return Math.min(max, Math.max(min, Math.round(value)));
}
function clampNumber(value, min, max, fallback) {
    if (!Number.isFinite(value)) {
        return fallback;
    }
    return Math.min(max, Math.max(min, value));
}
function looksBinary(buffer) {
    const sample = buffer.subarray(0, 1024);
    for (const byte of sample) {
        if (byte === 0) {
            return true;
        }
    }
    return false;
}
function isInsideWorkspace(workspaceRoot, candidate) {
    const relative = path.relative(workspaceRoot, candidate);
    return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}
function shortenSummary(text) {
    const trimmed = text.trim();
    return trimmed.length > 120 ? trimmed.slice(0, 117) + "..." : trimmed;
}
function renderTerminalOutput(output) {
    const trimmed = output.trimEnd();
    return trimmed.length > 12_000 ? trimmed.slice(0, 11_997) + "..." : trimmed;
}
function asRequiredString(value, name) {
    if (typeof value !== "string" || !value.trim()) {
        throw new Error(`Поле ${name} должно быть непустой строкой.`);
    }
    return value.trim();
}
function asString(value, name) {
    if (typeof value !== "string") {
        throw new Error(`Поле ${name} должно быть строкой.`);
    }
    return value;
}
function asOptionalString(value) {
    if (typeof value !== "string")
        return undefined;
    const trimmed = value.trim();
    return trimmed ? trimmed : undefined;
}
function asOptionalNumber(value) {
    return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}
function parseChoiceOptions(value) {
    if (!Array.isArray(value)) {
        throw new Error("Поле options должно быть массивом вариантов.");
    }
    const options = value.map((entry, index) => {
        if (typeof entry === "string" && entry.trim()) {
            return {
                id: `option_${index + 1}`,
                label: entry.trim(),
                style: "secondary"
            };
        }
        if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
            throw new Error("Каждый вариант ответа должен быть строкой или объектом.");
        }
        const candidate = entry;
        if (typeof candidate.id !== "string" || !candidate.id.trim()) {
            throw new Error("У варианта ответа должен быть непустой id.");
        }
        if (typeof candidate.label !== "string" || !candidate.label.trim()) {
            throw new Error("У варианта ответа должен быть непустой label.");
        }
        const style = candidate.style === "primary" || candidate.style === "danger" || candidate.style === "secondary"
            ? candidate.style
            : "secondary";
        return {
            id: candidate.id.trim(),
            label: candidate.label.trim(),
            style
        };
    });
    if (options.length < 2 || options.length > 5) {
        throw new Error("Нужно передать от 2 до 5 вариантов ответа.");
    }
    return options;
}
function findRiskyCommandReason(command) {
    const normalized = command.toLowerCase();
    if (/\bgit\s+reset\s+--hard\b/.test(normalized) || /\bgit\s+clean\b/.test(normalized)) {
        return "команда может необратимо удалить локальные git-изменения";
    }
    if (/\brm\b/.test(normalized) || /\bdel\b/.test(normalized)) {
        return "команда похожа на удаление файлов или папок";
    }
    if (/\bshutdown\b/.test(normalized) || /\breboot\b/.test(normalized) || /\bmkfs\b/.test(normalized)) {
        return "команда затрагивает системное состояние машины";
    }
    return undefined;
}
function planTextReplacement(original, search, replace, replaceAll) {
    if (!replaceAll) {
        const idx = original.indexOf(search);
        if (idx === -1)
            return null;
        const updated = original.slice(0, idx) + replace + original.slice(idx + search.length);
        return { updated, replacements: 1 };
    }
    const parts = original.split(search);
    if (parts.length <= 1)
        return null;
    const updated = parts.join(replace);
    return { updated, replacements: parts.length - 1 };
}
class FilesystemTools {
    settings;
    hooks;
    constructor(settings, hooks = {}) {
        this.settings = settings;
        this.hooks = hooks;
    }
    hasTool(name) {
        if (name === "run_terminal_command") {
            return this.settings.allowTerminalCommands;
        }
        return [
            "list_files",
            "read_file",
            "write_file",
            "replace_in_file",
            "search_in_files",
            "create_directory",
            "move_path",
            "delete_path",
            "ask_user_choice",
            "run_terminal_command"
        ].includes(name);
    }
    getDefinitions() {
        const definitions = [
            {
                type: "function",
                function: {
                    name: "list_files",
                    description: "Показывает файлы и папки.",
                    parameters: {
                        type: "object",
                        properties: {
                            path: { type: "string", description: "Путь к папке" },
                            recursive: { type: "boolean", description: "Рекурсивно" },
                            maxEntries: { type: "number", description: "Максимум элементов" }
                        }
                    }
                }
            },
            {
                type: "function",
                function: {
                    name: "read_file",
                    description: "Читает текстовый файл.",
                    parameters: {
                        type: "object",
                        properties: {
                            path: { type: "string" },
                            startLine: { type: "number" },
                            endLine: { type: "number" }
                        },
                        required: ["path"]
                    }
                }
            },
            {
                type: "function",
                function: {
                    name: "write_file",
                    description: "Записывает файл.",
                    parameters: {
                        type: "object",
                        properties: {
                            path: { type: "string" },
                            content: { type: "string" },
                            createDirectories: { type: "boolean" }
                        },
                        required: ["path", "content"]
                    }
                }
            },
            {
                type: "function",
                function: {
                    name: "replace_in_file",
                    description: "Меняет фрагмент в файле.",
                    parameters: {
                        type: "object",
                        properties: {
                            path: { type: "string" },
                            search: { type: "string" },
                            replace: { type: "string" },
                            replaceAll: { type: "boolean" }
                        },
                        required: ["path", "search", "replace"]
                    }
                }
            },
            {
                type: "function",
                function: {
                    name: "search_in_files",
                    description: "Поиск текста по файлам.",
                    parameters: {
                        type: "object",
                        properties: {
                            query: { type: "string" },
                            path: { type: "string" },
                            maxResults: { type: "number" }
                        },
                        required: ["query"]
                    }
                }
            },
            {
                type: "function",
                function: {
                    name: "create_directory",
                    description: "Создаёт директорию.",
                    parameters: { type: "object", properties: { path: { type: "string" } }, required: ["path"] }
                }
            },
            {
                type: "function",
                function: {
                    name: "move_path",
                    description: "Перемещает файл/папку.",
                    parameters: {
                        type: "object",
                        properties: {
                            sourcePath: { type: "string" },
                            destinationPath: { type: "string" },
                            overwrite: { type: "boolean" }
                        },
                        required: ["sourcePath", "destinationPath"]
                    }
                }
            },
            {
                type: "function",
                function: {
                    name: "delete_path",
                    description: "Удаляет файл/папку.",
                    parameters: {
                        type: "object",
                        properties: {
                            path: { type: "string" },
                            recursive: { type: "boolean" }
                        },
                        required: ["path"]
                    }
                }
            },
            {
                type: "function",
                function: {
                    name: "ask_user_choice",
                    description: "Запрашивает выбор пользователя только для опасного, необратимого или реально блокирующего решения. Для обычных технических решений агент должен выбирать сам.",
                    parameters: {
                        type: "object",
                        properties: {
                            question: { type: "string" },
                            options: { type: "array", items: { type: "object" } }
                        },
                        required: ["question", "options"]
                    }
                }
            },
            {
                type: "function",
                function: {
                    name: "run_terminal_command",
                    description: "Запускает команду в терминале.",
                    parameters: {
                        type: "object",
                        properties: {
                            command: { type: "string" },
                            cwd: { type: "string" },
                            timeoutMs: { type: "number" }
                        },
                        required: ["command"]
                    }
                }
            }
        ];
        return definitions;
    }
    resolvePath(requestedPath) {
        const workspaceRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
        if (!requestedPath || !requestedPath.trim()) {
            if (workspaceRoot) {
                return workspaceRoot;
            }
            throw new Error("Нет открытого workspace. Укажи абсолютный путь.");
        }
        const normalizedInput = requestedPath.trim();
        const resolved = path.isAbsolute(normalizedInput)
            ? path.normalize(normalizedInput)
            : workspaceRoot
                ? path.resolve(workspaceRoot, normalizedInput)
                : path.resolve(normalizedInput);
        if (!this.settings.allowFullFilesystemAccess && workspaceRoot && !isInsideWorkspace(workspaceRoot, resolved)) {
            throw new Error(`Доступ вне workspace отключён: ${resolved}`);
        }
        return resolved;
    }
    displayPath(fsPath) {
        return vscode.workspace.asRelativePath(fsPath) ?? fsPath;
    }
    async readTextIfExists(fullPath) {
        try {
            const buf = await fs.readFile(fullPath);
            if (looksBinary(buf))
                return undefined;
            return buf.toString("utf8");
        }
        catch {
            return undefined;
        }
    }
    async listDirEntries(resolvedPath, recursive, maxEntries) {
        const results = [];
        async function walk(current) {
            if (results.length >= maxEntries)
                return;
            const entries = await fs.readdir(current, { withFileTypes: true });
            for (const entry of entries) {
                if (results.length >= maxEntries)
                    break;
                const full = path.join(current, entry.name);
                results.push({ kind: entry.isDirectory() ? "dir" : "file", path: full });
                if (recursive && entry.isDirectory()) {
                    await walk(full);
                }
            }
        }
        await walk(resolvedPath);
        return results.map((r) => ({ ...r, path: this.displayPath(r.path) }));
    }
    async execute(name, rawArguments) {
        if (this.hooks.signal?.aborted) {
            throw new Error("Операция остановлена пользователем.");
        }
        const args = parseToolArguments(rawArguments);
        switch (name) {
            case "list_files":
                return this.listFiles(args);
            case "read_file":
                return this.readFile(args);
            case "write_file":
                return this.writeFile(args);
            case "replace_in_file":
                return this.replaceInFile(args);
            case "search_in_files":
                return this.searchInFiles(args);
            case "create_directory":
                return this.createDirectory(args);
            case "move_path":
                return this.movePath(args);
            case "delete_path":
                return this.deletePath(args);
            case "ask_user_choice":
                return this.askUserChoice(args);
            case "run_terminal_command":
                return this.runTerminalCommand(args);
            default:
                throw new Error(`Неизвестный инструмент: ${name}`);
        }
    }
    async listFiles(args) {
        const requestedPath = asOptionalString(args.path);
        const recursive = Boolean(args.recursive);
        const maxEntries = clampInteger(Number(args.maxEntries ?? MAX_LIST_ENTRIES), 1, 1_000, MAX_LIST_ENTRIES);
        const resolvedPath = this.resolvePath(requestedPath);
        const stats = await fs.stat(resolvedPath);
        if (!stats.isDirectory()) {
            throw new Error(`Путь не является папкой: ${this.displayPath(resolvedPath)}`);
        }
        const entries = await this.listDirEntries(resolvedPath, recursive, maxEntries);
        const rendered = entries.length
            ? entries.map((entry) => `${entry.kind} ${entry.path}`).join("\n")
            : "(папка пуста)";
        return {
            summary: `list_files ${this.displayPath(resolvedPath)}`,
            content: `Содержимое ${this.displayPath(resolvedPath)}:\n${rendered}`
        };
    }
    async readFile(args) {
        const requestedPath = asRequiredString(args.path, "path");
        const startLine = clampInteger(Number(args.startLine ?? 1), 1, Number.MAX_SAFE_INTEGER, 1);
        const endLine = clampInteger(Number(args.endLine ?? Number.MAX_SAFE_INTEGER), startLine, Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER);
        const resolvedPath = this.resolvePath(requestedPath);
        const buffer = await fs.readFile(resolvedPath);
        if (looksBinary(buffer)) {
            throw new Error(`Файл выглядит бинарным: ${this.displayPath(resolvedPath)}`);
        }
        const text = buffer.toString("utf8");
        const lines = text.split(/\r?\n/);
        const selectedLines = lines.slice(startLine - 1, Math.min(endLine, lines.length));
        let content = selectedLines.join("\n");
        const note = `Строки ${startLine}-${Math.min(endLine, lines.length)} из ${lines.length}`;
        if (!asOptionalNumber(args.startLine) && !asOptionalNumber(args.endLine) && content.length > MAX_FILE_CHARS) {
            content = content.slice(0, MAX_FILE_CHARS);
        }
        return {
            summary: `read_file ${this.displayPath(resolvedPath)}`,
            content: `${this.displayPath(resolvedPath)}\n${note}\n---\n${content}`
        };
    }
    async writeFile(args) {
        const requestedPath = asRequiredString(args.path, "path");
        const content = asString(args.content, "content");
        const resolvedPath = this.resolvePath(requestedPath);
        const previousContent = await this.readTextIfExists(resolvedPath);
        if (Boolean(args.createDirectories)) {
            await fs.mkdir(path.dirname(resolvedPath), { recursive: true });
        }
        await fs.writeFile(resolvedPath, content, "utf8");
        return {
            summary: `write_file ${this.displayPath(resolvedPath)}`,
            content: `Файл записан: ${this.displayPath(resolvedPath)} (${content.length} символов).`,
            fileChange: {
                kind: previousContent === undefined ? "create" : "update",
                beforePath: resolvedPath,
                afterPath: resolvedPath,
                beforeContent: previousContent ?? "",
                afterContent: content
            }
        };
    }
    async replaceInFile(args) {
        const requestedPath = asRequiredString(args.path, "path");
        const search = asRequiredString(args.search, "search");
        const replace = asRequiredString(args.replace, "replace");
        const replaceAll = Boolean(args.replaceAll);
        const resolvedPath = this.resolvePath(requestedPath);
        const original = await fs.readFile(resolvedPath, "utf8");
        const planned = planTextReplacement(original, search, replace, replaceAll);
        if (!planned) {
            throw new Error(`Текст для замены не найден в ${this.displayPath(resolvedPath)}.`);
        }
        await fs.writeFile(resolvedPath, planned.updated, "utf8");
        return {
            summary: `replace_in_file ${this.displayPath(resolvedPath)}`,
            content: `Замена выполнена в ${this.displayPath(resolvedPath)}. Совпадений: ${planned.replacements}.`,
            fileChange: {
                kind: "update",
                beforePath: resolvedPath,
                afterPath: resolvedPath,
                beforeContent: original,
                afterContent: planned.updated
            }
        };
    }
    async searchInFiles(args) {
        const query = asRequiredString(args.query, "query");
        const requestedPath = asOptionalString(args.path);
        const maxResults = clampInteger(Number(args.maxResults ?? 50), 1, 200, 50);
        const rootPath = this.resolvePath(requestedPath);
        const stat = await fs.stat(rootPath);
        const matches = [];
        async function collectFiles(dirOrFile) {
            const st = await fs.stat(dirOrFile);
            if (st.isFile())
                return [dirOrFile];
            const res = [];
            const items = await fs.readdir(dirOrFile, { withFileTypes: true });
            for (const it of items) {
                if (matches.length >= maxResults)
                    break;
                if (it.isDirectory()) {
                    res.push(...await collectFiles(path.join(dirOrFile, it.name)));
                }
                else {
                    res.push(path.join(dirOrFile, it.name));
                }
            }
            return res;
        }
        const files = await collectFiles(rootPath);
        for (const file of files) {
            if (matches.length >= maxResults)
                break;
            const st = await fs.stat(file);
            if (st.size > MAX_SEARCH_FILE_SIZE)
                continue;
            const buf = await fs.readFile(file);
            if (looksBinary(buf))
                continue;
            const text = buf.toString("utf8");
            const lines = text.split(/\r?\n/);
            linesLoop: for (let i = 0; i < lines.length; i++) {
                if (matches.length >= maxResults)
                    break;
                const lineText = lines[i];
                if (lineText.includes(query)) {
                    matches.push({
                        path: this.displayPath(file),
                        line: i + 1,
                        preview: lineText.length > 300 ? lineText.slice(0, 297) + "..." : lineText
                    });
                    if (query.length > 0)
                        continue linesLoop;
                }
            }
        }
        const content = matches.length
            ? matches.map((match) => `${match.path}:${match.line}\n${match.preview}`).join("\n\n")
            : "Совпадения не найдены.";
        return {
            summary: `search_in_files ${query} in ${this.displayPath(rootPath)}`,
            content
        };
    }
    async createDirectory(args) {
        const requestedPath = asRequiredString(args.path, "path");
        const resolvedPath = this.resolvePath(requestedPath);
        await fs.mkdir(resolvedPath, { recursive: true });
        return {
            summary: `create_directory ${this.displayPath(resolvedPath)}`,
            content: `Папка создана: ${this.displayPath(resolvedPath)}`
        };
    }
    async movePath(args) {
        const sourcePath = this.resolvePath(asRequiredString(args.sourcePath, "sourcePath"));
        const destinationPath = this.resolvePath(asRequiredString(args.destinationPath, "destinationPath"));
        const overwrite = Boolean(args.overwrite);
        const sourceStat = await fs.stat(sourcePath);
        const sourceContent = sourceStat.isFile() ? await this.readTextIfExists(sourcePath) : undefined;
        await fs.mkdir(path.dirname(destinationPath), { recursive: true });
        if (overwrite) {
            await fs.rm(destinationPath, { recursive: true, force: true });
        }
        await fs.rename(sourcePath, destinationPath);
        return {
            summary: `move_path ${this.displayPath(sourcePath)} -> ${this.displayPath(destinationPath)}`,
            content: `Путь перемещён: ${this.displayPath(sourcePath)} -> ${this.displayPath(destinationPath)}`,
            fileChange: sourceContent === undefined
                ? undefined
                : {
                    kind: "move",
                    beforePath: sourcePath,
                    afterPath: destinationPath,
                    beforeContent: sourceContent,
                    afterContent: sourceContent
                }
        };
    }
    async deletePath(args) {
        const requestedPath = asRequiredString(args.path, "path");
        const recursive = Boolean(args.recursive);
        const resolvedPath = this.resolvePath(requestedPath);
        const stats = await fs.stat(resolvedPath);
        const previousContent = stats.isFile() ? await this.readTextIfExists(resolvedPath) : undefined;
        if (stats.isDirectory()) {
            if (!recursive) {
                const children = await fs.readdir(resolvedPath);
                if (children.length > 0) {
                    throw new Error("Папка не пуста. Для удаления укажи recursive=true.");
                }
            }
            await fs.rm(resolvedPath, { recursive: true, force: false });
        }
        else {
            await fs.rm(resolvedPath, { force: false });
        }
        return {
            summary: `delete_path ${this.displayPath(resolvedPath)}`,
            content: `Удалено: ${this.displayPath(resolvedPath)}`,
            fileChange: previousContent === undefined
                ? undefined
                : {
                    kind: "delete",
                    beforePath: resolvedPath,
                    afterPath: resolvedPath,
                    beforeContent: previousContent,
                    afterContent: ""
                }
        };
    }
    async askUserChoice(args) {
        if (!this.hooks.requestUserChoice) {
            throw new Error("Инструмент ask_user_choice недоступен в текущем окружении.");
        }
        const question = asRequiredString(args.question, "question");
        const options = parseChoiceOptions(args.options);
        const selected = await this.hooks.requestUserChoice({
            question,
            options
        });
        return {
            summary: `ask_user_choice ${selected.id}`,
            content: `Пользователь выбрал: ${selected.label} (id=${selected.id})`
        };
    }
    async runTerminalCommand(args) {
        if (!this.settings.allowTerminalCommands) {
            throw new Error("Терминальные команды отключены в настройках VibeCoder.");
        }
        if (!this.hooks.terminalRunner) {
            throw new Error("Терминал VibeCoder недоступен в текущем окружении.");
        }
        const command = asRequiredString(args.command, "command");
        const timeoutMs = clampInteger(Number(args.timeoutMs ?? this.settings.terminalTimeoutMs), 1_000, 600_000, this.settings.terminalTimeoutMs);
        const resolvedCwd = this.resolvePath(asOptionalString(args.cwd));
        const riskyReason = findRiskyCommandReason(command);
        if (riskyReason && !this.hooks.requestUserChoice) {
            throw new Error(`Рискованная терминальная команда заблокирована: ${riskyReason}.`);
        }
        if (riskyReason && this.hooks.requestUserChoice) {
            const selected = await this.hooks.requestUserChoice({
                question: `Команда выглядит рискованной: ${riskyReason}\n${command}\nВыполнить её?`,
                options: [
                    { id: "run", label: "Выполнить", style: "danger" },
                    { id: "cancel", label: "Отмена", style: "secondary" }
                ]
            });
            if (selected.id !== "run") {
                throw new Error("Пользователь отклонил выполнение терминальной команды.");
            }
        }
        const result = await this.hooks.terminalRunner.run({
            command,
            cwd: resolvedCwd,
            timeoutMs,
            signal: this.hooks.signal
        });
        const status = result.timedOut
            ? `таймаут после ${timeoutMs} мс`
            : result.exitCode === undefined
                ? "код выхода неизвестен"
                : `код выхода ${result.exitCode}`;
        const renderedOutput = renderTerminalOutput(result.output);
        return {
            summary: `terminal ${shortenSummary(command)} (${status})`,
            content: [
                `Команда: ${command}`,
                `Каталог: ${this.displayPath(resolvedCwd)}`,
                `Статус: ${status}`,
                result.truncated ? "Вывод был обрезан для передачи модели." : undefined,
                "---",
                renderedOutput
            ].filter(Boolean).join("\n")
        };
    }
}
exports.FilesystemTools = FilesystemTools;
function parseToolArguments(rawArguments) {
    try {
        const trimmed = rawArguments.trim();
        if (!trimmed) {
            return {};
        }
        return JSON.parse(trimmed);
    }
    catch (error) {
        throw new Error(`Не удалось разобрать arguments JSON: ${error instanceof Error ? error.message : String(error)}`);
    }
}
//# sourceMappingURL=filesystemTools.js.map