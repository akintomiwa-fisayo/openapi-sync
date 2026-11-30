import Prism from "prismjs";

if (typeof globalThis !== "undefined") {
  const g = globalThis as Record<string, unknown>;
  if (!g.Prism) {
    g.Prism = Prism;
  }
}

Prism.manual = true;

let grammarsLoaded = false;

function ensureGrammars() {
  if (grammarsLoaded) return;
  require("prismjs/components/prism-typescript");
  require("prismjs/components/prism-json");
  require("prismjs/components/prism-bash");
  require("prismjs/components/prism-python");
  require("prismjs/components/prism-diff");
  require("prismjs/components/prism-yaml");
  grammarsLoaded = true;
}

const LANGUAGE_ALIASES: Record<string, string> = {
  ts: "typescript",
  tsx: "typescript",
  typescript: "typescript",
  js: "javascript",
  jsx: "javascript",
  javascript: "javascript",
  json: "json",
  sh: "bash",
  shell: "bash",
  bash: "bash",
  terminal: "bash",
  py: "python",
  python: "python",
  diff: "diff",
  yml: "yaml",
  yaml: "yaml",
};

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

export function normalizeLanguage(language?: string): string {
  const key = (language || "text").trim().toLowerCase();
  return LANGUAGE_ALIASES[key] || key || "text";
}

export function highlightCode(code: string, language?: string): string {
  ensureGrammars();
  const normalized = normalizeLanguage(language);
  const grammar = Prism.languages[normalized];
  if (!grammar) {
    return escapeHtml(code);
  }
  return Prism.highlight(code, grammar, normalized);
}
