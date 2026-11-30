"use client";

import { useState } from "react";
import { FiCheck, FiCopy } from "react-icons/fi";
import CodeSurface from "./CodeSurface";
import versionsData from "@/lib/changelog-data.json";

const INSTALL_COMMANDS = [
  { label: "NPX", command: "npx openapi-sync" },
  { label: "NPM", command: "npm install openapi-sync" },
  { label: "PNPM", command: "pnpm add openapi-sync" },
  { label: "YARN", command: "yarn add openapi-sync" },
  { label: "GLOBAL", command: "npm install -g openapi-sync" },
  { label: "MCP", command: "npx -y openapi-sync-mcp" },
];

interface PresetSpec {
  name: string;
  isDefault?: boolean;
  target: string;
  validation: string;
  description: string;
  deps: string;
  outputs: string[];
}

const PRESETS: PresetSpec[] = [
  {
    name: "react-query-zod",
    isDefault: true,
    target: "TanStack React Query v5",
    validation: "Zod",
    description:
      "Typed Query & Mutation hooks over Axios with Zod runtime schemas, operationId naming, and preserved custom code.",
    deps: "npm i @tanstack/react-query axios zod",
    outputs: ["types/", "endpoints.ts", "validations.ts", "clients.ts", "hooks.ts"],
  },
  {
    name: "react-query-yup",
    target: "TanStack React Query v5",
    validation: "Yup",
    description:
      "TanStack Query v5 hooks paired with Yup validation schemas and preserved custom hook helpers.",
    deps: "npm i @tanstack/react-query axios yup",
    outputs: ["types/", "endpoints.ts", "validations.ts", "clients.ts", "hooks.ts"],
  },
  {
    name: "swr-zod",
    target: "Vercel SWR",
    validation: "Zod",
    description:
      "SWR query & useSWRMutation hooks with Axios fetcher and Zod validation schemas.",
    deps: "npm i swr axios zod",
    outputs: ["types/", "endpoints.ts", "validations.ts", "clients.ts", "hooks.ts"],
  },
  {
    name: "swr-yup",
    target: "Vercel SWR",
    validation: "Yup",
    description:
      "SWR query & mutation hooks paired with Yup schema validation.",
    deps: "npm i swr axios yup",
    outputs: ["types/", "endpoints.ts", "validations.ts", "clients.ts", "hooks.ts"],
  },
  {
    name: "axios-zod",
    target: "Axios Client",
    validation: "Zod",
    description:
      "Standalone extensible ApiClient class & singleton over Axios with Zod schemas and custom interceptors.",
    deps: "npm i axios zod",
    outputs: ["types/", "endpoints.ts", "validations.ts", "clients.ts"],
  },
  {
    name: "axios-joi",
    target: "Axios Client",
    validation: "Joi",
    description:
      "Typed Axios client paired with Joi validation schemas—tailored for Node.js backend services.",
    deps: "npm i axios joi",
    outputs: ["types/", "endpoints.ts", "validations.ts", "clients.ts"],
  },
  {
    name: "fetch-zod",
    target: "Native Fetch API",
    validation: "Zod",
    description:
      "Zero-HTTP-dependency native Fetch API client with Zod runtime validation.",
    deps: "npm i zod",
    outputs: ["types/", "endpoints.ts", "validations.ts", "clients.ts"],
  },
  {
    name: "rtk-query-zod",
    target: "Redux Toolkit Query",
    validation: "Zod",
    description:
      "RTK Query API slices with fetchBaseQuery, setupApiStore helper, and Zod schemas.",
    deps: "npm i @reduxjs/toolkit react-redux zod",
    outputs: ["types/", "endpoints.ts", "validations.ts", "apis.ts"],
  },
  {
    name: "next-fetch",
    target: "Next.js App Router",
    validation: "Disabled",
    description:
      "Server-Component-ready Fetch functions supporting cache & next.revalidate tags with zero validation bundle bloat.",
    deps: "Built into Next.js",
    outputs: ["types/", "endpoints.ts", "clients.ts"],
  },
  {
    name: "python-basic",
    target: "Python",
    validation: "N/A",
    description:
      "Emits Python @dataclass / TypedDict models and typed endpoint path helpers.",
    deps: "pip install requests",
    outputs: ["types.py", "endpoints.py"],
  },
];

