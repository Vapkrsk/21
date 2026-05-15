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
exports.McpManager = void 0;
const node_child_process_1 = require("node:child_process");
const path = __importStar(require("node:path"));
const vscode = __importStar(require("vscode"));
const CONNECT_TIMEOUT_MS = 15_000;
const REQUEST_TIMEOUT_MS = 30_000;
const SUPPORTED_PROTOCOL_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"];
class McpManager {
    settings;
    output;
    connectedServers = new Map();
    dynamicTools = new Map();
    constructor(settings, output) {
        this.settings = settings;
        this.output = output;
    }
    hasTool(name) {
        return this.dynamicTools.has(name) || [
            "mcp_list_servers",
            "mcp_list_resources",
            "mcp_read_resource",
            "mcp_list_prompts",
            "mcp_get_prompt"
        ].includes(name);
    }
    async prepare() {
        const warnings = [];
        if (!this.settings.enableMcp) {
            return warnings;
        }
        const serverEntries = Object.entries(this.settings.mcpServers).filter(([, config]) => config.enabled !== false);
        for (const [serverName, serverConfig] of serverEntries) {
            const client = new McpClient(serverName, serverConfig, this.output);
            try {
                await client.connect();
                const tools = await client.listTools();
                this.connectedServers.set(serverName, {
                    name: serverName,
                    client,
                    tools
                });
                for (const tool of tools) {
                    const binding = createDynamicToolBinding(serverName, tool, this.dynamicTools.size);
                    this.dynamicTools.set(binding.openAiToolName, binding);
                }
            }
            catch (error) {
                await client.dispose();
                warnings.push(`MCP ${serverName}: ${formatError(error)}`);
            }
        }
        return warnings;
    }
    getDefinitions() {
        if (!this.settings.enableMcp || !this.connectedServers.size) {
            return [];
        }
        const definitions = [
            {
                type: "function",
                function: {
                    name: "mcp_list_servers",
                    description: "Показывает подключённые MCP-серверы и количество их tools.",
                    parameters: {
                        type: "object",
                        properties: {}
                    }
                }
            },
            {
                type: "function",
                function: {
                    name: "mcp_list_resources",
                    description: "Показывает MCP resources. Можно ограничить конкретным server.",
                    parameters: {
                        type: "object",
                        properties: {
                            server: {
                                type: "string",
                                description: "Имя MCP-сервера."
                            }
                        }
                    }
                }
            },
            {
                type: "function",
                function: {
                    name: "mcp_read_resource",
                    description: "Читает MCP resource по server и uri.",
                    parameters: {
                        type: "object",
                        properties: {
                            server: {
                                type: "string",
                                description: "Имя MCP-сервера."
                            },
                            uri: {
                                type: "string",
                                description: "URI resource."
                            }
                        },
                        required: [
                            "server",
                            "uri"
                        ]
                    }
                }
            },
            {
                type: "function",
                function: {
                    name: "mcp_list_prompts",
                    description: "Показывает доступные MCP prompts на сервере или на всех серверах.",
                    parameters: {
                        type: "object",
                        properties: {
                            server: {
                                type: "string",
                                description: "Имя MCP-сервера."
                            }
                        }
                    }
                }
            },
            {
                type: "function",
                function: {
                    name: "mcp_get_prompt",
                    description: "Получает MCP prompt по имени и optional arguments.",
                    parameters: {
                        type: "object",
                        properties: {
                            server: {
                                type: "string",
                                description: "Имя MCP-сервера."
                            },
                            name: {
                                type: "string",
                                description: "Имя prompt."
                            },
                            arguments: {
                                type: "object",
                                additionalProperties: true,
                                description: "Аргументы prompt."
                            }
                        },
                        required: [
                            "server",
                            "name"
                        ]
                    }
                }
            }
        ];
        for (const binding of this.dynamicTools.values()) {
            definitions.push({
                type: "function",
                function: {
                    name: binding.openAiToolName,
                    description: binding.description,
                    parameters: binding.inputSchema
                }
            });
        }
        return definitions;
    }
    async execute(name, rawArguments) {
        const args = parseToolArguments(rawArguments);
        if (this.dynamicTools.has(name)) {
            return this.callDynamicTool(name, args);
        }
        switch (name) {
            case "mcp_list_servers":
                return this.listServers();
            case "mcp_list_resources":
                return this.listResources(args);
            case "mcp_read_resource":
                return this.readResource(args);
            case "mcp_list_prompts":
                return this.listPrompts(args);
            case "mcp_get_prompt":
                return this.getPrompt(args);
            default:
                throw new Error(`Неизвестный MCP-инструмент: ${name}`);
        }
    }
    getAvailabilitySummary() {
        if (!this.settings.enableMcp) {
            return undefined;
        }
        if (!this.connectedServers.size) {
            return "MCP включён, но ни один сервер не подключён.";
        }
        const summary = [...this.connectedServers.values()]
            .map((server) => `${server.name}: tools=${server.tools.length}`)
            .join(" | ");
        return `Подключены MCP-серверы: ${summary}`;
    }
    async dispose() {
        const clients = [...this.connectedServers.values()].map((entry) => entry.client);
        this.connectedServers.clear();
        this.dynamicTools.clear();
        await Promise.allSettled(clients.map((client) => client.dispose()));
    }
    async listServers() {
        const lines = [...this.connectedServers.values()].map((server) => `- ${server.name} | tools=${server.tools.length}`);
        return {
            summary: `mcp_list_servers ${this.connectedServers.size}`,
            content: lines.length ? lines.join("\n") : "Нет подключённых MCP-серверов."
        };
    }
    async listResources(args) {
        const targetServers = this.selectServers(asOptionalString(args.server));
        const parts = [];
        for (const server of targetServers) {
            const resources = await server.client.listResources();
            parts.push(`Server: ${server.name}`, resources.length
                ? resources.map((resource) => `- ${resource.uri} | ${resource.name ?? ""} | ${resource.description ?? ""}`).join("\n")
                : "(resources отсутствуют)", "");
        }
        return {
            summary: `mcp_list_resources ${targetServers.map((server) => server.name).join(",")}`,
            content: parts.join("\n").trim() || "Resources не найдены."
        };
    }
    async readResource(args) {
        const server = this.requireServer(asRequiredString(args.server, "server"));
        const uri = asRequiredString(args.uri, "uri");
        const result = await server.client.readResource(uri);
        return {
            summary: `mcp_read_resource ${server.name}:${uri}`,
            content: [
                `Server: ${server.name}`,
                `URI: ${uri}`,
                "---",
                formatMcpResourceContents(result)
            ].join("\n")
        };
    }
    async listPrompts(args) {
        const targetServers = this.selectServers(asOptionalString(args.server));
        const parts = [];
        for (const server of targetServers) {
            const prompts = await server.client.listPrompts();
            parts.push(`Server: ${server.name}`, prompts.length
                ? prompts.map((prompt) => `- ${prompt.name} | ${prompt.description ?? ""}`).join("\n")
                : "(prompts отсутствуют)", "");
        }
        return {
            summary: `mcp_list_prompts ${targetServers.map((server) => server.name).join(",")}`,
            content: parts.join("\n").trim() || "Prompts не найдены."
        };
    }
    async getPrompt(args) {
        const server = this.requireServer(asRequiredString(args.server, "server"));
        const name = asRequiredString(args.name, "name");
        const promptArgs = isPlainObject(args.arguments) ? args.arguments : {};
        const result = await server.client.getPrompt(name, promptArgs);
        return {
            summary: `mcp_get_prompt ${server.name}:${name}`,
            content: [
                `Server: ${server.name}`,
                `Prompt: ${name}`,
                "---",
                formatPromptResult(result)
            ].join("\n")
        };
    }
    async callDynamicTool(name, args) {
        const binding = this.dynamicTools.get(name);
        if (!binding) {
            throw new Error(`MCP tool не найден: ${name}`);
        }
        const server = this.requireServer(binding.serverName);
        const result = await server.client.callTool(binding.remoteToolName, args);
        return {
            summary: `${binding.serverName}.${binding.remoteToolName}`,
            content: [
                `MCP server: ${binding.serverName}`,
                `Tool: ${binding.remoteToolName}`,
                "---",
                formatToolCallResult(result)
            ].join("\n")
        };
    }
    selectServers(serverName) {
        if (!serverName) {
            return [...this.connectedServers.values()];
        }
        return [this.requireServer(serverName)];
    }
    requireServer(serverName) {
        const server = this.connectedServers.get(serverName);
        if (!server) {
            throw new Error(`MCP-сервер не подключён: ${serverName}`);
        }
        return server;
    }
}
exports.McpManager = McpManager;
class McpClient {
    serverName;
    config;
    output;
    processHandle;
    buffer = "";
    nextRequestId = 1;
    pending = new Map();
    constructor(serverName, config, output) {
        this.serverName = serverName;
        this.config = config;
        this.output = output;
    }
    async connect() {
        let lastError;
        for (const version of SUPPORTED_PROTOCOL_VERSIONS) {
            try {
                await this.startProcess();
                const result = await this.request("initialize", {
                    protocolVersion: version,
                    clientInfo: {
                        name: "VibeCoder",
                        version: "0.0.1"
                    },
                    capabilities: {
                        tools: {},
                        prompts: {},
                        resources: {}
                    }
                }, CONNECT_TIMEOUT_MS);
                await this.notify("notifications/initialized", {});
                this.output.appendLine(`[mcp] connected ${this.serverName} with protocol ${String(result.protocolVersion ?? version)}`);
                return;
            }
            catch (error) {
                lastError = error instanceof Error ? error : new Error(String(error));
                await this.dispose();
            }
        }
        throw lastError ?? new Error(`Не удалось подключить MCP-сервер ${this.serverName}`);
    }
    async listTools() {
        return this.collectPaginated("tools/list", "tools");
    }
    async callTool(name, args) {
        return this.request("tools/call", {
            name,
            arguments: args
        });
    }
    async listResources() {
        return this.collectPaginated("resources/list", "resources");
    }
    async readResource(uri) {
        return this.request("resources/read", { uri });
    }
    async listPrompts() {
        return this.collectPaginated("prompts/list", "prompts");
    }
    async getPrompt(name, args) {
        return this.request("prompts/get", {
            name,
            arguments: args
        });
    }
    async dispose() {
        for (const [requestId, pending] of this.pending.entries()) {
            clearTimeout(pending.timeout);
            pending.reject(new Error(`MCP-сервер ${this.serverName} завершил работу до ответа на запрос ${requestId}.`));
            this.pending.delete(requestId);
        }
        const processHandle = this.processHandle;
        this.processHandle = undefined;
        this.buffer = "";
        if (processHandle && !processHandle.killed) {
            processHandle.kill();
        }
    }
    async collectPaginated(method, key) {
        const items = [];
        let cursor;
        do {
            const params = cursor ? { cursor } : {};
            const result = await this.request(method, params);
            const page = (result && typeof result === "object" ? result[key] : undefined);
            if (Array.isArray(page)) {
                items.push(...page);
            }
            cursor = result && typeof result === "object" && typeof result.nextCursor === "string"
                ? result.nextCursor
                : undefined;
        } while (cursor);
        return items;
    }
    async startProcess() {
        const cwd = resolveConfiguredPath(this.config.cwd);
        this.processHandle = (0, node_child_process_1.spawn)(this.config.command, this.config.args, {
            cwd,
            env: buildProcessEnv(this.config.env),
            windowsHide: true
        });
        this.processHandle.stdout.on("data", (chunk) => {
            this.handleStdout(chunk.toString("utf8"));
        });
        this.processHandle.stderr.on("data", (chunk) => {
            this.output.appendLine(`[mcp:${this.serverName}:stderr] ${chunk.toString("utf8").trimEnd()}`);
        });
        this.processHandle.on("error", (error) => {
            this.rejectAllPending(new Error(`MCP ${this.serverName}: ${error.message}`));
        });
        this.processHandle.on("close", (code) => {
            this.rejectAllPending(new Error(`MCP ${this.serverName} завершился с кодом ${String(code)}`));
        });
    }
    handleStdout(chunk) {
        this.buffer += chunk;
        while (true) {
            const newlineIndex = this.buffer.indexOf("\n");
            if (newlineIndex < 0) {
                break;
            }
            const line = this.buffer.slice(0, newlineIndex).trim();
            this.buffer = this.buffer.slice(newlineIndex + 1);
            if (!line) {
                continue;
            }
            let message;
            try {
                message = JSON.parse(line);
            }
            catch {
                this.output.appendLine(`[mcp:${this.serverName}:stdout] ${line}`);
                continue;
            }
            this.handleMessage(message);
        }
    }
    handleMessage(message) {
        if (typeof message.id === "number" && this.pending.has(message.id)) {
            const pending = this.pending.get(message.id);
            if (!pending) {
                return;
            }
            clearTimeout(pending.timeout);
            this.pending.delete(message.id);
            if (message.error) {
                pending.reject(new Error(`MCP ${this.serverName}: ${message.error.message ?? "Ошибка запроса"}`));
                return;
            }
            pending.resolve(message.result);
            return;
        }
        if (typeof message.method === "string" && message.id !== undefined) {
            this.send({
                jsonrpc: "2.0",
                id: message.id,
                error: {
                    code: -32601,
                    message: `Client method not supported: ${message.method}`
                }
            });
        }
    }
    async request(method, params, timeoutMs = REQUEST_TIMEOUT_MS) {
        const requestId = this.nextRequestId++;
        const processHandle = this.processHandle;
        if (!processHandle) {
            throw new Error(`MCP-сервер ${this.serverName} не запущен.`);
        }
        const promise = new Promise((resolve, reject) => {
            const timeout = setTimeout(() => {
                this.pending.delete(requestId);
                reject(new Error(`Таймаут MCP-запроса ${this.serverName}:${method}`));
            }, timeoutMs);
            this.pending.set(requestId, {
                resolve,
                reject,
                timeout
            });
        });
        this.send({
            jsonrpc: "2.0",
            id: requestId,
            method,
            params
        });
        return promise;
    }
    async notify(method, params) {
        this.send({
            jsonrpc: "2.0",
            method,
            params
        });
    }
    send(message) {
        if (!this.processHandle) {
            throw new Error(`MCP-сервер ${this.serverName} не запущен.`);
        }
        this.processHandle.stdin.write(`${JSON.stringify(message)}\n`);
    }
    rejectAllPending(error) {
        for (const [requestId, pending] of this.pending.entries()) {
            clearTimeout(pending.timeout);
            pending.reject(error);
            this.pending.delete(requestId);
        }
    }
}
function createDynamicToolBinding(serverName, tool, index) {
    const baseName = `mcp_${slug(serverName)}_${slug(tool.name)}`;
    const openAiToolName = fitToolName(baseName, index);
    const inputSchema = isPlainObject(tool.inputSchema)
        ? tool.inputSchema
        : {
            type: "object",
            properties: {}
        };
    return {
        openAiToolName,
        serverName,
        remoteToolName: tool.name,
        inputSchema,
        description: `[MCP ${serverName}] ${tool.description?.trim() || tool.name}`
    };
}
function fitToolName(value, index) {
    if (value.length <= 64) {
        return value;
    }
    const suffix = `_${hashString(value + String(index))}`;
    return `${value.slice(0, 64 - suffix.length)}${suffix}`;
}
function slug(value) {
    const normalized = value
        .toLowerCase()
        .replace(/[^a-z0-9_]+/g, "_")
        .replace(/^_+|_+$/g, "");
    return normalized || "tool";
}
function hashString(value) {
    let hash = 0;
    for (let index = 0; index < value.length; index += 1) {
        hash = ((hash << 5) - hash + value.charCodeAt(index)) | 0;
    }
    return Math.abs(hash).toString(36).slice(0, 6);
}
function resolveConfiguredPath(candidate) {
    if (!candidate) {
        return vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
    }
    if (path.isAbsolute(candidate)) {
        return candidate;
    }
    const workspaceRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
    return workspaceRoot ? path.resolve(workspaceRoot, candidate) : candidate;
}
function buildProcessEnv(additionalEnv) {
    const env = { ...process.env };
    for (const [key, value] of Object.entries(additionalEnv)) {
        env[key] = value;
    }
    return env;
}
function parseToolArguments(rawArguments) {
    if (!rawArguments.trim()) {
        return {};
    }
    const parsed = JSON.parse(rawArguments);
    if (!isPlainObject(parsed)) {
        throw new Error("Аргументы MCP-инструмента должны быть JSON-объектом.");
    }
    return parsed;
}
function asRequiredString(value, fieldName) {
    if (typeof value !== "string" || !value.trim()) {
        throw new Error(`Ожидалась непустая строка в поле ${fieldName}`);
    }
    return value.trim();
}
function asOptionalString(value) {
    return typeof value === "string" && value.trim() ? value.trim() : undefined;
}
function isPlainObject(value) {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}
function formatToolCallResult(result) {
    if (!isPlainObject(result)) {
        return stringifyUnknown(result);
    }
    const parts = [];
    if (result.isError) {
        parts.push("MCP tool сообщил ошибку.");
    }
    if (Array.isArray(result.content)) {
        parts.push(result.content.map(formatContentBlock).join("\n"));
    }
    if (result.structuredContent !== undefined) {
        parts.push("Structured content:");
        parts.push(stringifyUnknown(result.structuredContent));
    }
    if (!parts.length) {
        parts.push(stringifyUnknown(result));
    }
    return limitText(parts.join("\n").trim(), 40_000);
}
function formatMcpResourceContents(result) {
    if (!isPlainObject(result) || !Array.isArray(result.contents)) {
        return stringifyUnknown(result);
    }
    const parts = result.contents.map((entry) => {
        if (isPlainObject(entry)) {
            if (typeof entry.text === "string") {
                return [
                    `URI: ${String(entry.uri ?? "")}`,
                    `MIME: ${String(entry.mimeType ?? "")}`,
                    entry.text
                ].filter(Boolean).join("\n");
            }
            if (typeof entry.blob === "string") {
                return `URI: ${String(entry.uri ?? "")}\nMIME: ${String(entry.mimeType ?? "")}\n[blob length=${entry.blob.length}]`;
            }
        }
        return stringifyUnknown(entry);
    });
    return limitText(parts.join("\n\n").trim(), 40_000);
}
function formatPromptResult(result) {
    if (!isPlainObject(result)) {
        return stringifyUnknown(result);
    }
    const parts = [];
    if (typeof result.description === "string" && result.description.trim()) {
        parts.push(result.description.trim());
    }
    if (Array.isArray(result.messages)) {
        for (const message of result.messages) {
            if (isPlainObject(message)) {
                parts.push(`Role: ${String(message.role ?? "unknown")}`);
                parts.push(formatPromptContent(message.content));
            }
            else {
                parts.push(stringifyUnknown(message));
            }
        }
    }
    if (!parts.length) {
        parts.push(stringifyUnknown(result));
    }
    return limitText(parts.join("\n\n").trim(), 40_000);
}
function formatPromptContent(content) {
    if (typeof content === "string") {
        return content;
    }
    if (Array.isArray(content)) {
        return content.map(formatContentBlock).join("\n");
    }
    if (isPlainObject(content)) {
        return formatContentBlock(content);
    }
    return stringifyUnknown(content);
}
function formatContentBlock(block) {
    if (typeof block === "string") {
        return block;
    }
    if (!isPlainObject(block)) {
        return stringifyUnknown(block);
    }
    if (typeof block.text === "string") {
        return block.text;
    }
    if (block.type === "text" && typeof block.text === "string") {
        return block.text;
    }
    if (block.type === "resource" && isPlainObject(block.resource)) {
        return formatMcpResourceContents({
            contents: [block.resource]
        });
    }
    if (block.type === "image" && typeof block.data === "string") {
        return `[image ${String(block.mimeType ?? "")} length=${block.data.length}]`;
    }
    if (block.type === "audio" && typeof block.data === "string") {
        return `[audio ${String(block.mimeType ?? "")} length=${block.data.length}]`;
    }
    return stringifyUnknown(block);
}
function stringifyUnknown(value) {
    try {
        return JSON.stringify(value, null, 2);
    }
    catch {
        return String(value);
    }
}
function limitText(value, maxLength) {
    if (value.length <= maxLength) {
        return value;
    }
    return `${value.slice(0, maxLength)}\n\n[truncated]`;
}
function formatError(error) {
    return error instanceof Error ? error.message : String(error);
}
//# sourceMappingURL=mcp.js.map