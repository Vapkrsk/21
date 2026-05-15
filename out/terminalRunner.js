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
exports.TerminalCommandRunner = void 0;
const node_child_process_1 = require("node:child_process");
const vscode = __importStar(require("vscode"));
const TERMINAL_NAME = "VibeCoder Terminal";
const CAPTURE_LIMIT = 120_000;
const LOG_OUTPUT_LIMIT = 4_000;
class TerminalCommandRunner {
    log;
    writeEmitter = new vscode.EventEmitter();
    closeEmitter = new vscode.EventEmitter();
    disposables = [this.writeEmitter, this.closeEmitter];
    terminal;
    queue = [];
    activeCommand;
    activeProcess;
    activeTimeout;
    activeCancel;
    opened = false;
    disposed = false;
    onDidWrite = this.writeEmitter.event;
    onDidClose = this.closeEmitter.event;
    constructor(log) {
        this.log = log;
    }
    run(request) {
        if (this.disposed) {
            this.logEvent(`[terminal] rejected command because runner is disposed: ${shortenForLog(request.command)}`);
            throw new Error("Терминал VibeCoder уже освобождён.");
        }
        if (request.signal?.aborted) {
            this.logEvent(`[terminal] rejected command because signal is already aborted: ${shortenForLog(request.command)}`);
            throw new Error("Операция остановлена пользователем.");
        }
        this.ensureTerminal();
        return new Promise((resolve, reject) => {
            const abortListener = () => {
                const queuedIndex = this.queue.indexOf(pending);
                if (queuedIndex >= 0) {
                    this.queue.splice(queuedIndex, 1);
                    request.signal?.removeEventListener("abort", abortListener);
                    this.logEvent(`[terminal] cancelled queued command: ${shortenForLog(request.command)}`);
                    reject(new Error("Операция остановлена пользователем."));
                    return;
                }
                if (this.activeCommand === pending) {
                    this.stopActiveProcess("Операция остановлена пользователем.");
                }
            };
            const pending = {
                ...request,
                resolve,
                reject,
                abortListener
            };
            request.signal?.addEventListener("abort", abortListener, { once: true });
            this.queue.push(pending);
            this.logEvent(`[terminal] queued command cwd=${request.cwd} timeout=${request.timeoutMs}ms queue=${this.queue.length}: ${shortenForLog(request.command)}`);
            this.processQueue();
        });
    }
    cancelAll(message = "Операция остановлена пользователем.") {
        if (this.activeCommand) {
            this.logEvent(`[terminal] cancel active command: ${shortenForLog(this.activeCommand.command)} | ${message}`);
            this.stopActiveProcess(message);
        }
        if (this.queue.length) {
            const pending = this.queue.splice(0, this.queue.length);
            for (const item of pending) {
                item.signal?.removeEventListener("abort", item.abortListener);
                this.logEvent(`[terminal] cancel queued command: ${shortenForLog(item.command)} | ${message}`);
                item.reject(new Error(message));
            }
        }
    }
    open() {
        this.opened = true;
        this.logEvent("[terminal] pty opened");
        this.writeEmitter.fire("VibeCoder terminal attached.\r\n");
        this.processQueue();
    }
    close() {
        this.opened = false;
        this.terminal = undefined;
        this.logEvent("[terminal] pty closed; active commands continue in background");
    }
    dispose() {
        if (this.disposed) {
            return;
        }
        this.disposed = true;
        this.logEvent("[terminal] runner disposed");
        if (this.activeCommand) {
            this.stopActiveProcess("Терминал VibeCoder был освобождён.");
        }
        if (this.queue.length) {
            const pending = this.queue.splice(0, this.queue.length);
            for (const item of pending) {
                item.signal?.removeEventListener("abort", item.abortListener);
                this.logEvent(`[terminal] reject queued command because runner disposed: ${shortenForLog(item.command)}`);
                item.reject(new Error("Терминал VibeCoder был освобождён."));
            }
        }
        this.terminal?.dispose();
        this.terminal = undefined;
        for (const disposable of this.disposables.splice(0, this.disposables.length)) {
            disposable.dispose();
        }
    }
    ensureTerminal() {
        if (this.terminal) {
            this.terminal.show(true);
            return;
        }
        this.opened = false;
        this.terminal = vscode.window.createTerminal({
            name: TERMINAL_NAME,
            pty: this
        });
        this.terminal.show(true);
    }
    processQueue() {
        if (this.activeCommand || !this.queue.length || this.disposed) {
            return;
        }
        if (!this.terminal) {
            this.ensureTerminal();
        }
        const next = this.queue.shift();
        if (!next) {
            return;
        }
        this.execute(next);
    }
    execute(command) {
        this.activeCommand = command;
        const invocation = getShellInvocation(command.command);
        let captured = "";
        let truncated = false;
        let timedOut = false;
        let finished = false;
        this.activeCancel = (message) => {
            if (finished) {
                return;
            }
            finished = true;
            this.clearActiveState();
            if (command.abortListener) {
                command.signal?.removeEventListener("abort", command.abortListener);
            }
            this.writeEmitter.fire(`\r\n[cancelled] ${message}\r\n`);
            this.logEvent(`[terminal] command cancelled: ${shortenForLog(command.command)} | ${message}`);
            command.reject(new Error(message));
            this.processQueue();
        };
        this.writeEmitter.fire(formatHeader(command.cwd, command.command));
        this.logEvent(`[terminal] start cwd=${command.cwd}: ${shortenForLog(command.command)}`);
        const processHandle = (0, node_child_process_1.spawn)(invocation.executable, invocation.args, {
            cwd: command.cwd,
            env: process.env,
            windowsHide: true
        });
        this.activeProcess = processHandle;
        this.logEvent(`[terminal] spawned pid=${processHandle.pid ?? "unknown"} shell=${invocation.executable}`);
        this.activeTimeout = setTimeout(() => {
            timedOut = true;
            this.writeEmitter.fire(`\r\n[timeout after ${command.timeoutMs} ms]\r\n`);
            this.logEvent(`[terminal] timeout after ${command.timeoutMs}ms: ${shortenForLog(command.command)}`);
            this.terminateProcess(processHandle);
        }, command.timeoutMs);
        processHandle.stdout.on("data", (chunk) => {
            const text = chunk.toString();
            captured = appendCapturedOutput(captured, text, () => {
                truncated = true;
            });
            this.writeEmitter.fire(toTerminalText(text));
        });
        processHandle.stderr.on("data", (chunk) => {
            const text = chunk.toString();
            captured = appendCapturedOutput(captured, text, () => {
                truncated = true;
            });
            this.writeEmitter.fire(toTerminalText(text));
        });
        processHandle.on("error", (error) => {
            if (finished) {
                return;
            }
            finished = true;
            this.clearActiveState();
            const message = `Не удалось запустить команду: ${error.message}`;
            if (command.abortListener) {
                command.signal?.removeEventListener("abort", command.abortListener);
            }
            this.writeEmitter.fire(`\r\n[error] ${message}\r\n`);
            this.logEvent(`[terminal] spawn error: ${formatErrorForLog(error)} | command=${shortenForLog(command.command)}`);
            command.reject(new Error(message));
            this.processQueue();
        });
        processHandle.on("close", (exitCode) => {
            if (finished) {
                return;
            }
            finished = true;
            this.clearActiveState();
            if (command.abortListener) {
                command.signal?.removeEventListener("abort", command.abortListener);
            }
            const normalizedOutput = finalizeCapturedOutput(captured, truncated);
            const status = timedOut
                ? "timed out"
                : exitCode === undefined
                    ? "finished with unknown exit code"
                    : `exit code ${exitCode}`;
            this.writeEmitter.fire(`\r\n[${status}]\r\n`);
            if (timedOut || exitCode !== 0) {
                this.logEvent([
                    `[terminal] command ended with ${status}: ${shortenForLog(command.command)}`,
                    normalizedOutput ? limitForLog(normalizedOutput) : "[terminal] no captured output"
                ].join("\n"));
            }
            else {
                this.logEvent(`[terminal] command completed with ${status}: ${shortenForLog(command.command)}`);
            }
            command.resolve({
                command: command.command,
                cwd: command.cwd,
                exitCode: exitCode === null ? undefined : exitCode,
                timedOut,
                output: normalizedOutput,
                truncated
            });
            this.processQueue();
        });
    }
    clearActiveState() {
        if (this.activeTimeout) {
            clearTimeout(this.activeTimeout);
            this.activeTimeout = undefined;
        }
        this.activeCancel = undefined;
        this.activeCommand = undefined;
        this.activeProcess = undefined;
    }
    stopActiveProcess(message) {
        const activeProcess = this.activeProcess;
        const activeCancel = this.activeCancel;
        if (activeProcess) {
            this.terminateProcess(activeProcess);
        }
        if (activeCancel) {
            activeCancel(message);
        }
    }
    terminateProcess(processHandle) {
        if (processHandle.killed) {
            return;
        }
        try {
            if (process.platform === "win32" && processHandle.pid) {
                const killer = (0, node_child_process_1.spawn)("taskkill", ["/pid", String(processHandle.pid), "/t", "/f"], {
                    windowsHide: true
                });
                killer.on("error", (error) => {
                    this.logEvent(`[terminal] taskkill failed for pid=${processHandle.pid}: ${formatErrorForLog(error)}`);
                });
                killer.on("close", (exitCode) => {
                    if (exitCode !== 0) {
                        this.logEvent(`[terminal] taskkill exited with code ${exitCode} for pid=${processHandle.pid}`);
                    }
                });
                return;
            }
            processHandle.kill();
        }
        catch (error) {
            this.logEvent(`[terminal] terminate failed: ${formatErrorForLog(error)}`);
        }
    }
    logEvent(message) {
        try {
            this.log?.(message);
        }
        catch {
            // Logging must never break terminal execution.
        }
    }
}
exports.TerminalCommandRunner = TerminalCommandRunner;
function getShellInvocation(command) {
    if (process.platform === "win32") {
        return {
            executable: "powershell.exe",
            args: [
                "-NoLogo",
                "-NoProfile",
                "-NonInteractive",
                "-ExecutionPolicy",
                "Bypass",
                "-Command",
                `[Console]::InputEncoding = [Console]::OutputEncoding = [System.Text.UTF8Encoding]::UTF8; ${command}`
            ]
        };
    }
    const unixShell = process.env.SHELL?.trim() || "/bin/sh";
    return {
        executable: unixShell,
        args: [
            "-lc",
            command
        ]
    };
}
function formatHeader(cwd, command) {
    return [
        "",
        "============================================================",
        `[cwd] ${cwd}`,
        `[run] ${command}`,
        "============================================================",
        ""
    ].join("\r\n");
}
function toTerminalText(value) {
    return value.replace(/\r?\n/g, "\r\n");
}
function appendCapturedOutput(current, chunk, onTruncate) {
    if (current.length >= CAPTURE_LIMIT) {
        onTruncate();
        return current;
    }
    const next = current + stripAnsi(chunk);
    if (next.length <= CAPTURE_LIMIT) {
        return next;
    }
    onTruncate();
    return next.slice(0, CAPTURE_LIMIT);
}
function finalizeCapturedOutput(value, truncated) {
    const trimmed = value.trim();
    if (!truncated) {
        return trimmed;
    }
    return `${trimmed}\n\n[output truncated]`.trim();
}
function stripAnsi(value) {
    return value.replace(
    // eslint-disable-next-line no-control-regex
    /\u001B(?:[@-Z\\-_]|\[[0-?]*[ -/]*[@-~])/g, "");
}
function shortenForLog(value, limit = 240) {
    const compact = value.replace(/\s+/g, " ").trim();
    return compact.length > limit ? `${compact.slice(0, limit - 3)}...` : compact;
}
function limitForLog(value) {
    const stripped = stripAnsi(value).trim();
    if (stripped.length <= LOG_OUTPUT_LIMIT) {
        return stripped;
    }
    return `${stripped.slice(0, LOG_OUTPUT_LIMIT)}\n[terminal log output truncated]`;
}
function formatErrorForLog(error) {
    if (error instanceof Error) {
        const code = error.code;
        const codeText = code ? ` code=${code}` : "";
        return `${error.name}: ${error.message}${codeText}${error.stack ? `\n${error.stack}` : ""}`;
    }
    return String(error);
}
//# sourceMappingURL=terminalRunner.js.map