export default function Installation() {
  const [activeInstallIdx, setActiveInstallIdx] = useState(0);
  const [copiedInstall, setCopiedInstall] = useState(false);
  const [selectedPresetName, setSelectedPresetName] =
    useState("react-query-zod");
  const [copiedPresetCmd, setCopiedPresetCmd] = useState(false);

  const selectedPreset =
    PRESETS.find((p) => p.name === selectedPresetName) || PRESETS[0];

  const oneLinerCmd = `npx openapi-sync --api-url https://petstore3.swagger.io/api/v3/openapi.json --preset ${selectedPreset.name} --preserve`;

  const configSnippet = `import { defineConfig } from "openapi-sync";

export default defineConfig({
  preset: "${selectedPreset.name}",
  folder: "./src/api",
  api: {
    petstore: "https://petstore3.swagger.io/api/v3/openapi.json",
  },
});`;

  const copyInstall = () => {
    if (typeof navigator !== "undefined" && navigator.clipboard) {
      navigator.clipboard.writeText(INSTALL_COMMANDS[activeInstallIdx].command);
      setCopiedInstall(true);
      setTimeout(() => setCopiedInstall(false), 1800);
    }
  };

  const copyPresetCmd = () => {
    if (typeof navigator !== "undefined" && navigator.clipboard) {
      navigator.clipboard.writeText(oneLinerCmd);
      setCopiedPresetCmd(true);
      setTimeout(() => setCopiedPresetCmd(false), 1800);
    }
  };

  return (
    <section
      id="installation"
      className="border-b border-[var(--border-strong)] bg-[var(--bg)] py-16 lg:py-24"
    >
      <div className="mx-auto max-w-[1360px] px-4 sm:px-6 lg:px-8">
        {/* Section Header */}
        <div className="mb-10 grid grid-cols-1 items-end gap-6 lg:grid-cols-12">
          <div className="lg:col-span-7">
            <div className="mb-3 font-mono text-xs font-semibold uppercase tracking-[0.12em] text-[var(--accent)]">
              03 / INSTALLATION &amp; PRESETS
            </div>
            <h2 className="font-display text-3xl font-extrabold leading-[1.04] tracking-[-0.03em] text-[var(--ink)] sm:text-4xl lg:text-[2.75rem]">
              Zero-config presets, zero lock-in.
            </h2>
          </div>
          <p className="text-base leading-relaxed text-[var(--ink-secondary)] lg:col-span-5">
            Run directly via <code className="font-mono text-sm">npx</code> or
            install as a dev dependency. Pick any preset to inspect its CLI
            flag, config, and output layout.
          </p>
        </div>

        {/* Top Install Command Bar */}
        <div className="rounded-[2px] border border-[var(--border-strong)] bg-[var(--surface)]">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border)] bg-[var(--recessed)] px-4 py-2.5">
            <div className="flex flex-wrap gap-1.5" role="tablist" aria-label="Package managers">
              {INSTALL_COMMANDS.map((item, idx) => {
                const isActive = idx === activeInstallIdx;
                return (
                  <button
                    key={item.label}
                    role="tab"
                    type="button"
                    aria-selected={isActive}
                    onClick={() => setActiveInstallIdx(idx)}
                    className={`rounded-[2px] border px-3 py-1 font-mono text-[11px] font-semibold uppercase tracking-[0.08em] transition-colors ${
                      isActive
                        ? "border-[var(--ink)] bg-[var(--ink)] text-[var(--bg)]"
                        : "border-[var(--border)] bg-[var(--surface)] text-[var(--ink-secondary)] hover:border-[var(--ink)] hover:text-[var(--ink)]"
                    }`}
                  >
                    {item.label}
                  </button>
                );
              })}
            </div>
            <span className="font-mono text-[11px] text-[var(--ink-muted)]">
              v{versionsData[0].version} · npmjs.com/package/openapi-sync
            </span>
          </div>

          <div className="flex items-center justify-between gap-4 bg-[var(--code-bg)] px-4 py-3.5 text-[#EBE8DF]">
            <code className="overflow-x-auto whitespace-nowrap font-mono text-sm sm:text-base">
              <span className="mr-2.5 select-none text-[var(--accent)]">$</span>
              {INSTALL_COMMANDS[activeInstallIdx].command}
            </code>
            <button
              type="button"
              onClick={copyInstall}
              className="inline-flex shrink-0 items-center gap-1.5 rounded-[2px] border border-[#3D3C36] bg-[#1F1F1C] px-3 py-1.5 font-mono text-[11px] font-medium uppercase tracking-[0.06em] text-[#EBE8DF] transition-colors hover:border-[#EBE8DF]"
            >
              {copiedInstall ? (
                <>
                  <FiCheck className="h-3.5 w-3.5 text-[#8FD19E]" />
                  <span className="text-[#8FD19E]">COPIED</span>
                </>
              ) : (
                <>
                  <FiCopy className="h-3.5 w-3.5" />
                  <span>COPY</span>
                </>
              )}
            </button>
          </div>
        </div>

        {/* Interactive 10-Preset Explorer */}
        <div className="mt-10 grid grid-cols-1 overflow-hidden rounded-[2px] border border-[var(--border-strong)] bg-[var(--surface)] lg:grid-cols-12">
          {/* Left 6 Cols: 10 Preset Rows */}
          <div className="border-b border-[var(--border)] lg:col-span-6 lg:border-b-0 lg:border-r">
            <div className="grid grid-cols-12 border-b border-[var(--border)] bg-[var(--recessed)] px-4 py-2.5 font-mono text-[11px] font-semibold uppercase tracking-[0.1em] text-[var(--ink-muted)]">
              <span className="col-span-5">PRESET</span>
              <span className="col-span-4">TARGET</span>
              <span className="col-span-3 text-right">VALIDATION</span>
            </div>
            <div className="divide-y divide-[var(--border)]" role="listbox" aria-label="Framework presets">
              {PRESETS.map((preset) => {
                const isSelected = preset.name === selectedPreset.name;
                return (
                  <button
                    key={preset.name}
                    type="button"
                    role="option"
                    aria-selected={isSelected}
                    onClick={() => setSelectedPresetName(preset.name)}
                    className={`grid w-full grid-cols-12 items-center px-4 py-3 text-left transition-colors ${
                      isSelected
                        ? "border-l-[3px] border-l-[var(--accent)] bg-[var(--recessed)]"
                        : "border-l-[3px] border-l-transparent hover:bg-[var(--bg)]"
                    }`}
                  >
                    <span className="col-span-5 flex items-center gap-2 font-mono text-xs font-semibold text-[var(--ink)]">
                      <span className="truncate">{preset.name}</span>
                      {preset.isDefault && (
                        <span className="hidden rounded-[2px] border border-[var(--accent)] px-1 py-0.5 text-[9px] uppercase tracking-wider text-[var(--accent)] sm:inline-block">
                          Default
                        </span>
                      )}
                    </span>
                    <span className="col-span-4 truncate pr-2 text-xs text-[var(--ink-secondary)]">
                      {preset.target}
                    </span>
                    <span className="col-span-3 text-right font-mono text-xs text-[var(--ink-muted)]">
                      {preset.validation}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Right 6 Cols: Live Preset Inspector */}
          <div className="flex flex-col justify-between gap-5 bg-[var(--bg)] p-5 sm:p-6 lg:col-span-6">
            <div>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2.5">
                  <span className="rounded-[2px] border border-[var(--accent)] bg-[var(--accent-tint)] px-2 py-0.5 font-mono text-xs font-semibold text-[var(--accent)]">
                    {selectedPreset.name}
                  </span>
                  <span className="font-mono text-xs text-[var(--ink-muted)]">
                    {selectedPreset.target}
                  </span>
                </div>
                <span className="font-mono text-[11px] uppercase tracking-[0.08em] text-[var(--ink-muted)]">
                  Validation: {selectedPreset.validation}
                </span>
              </div>

              <p className="mt-3 text-sm leading-relaxed text-[var(--ink-secondary)]">
                {selectedPreset.description}
              </p>

              {/* Zero-config CLI Command */}
              <div className="mt-4 flex items-center justify-between gap-2 rounded-[2px] border border-[var(--border)] bg-[var(--surface)] px-3 py-2">
                <code className="overflow-x-auto whitespace-nowrap font-mono text-xs text-[var(--ink)]">
                  <span className="mr-1.5 text-[var(--accent)]">$</span>
                  {oneLinerCmd}
                </code>
                <button
                  type="button"
                  onClick={copyPresetCmd}
                  className="shrink-0 rounded-[2px] border border-[var(--border)] bg-[var(--recessed)] px-2 py-1 font-mono text-[10px] font-semibold uppercase tracking-[0.06em] text-[var(--ink)] hover:border-[var(--ink)]"
                >
                  {copiedPresetCmd ? "COPIED" : "COPY"}
                </button>
              </div>

              <CodeSurface
                code={configSnippet}
                language="typescript"
                filename="openapi.sync.ts"
                className="mt-4"
              />
            </div>

            <div className="grid grid-cols-1 gap-3 border-t border-[var(--border)] pt-4 font-mono text-xs sm:grid-cols-2">
              <div>
                <div className="mb-1 text-[10px] font-semibold uppercase tracking-[0.1em] text-[var(--ink-muted)]">
                  PEER DEPENDENCIES
                </div>
                <code className="text-[var(--ink)]">{selectedPreset.deps}</code>
              </div>
              <div>
                <div className="mb-1 text-[10px] font-semibold uppercase tracking-[0.1em] text-[var(--ink-muted)]">
                  GENERATED ARTIFACTS
                </div>
                <span className="text-[var(--ink-secondary)]">
                  {selectedPreset.outputs.join(" · ")}
                </span>
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
