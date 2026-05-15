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
exports.activate = activate;
exports.deactivate = deactivate;
const vscode = __importStar(require("vscode"));
const chatView_1 = require("./chatView");
const config_1 = require("./config");
function activate(context) {
    const output = vscode.window.createOutputChannel("VibeCoder");
    output.appendLine("[activate] VibeCoder starting...");
    const settingsStore = new config_1.SettingsStore(context);
    output.appendLine("[activate] SettingsStore created");
    const chatView = new chatView_1.ChatSidebarProvider(context.extensionUri, settingsStore, output);
    output.appendLine("[activate] ChatSidebarProvider created");
    context.subscriptions.push(output);
    context.subscriptions.push(chatView);
    output.appendLine("[activate] Registering webview...");
    context.subscriptions.push(vscode.window.registerWebviewViewProvider(chatView_1.VIBECODER_CHAT_VIEW_ID, chatView, {
        webviewOptions: {
            retainContextWhenHidden: true
        }
    }));
    output.appendLine("[activate] Webview registered");
    context.subscriptions.push(vscode.commands.registerCommand("vibecoder.openPanel", async () => {
        output.appendLine("[command] vibecoder.openPanel");
        await chatView.reveal();
    }));
    context.subscriptions.push(vscode.commands.registerCommand("vibecoder.openRightSidebar", async () => {
        output.appendLine("[command] vibecoder.openRightSidebar");
        await chatView.reveal();
    }));
    context.subscriptions.push(vscode.commands.registerCommand("vibecoder.clearConversation", async () => {
        output.appendLine("[command] vibecoder.clearConversation");
        await chatView.clearConversation();
        await chatView.reveal();
    }));
    context.subscriptions.push(vscode.commands.registerCommand("vibecoder.setApiKey", async () => {
        output.appendLine("[command] vibecoder.setApiKey");
        await settingsStore.promptAndStoreApiKey();
    }));
    context.subscriptions.push(vscode.commands.registerCommand("vibecoder.clearApiKey", async () => {
        output.appendLine("[command] vibecoder.clearApiKey");
        await settingsStore.clearApiKey();
    }));
    output.appendLine("[activate] VibeCoder activated successfully");
}
function deactivate() { }
//# sourceMappingURL=extension.js.map