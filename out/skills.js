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
exports.SkillManager = void 0;
const fs = __importStar(require("node:fs/promises"));
const path = __importStar(require("node:path"));
const vscode = __importStar(require("vscode"));
class SkillManager {
    extensionUri;
    settings;
    output;
    catalogPromise;
    constructor(extensionUri, settings, output) {
        this.extensionUri = extensionUri;
        this.settings = settings;
        this.output = output;
    }
    hasTool(name) {
        return this.settings.enableSkills && (name === "list_skills" || name === "read_skill");
    }
    getDefinitions() {
        if (!this.settings.enableSkills) {
            return [];
        }
        return [
            {
                type: "function",
                function: {
                    name: "list_skills",
                    description: "Показывает доступные skills и кратко описывает, для чего они нужны.",
                    parameters: {
                        type: "object",
                        properties: {}
                    }
                }
            },
            {
                type: "function",
                function: {
                    name: "read_skill",
                    description: "Читает инструкцию конкретного skill из SKILL.md. Используй, когда пользователь ссылается на skill или он нужен для выбранного режима работы.",
                    parameters: {
                        type: "object",
                        properties: {
                            skill: {
                                type: "string",
                                description: "Id, имя или alias skill."
                            }
                        },
                        required: [
                            "skill"
                        ]
                    }
                }
            }
        ];
    }
    async execute(name, rawArguments) {
        const args = parseToolArguments(rawArguments);
        switch (name) {
            case "list_skills":
                return this.listSkills();
            case "read_skill":
                return this.readSkill(args);
            default:
                throw new Error(`Неизвестный skill-инструмент: ${name}`);
        }
    }
    async getAutomaticSkillMessages(prompt, mode) {
        if (!this.settings.enableSkills) {
            return [];
        }
        const catalog = await this.getCatalog();
        const selected = this.selectAutomaticSkills(catalog, prompt, mode);
        return selected.map((skill) => {
            const content = skill.content.trim().slice(0, 24_000);
            return [
                `Активирован skill "${skill.name}" (${skill.id}).`,
                `Источник: ${skill.source}.`,
                "Следуй этим инструкциям при обработке текущего запроса.",
                "---",
                content
            ].join("\n");
        });
    }
    async getAvailabilitySummary() {
        if (!this.settings.enableSkills) {
            return undefined;
        }
        const catalog = await this.getCatalog();
        if (!catalog.length) {
            return "Skills включены, но ни один SKILL.md не найден.";
        }
        const preview = catalog
            .slice(0, 10)
            .map((skill) => `${skill.id}: ${skill.description}`)
            .join(" | ");
        return `Доступно skills: ${catalog.length}. ${preview}`;
    }
    async listSkills() {
        const catalog = await this.getCatalog();
        const content = catalog.length
            ? catalog
                .map((skill) => `- ${skill.id} | ${skill.name} | ${skill.source} | ${skill.description}`)
                .join("\n")
            : "Skills не найдены.";
        return {
            summary: `list_skills ${catalog.length}`,
            content
        };
    }
    async readSkill(args) {
        const query = asRequiredString(args.skill, "skill");
        const catalog = await this.getCatalog();
        const skill = findSkill(catalog, query);
        if (!skill) {
            throw new Error(`Skill не найден: ${query}`);
        }
        return {
            summary: `read_skill ${skill.id}`,
            content: [
                `Skill: ${skill.name}`,
                `Id: ${skill.id}`,
                `Источник: ${skill.source}`,
                `Путь: ${skill.filePath}`,
                "---",
                skill.content.trim()
            ].join("\n")
        };
    }
    async getCatalog() {
        if (!this.catalogPromise) {
            this.catalogPromise = this.loadCatalog();
        }
        return this.catalogPromise;
    }
    async loadCatalog() {
        const roots = this.getSkillRoots();
        const records = [];
        const seenPaths = new Set();
        for (const entry of roots) {
            try {
                const skillFiles = await collectSkillFiles(entry.rootPath);
                for (const filePath of skillFiles) {
                    const normalized = path.normalize(filePath);
                    if (seenPaths.has(normalized)) {
                        continue;
                    }
                    seenPaths.add(normalized);
                    const raw = await fs.readFile(filePath, "utf8");
                    const parsed = parseSkillFile(entry.rootPath, filePath, raw, entry.source);
                    records.push(parsed);
                }
            }
            catch (error) {
                this.output.appendLine(`[skills] skip root ${entry.rootPath}: ${formatError(error)}`);
            }
        }
        records.sort((left, right) => left.id.localeCompare(right.id));
        return records;
    }
    getSkillRoots() {
        const roots = [];
        const seen = new Set();
        const workspaceRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
        const builtInRoot = path.join(this.extensionUri.fsPath, "skills");
        for (const candidate of [
            { rootPath: builtInRoot, source: "builtin" },
            workspaceRoot ? { rootPath: path.join(workspaceRoot, "skills"), source: "workspace" } : undefined,
            workspaceRoot ? { rootPath: path.join(workspaceRoot, ".vibecoder", "skills"), source: "workspace" } : undefined,
            workspaceRoot ? { rootPath: path.join(workspaceRoot, ".codex", "skills"), source: "workspace" } : undefined
        ]) {
            if (!candidate) {
                continue;
            }
            const normalized = path.normalize(candidate.rootPath);
            if (seen.has(normalized)) {
                continue;
            }
            seen.add(normalized);
            roots.push(candidate);
        }
        for (const customPath of this.settings.skillsPaths) {
            const resolved = resolvePathFromWorkspace(customPath);
            const normalized = path.normalize(resolved);
            if (seen.has(normalized)) {
                continue;
            }
            seen.add(normalized);
            roots.push({
                rootPath: normalized,
                source: "custom"
            });
        }
        return roots;
    }
    selectAutomaticSkills(catalog, prompt, mode) {
        const selected = [];
        const seen = new Set();
        const normalizedPrompt = normalizeToken(prompt);
        const explicitMentions = new Set(extractSkillMentions(prompt));
        const addSkill = (query) => {
            if (!query) {
                return;
            }
            const skill = findSkill(catalog, query);
            if (!skill || seen.has(skill.id)) {
                return;
            }
            seen.add(skill.id);
            selected.push(skill);
        };
        addSkill(mapModeToBuiltInSkill(mode));
        if (mode === "implement" || mode === "refactor") {
            addSkill("programming");
        }
        for (const mention of explicitMentions) {
            addSkill(mention);
        }
        for (const skill of catalog) {
            if (selected.length >= 4 || seen.has(skill.id)) {
                continue;
            }
            if (skill.aliases.some((alias) => alias.length >= 4 && normalizedPrompt.includes(alias))) {
                seen.add(skill.id);
                selected.push(skill);
            }
        }
        return selected;
    }
}
exports.SkillManager = SkillManager;
async function collectSkillFiles(rootPath) {
    const results = [];
    const queue = [rootPath];
    const ignoredNames = new Set(["node_modules", ".git", "out", "dist"]);
    while (queue.length) {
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
                if (!ignoredNames.has(entry.name)) {
                    queue.push(nextPath);
                }
                continue;
            }
            if (entry.isFile() && entry.name.toUpperCase() === "SKILL.MD") {
                results.push(nextPath);
            }
        }
    }
    return results;
}
function parseSkillFile(rootPath, filePath, content, source) {
    const folderName = path.basename(path.dirname(filePath));
    const relative = path.relative(rootPath, path.dirname(filePath)).replace(/\\/g, "/");
    const id = normalizeSkillId(relative || folderName);
    const headingMatch = content.match(/^#\s+(.+)$/m);
    const name = headingMatch?.[1]?.trim() || folderName;
    const description = extractSkillDescription(content) || "Без описания.";
    const aliases = buildAliases(id, name, folderName, content);
    return {
        id,
        name,
        description,
        source,
        filePath,
        content,
        aliases
    };
}
function extractSkillDescription(content) {
    const lines = content.split(/\r?\n/);
    for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith("#") || /^aliases\s*:/i.test(trimmed)) {
            continue;
        }
        return trimmed.replace(/^[-*]\s*/, "").slice(0, 220);
    }
    return undefined;
}
function buildAliases(id, name, folderName, content) {
    const aliases = new Set();
    for (const value of [id, name, folderName, path.basename(id), ...extractDeclaredAliases(content)]) {
        const normalized = normalizeToken(value);
        if (normalized) {
            aliases.add(normalized);
        }
    }
    return [...aliases];
}
function extractDeclaredAliases(content) {
    const aliases = [];
    const lines = content.split(/\r?\n/);
    for (const line of lines) {
        const match = line.match(/^aliases\s*:\s*(.+)$/i);
        if (!match) {
            continue;
        }
        aliases.push(...match[1].split(",").map((entry) => entry.trim()).filter(Boolean));
    }
    return aliases;
}
function findSkill(catalog, query) {
    const normalized = normalizeToken(query);
    return catalog.find((skill) => normalizeToken(skill.id) === normalized)
        ?? catalog.find((skill) => normalizeToken(skill.name) === normalized)
        ?? catalog.find((skill) => skill.aliases.includes(normalized))
        ?? catalog.find((skill) => normalizeToken(skill.id).includes(normalized))
        ?? catalog.find((skill) => normalizeToken(skill.name).includes(normalized));
}
function mapModeToBuiltInSkill(mode) {
    switch (mode) {
        case "plan":
            return "planning";
        case "architecture":
            return "architecture";
        case "review":
            return "review";
        case "refactor":
            return "refactor";
        case "verify":
            return "verify";
        default:
            return undefined;
    }
}
function extractSkillMentions(prompt) {
    const mentions = [];
    const regex = /\$([a-zA-Z0-9_:/-]+)/g;
    let match;
    while ((match = regex.exec(prompt)) !== null) {
        mentions.push(normalizeToken(match[1]));
    }
    return mentions;
}
function normalizeSkillId(value) {
    return value
        .replace(/\\/g, "/")
        .replace(/^\/+|\/+$/g, "")
        .replace(/\s+/g, "-")
        .toLowerCase();
}
function normalizeToken(value) {
    return value
        .trim()
        .toLowerCase()
        .replace(/\\/g, "/")
        .replace(/\s+/g, "-");
}
function resolvePathFromWorkspace(candidate) {
    const workspaceRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
    if (path.isAbsolute(candidate) || !workspaceRoot) {
        return path.normalize(candidate);
    }
    return path.resolve(workspaceRoot, candidate);
}
function parseToolArguments(rawArguments) {
    if (!rawArguments.trim()) {
        return {};
    }
    const parsed = JSON.parse(rawArguments);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        throw new Error("Аргументы skill-инструмента должны быть JSON-объектом.");
    }
    return parsed;
}
function asRequiredString(value, fieldName) {
    if (typeof value !== "string" || !value.trim()) {
        throw new Error(`Ожидалась непустая строка в поле ${fieldName}`);
    }
    return value;
}
function formatError(error) {
    return error instanceof Error ? error.message : String(error);
}
//# sourceMappingURL=skills.js.map