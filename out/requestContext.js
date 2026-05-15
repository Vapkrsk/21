"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.resolveRequestMode = resolveRequestMode;
exports.promptLooksLikeImplementationTask = promptLooksLikeImplementationTask;
exports.promptLooksLikeProductTask = promptLooksLikeProductTask;
exports.shouldApplyChanges = shouldApplyChanges;
exports.computeEffectiveTemperature = computeEffectiveTemperature;
exports.getModeInstruction = getModeInstruction;
const IMPLEMENTATION_HINTS = [
    "исправ",
    "почини",
    "создай",
    "сделай",
    "собери",
    "разработ",
    "построй",
    "доделай",
    "измени",
    "обнови",
    "добав",
    "удал",
    "перепиши",
    "реализ",
    "внедр",
    "улучш",
    "оптимиз",
    "замени",
    "готов",
    "под ключ",
    "rename",
    "refactor",
    "fix",
    "implement",
    "create",
    "build",
    "make",
    "develop",
    "update",
    "change",
    "delete",
    "remove"
];
const PRODUCT_HINTS = [
    "приложение",
    "приложух",
    "app",
    "web app",
    "сайт",
    "website",
    "лендинг",
    "страниц",
    "интерфейс",
    "ui",
    "frontend",
    "фронтенд",
    "игр",
    "game",
    "дашборд",
    "dashboard",
    "todo",
    "чат",
    "бот",
    "калькулятор",
    "форма",
    "магазин",
    "crm"
];
function resolveRequestMode(requestedMode, prompt) {
    if (requestedMode && requestedMode !== "auto") {
        return requestedMode;
    }
    const normalized = prompt.toLowerCase();
    if (matchesAny(normalized, ["архитект", "architecture", "design", "system design", "структур"])) {
        return "architecture";
    }
    if (matchesAny(normalized, ["ревью", "code review", "review", "audit", "findings"])) {
        return "review";
    }
    if (matchesAny(normalized, ["перепров", "verify", "validation", "валид", "double-check", "перепровер"])) {
        return "verify";
    }
    if (matchesAny(normalized, ["рефактор", "refactor", "передел", "cleanup"])) {
        return "refactor";
    }
    if (promptLooksLikeImplementationTask(prompt)) {
        return "implement";
    }
    if (matchesAny(normalized, ["план", "planning", "roadmap", "steps", "шаги"])) {
        return "plan";
    }
    return "general";
}
function promptLooksLikeImplementationTask(prompt) {
    const normalized = prompt.toLowerCase();
    const analysisOnlyHints = [
        "объясни",
        "проанализируй",
        "анализ",
        "что делает",
        "покажи план",
        "дай план",
        "сделай план",
        "составь план",
        "без изменений",
        "без правок",
        "только текстом",
        "только объяснение",
        "analysis only"
    ];
    if (analysisOnlyHints.some((hint) => normalized.includes(hint))) {
        return false;
    }
    return IMPLEMENTATION_HINTS.some((hint) => normalized.includes(hint));
}
function promptLooksLikeProductTask(prompt) {
    const normalized = prompt.toLowerCase();
    return promptLooksLikeImplementationTask(prompt) && PRODUCT_HINTS.some((hint) => normalized.includes(hint));
}
function shouldApplyChanges(mode, prompt, autoApplyChanges) {
    if (mode === "implement" || mode === "refactor") {
        return true;
    }
    if (mode === "plan" || mode === "architecture" || mode === "review" || mode === "verify" || mode === "general") {
        return autoApplyChanges && promptLooksLikeImplementationTask(prompt) && mode === "general";
    }
    return false;
}
function computeEffectiveTemperature(baseTemperature, adaptiveTemperature, mode, override) {
    if (typeof override === "number" && Number.isFinite(override)) {
        return clamp(override, 0, 2);
    }
    const base = clamp(baseTemperature, 0, 2);
    if (!adaptiveTemperature) {
        return base;
    }
    switch (mode) {
        case "review":
            return Math.min(base, 0.1);
        case "verify":
            return Math.min(base, 0.15);
        case "implement":
            return Math.min(base, 0.2);
        case "refactor":
            return Math.min(base, 0.18);
        case "plan":
            return Math.max(base, 0.35);
        case "architecture":
            return Math.max(base, 0.4);
        case "general":
        default:
            return base;
    }
}
function getModeInstruction(mode, mustApplyChanges) {
    switch (mode) {
        case "plan":
            return [
                "Режим planning.",
                "Сначала собери контекст, затем дай последовательный план с этапами, рисками и точками проверки.",
                "Не меняй файлы, если пользователь отдельно этого не просил."
            ].join(" ");
        case "architecture":
            return [
                "Режим architecture.",
                "Оцени текущую архитектуру, предложи целевую структуру, укажи компромиссы и миграционный план.",
                "Не вноси изменения в код без явного запроса."
            ].join(" ");
        case "review":
            return [
                "Режим code review.",
                "Главный результат: конкретные findings по важности с привязкой к файлам и строкам, затем только краткий summary.",
                "Не редактируй код, если пользователь не просил исправить найденные проблемы."
            ].join(" ");
        case "verify":
            return [
                "Режим verification.",
                "Перепроверь код и недавние изменения: перечитай важные файлы, запусти релевантные проверки, перечисли подтверждения и пробелы.",
                "Редактирование допустимо только если это явно требуется."
            ].join(" ");
        case "refactor":
            return [
                "Режим refactor.",
                "Сначала уточни текущую структуру, затем выполни переработку по шагам и перепроверь результат после изменений.",
                mustApplyChanges
                    ? "Нужно реально менять код, а не ограничиваться советами."
                    : "Если редактирование не требуется, ограничься планом рефакторинга."
            ].join(" ");
        case "implement":
            return [
                "Режим implementation.",
                "Работай по циклу: изучение контекста -> точечные изменения -> перепроверка результата.",
                mustApplyChanges
                    ? "Нужно реально менять код и файлы. Для приложения, сайта, игры или интерфейса цель — рабочий продукт: файлы созданы/изменены, запуск или сборка проверены, ошибки исправлены до финала."
                    : "Если редактирование не требуется, объясни почему."
            ].join(" ");
        case "general":
        default:
            return [
                "Режим general.",
                "Определи, нужен ли анализ, план, реализация или перепроверка, и действуй последовательно.",
                mustApplyChanges
                    ? "Если задача выглядит как реализация, доводи её до реальных изменений и проверки."
                    : "Если пользователь просит только анализ или объяснение, отвечай без правок."
            ].join(" ");
    }
}
function matchesAny(value, patterns) {
    return patterns.some((pattern) => value.includes(pattern));
}
function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
}
//# sourceMappingURL=requestContext.js.map