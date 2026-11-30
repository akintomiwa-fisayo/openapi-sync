"use client";

import { useState } from "react";
import Link from "next/link";
import { FiCheck, FiCopy, FiArrowUpRight } from "react-icons/fi";
import CodeSurface from "./CodeSurface";
import routes from "@/lib/routes";

interface CiTab {
  id: string;
  label: string;
  command: string;
  statusLabel: string;
  isError: boolean;
  language: string;
  output: string;
}

const CI_TABS: CiTab[] = [
  {
    id: "diff",
    label: "diff --fail-on-breaking",
    command: "npx openapi-sync diff --fail-on-breaking",
    statusLabel: "EXIT 1 · BREAKING_SPEC_CHANGE · CI BLOCKED",
    isError: true,
    language: "diff",
    output: `$ npx openapi-sync diff --fail-on-breaking
📊 petstore (1.0.27 -> 1.1.0): 2 breaking, 1 non-breaking change(s)
  ❌ [BREAKING] ENDPOINT_REMOVED: Endpoint PUT /pet was removed.
  ❌ [BREAKING] REQUIRED_PROPERTY_ADDED: New required request property "microchipId" added at requestBody.microchipId.
  ℹ️  [NON-BREAKING] OPTIONAL_PROPERTY_ADDED: New optional response property "vaccinated" added at response.200.vaccinated.

Run \`npx openapi-sync\` in a PR to review and update .openapi-sync/lock.json.`,
  },
  {
    id: "frozen",
    label: "validate --frozen",
    command: "npx openapi-sync validate --frozen --json",
    statusLabel: "EXIT 1 · SPEC_PIN_MISMATCH · DRIFT DETECTED",
    isError: true,
    language: "json",
    output: `{
  "valid": false,
  "apis": {
    "petstore": {
      "valid": false,
      "endpointCount": 18,
      "operationCount": 18,
      "error": "OpenAPI spec for \\"petstore\\" drifted from .openapi-sync/lock.json (version: locked \\"1.0.27\\" -> fetched \\"1.1.0\\").",
      "code": "SPEC_PIN_MISMATCH",
      "recovery": "Run \`npx openapi-sync diff\` to inspect contract changes, or run \`npx openapi-sync\` locally to intentionally update .openapi-sync/lock.json.",
      "specVersion": "1.1.0",
      "lockStatus": "drifted"
    }
  },
  "configErrors": []
}`,
  },
  {
    id: "snapshot",
    label: "--use-snapshot",
    command: "npx openapi-sync --use-snapshot --json",
    statusLabel: "EXIT 0 · DETERMINISTIC OFFLINE BUILD",
    isError: false,
    language: "json",
    output: `{
  "success": true,
  "apis": ["petstore"],
  "filesWritten": [
    "src/api/petstore/endpoints.ts",
    "src/api/petstore/types/shared.ts",
    "src/api/petstore/types/index.ts",
    "src/api/petstore/validations.ts",
    "src/api/petstore/clients.ts",
    "src/api/petstore/hooks.ts"
  ],
  "endpointCount": 19,
  "syncMode": "snapshot",
  "errors": []
}`,
  },
];

const MCP_TOOLS = [
  { name: "openapi_sync_read_config", role: "Inspect active openapi.sync config" },
  { name: "openapi_sync_init", role: "Create non-interactive config + auth" },
  { name: "openapi_sync_doctor", role: "Verify config, specs, lockfile & peers" },
  { name: "openapi_sync_validate", role: "Check specs with frozen / breaking flags" },
  { name: "openapi_sync_diff", role: "Classify breaking vs non-breaking changes" },
  { name: "openapi_sync_list_endpoints", role: "Filter & paginate discovered endpoints" },
  { name: "openapi_sync_get_endpoint_details", role: "Read full schema for one operationId" },
  { name: "openapi_sync_read_generated_type", role: "Extract exact TS interface declaration" },
  { name: "openapi_sync_sync", role: "Generate types, endpoints & schemas" },
  { name: "openapi_sync_generate_client", role: "Emit typed client hooks or classes" },
  { name: "openapi_sync_purge", role: "Detect & clean stale generated files" },
];

export default function ContractGuard() {
  const [activeTabId, setActiveTabId] = useState<string>("diff");
  const [copiedMcp, setCopiedMcp] = useState(false);

  const activeTab = CI_TABS.find((t) => t.id === activeTabId) || CI_TABS[0];

  const copyMcpCmd = () => {
    if (typeof navigator !== "undefined" && navigator.clipboard) {
      navigator.clipboard.writeText("npx -y openapi-sync-mcp");
      setCopiedMcp(true);
      setTimeout(() => setCopiedMcp(false), 1800);
    }
  };

  return (
    <section
      id="contract-guard"
      className="border-b border-[var(--border-strong)] bg-[var(--surface)] py-16 lg:py-24"
    >
      <div className="mx-auto max-w-[1360px] px-4 sm:px-6 lg:px-8">
        {/* Section Header */}
        <div className="mb-12 grid grid-cols-1 items-end gap-6 lg:grid-cols-12">
          <div className="lg:col-span-7">
            <div className="mb-3 font-mono text-xs font-semibold uppercase tracking-[0.12em] text-[var(--accent)]">
              02 / CONTRACT INTEGRITY &amp; AI WORKFLOWS
            </div>
            <h2 className="font-display text-3xl font-extrabold leading-[1.04] tracking-[-0.03em] text-[var(--ink)] sm:text-4xl lg:text-[2.75rem]">
              Catch breaking changes before they reach production.
            </h2>
          </div>
          <p className="text-base leading-relaxed text-[var(--ink-secondary)] lg:col-span-5">
            Gate CI builds against committed lockfile snapshots, and give coding
            agents surgical read/sync access through 11 structured MCP tools over
            stdio.
          </p>
        </div>

        {/* 12-Column Asymmetric Split */}
        <div className="grid grid-cols-1 items-start gap-8 lg:grid-cols-12">
          {/* Left 7 Cols: Interactive CI & Spec Pinning Simulator */}
          <div className="overflow-hidden rounded-[2px] border border-[var(--border-strong)] bg-[var(--code-bg)] lg:col-span-7">
            <div
              role="tablist"
              aria-label="CI contract check modes"
              className="flex overflow-x-auto border-b border-[var(--code-border)] bg-[var(--code-bar)]"
            >
              {CI_TABS.map((tab) => {
                const isActive = tab.id === activeTab.id;
                return (
                  <button
                    key={tab.id}
                    role="tab"
                    type="button"
                    aria-selected={isActive}
                    onClick={() => setActiveTabId(tab.id)}
                    className={`shrink-0 border-r border-[var(--code-border)] px-4 py-2.5 font-mono text-xs transition-colors ${
                      isActive
                        ? "border-b-2 border-b-[var(--accent)] bg-[var(--code-bg)] font-semibold text-[#FDFCF9]"
                        : "text-[#9E998E] hover:bg-[#1A1A17] hover:text-[#EBE8DF]"
                    }`}
                  >
                    {tab.label}
                  </button>
                );
              })}
            </div>

            <CodeSurface
              code={activeTab.output}
              language={activeTab.language}
              filename={activeTab.command}
              maxHeightClass="max-h-[420px]"
              className="rounded-none border-0"
            />

            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--code-border)] bg-[var(--code-bar)] px-4 py-2.5 font-mono text-[11px]">
              <span
                className={
                  activeTab.isError
                    ? "font-semibold text-[#F2715A]"
                    : "font-semibold text-[#8FD19E]"
                }
              >
                {activeTab.statusLabel}
              </span>
              <Link
                href={`${routes.docs().url}#ci-pinning`}
                className="text-[#EBE8DF] underline-offset-4 hover:underline"
              >
                CI Pinning Docs →
              </Link>
            </div>
          </div>

          {/* Right 5 Cols: MCP Server Tool Roster */}
          <div className="rounded-[2px] border border-[var(--border-strong)] bg-[var(--bg)] lg:col-span-5">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] bg-[var(--recessed)] px-4 py-3">
              <span className="font-mono text-[11px] font-semibold uppercase tracking-[0.1em] text-[var(--ink)]">
                MCP STDIO SERVER · 11 TOOLS
              </span>
              <button
                type="button"
                onClick={copyMcpCmd}
                className="inline-flex items-center gap-1.5 rounded-[2px] border border-[var(--border-strong)] bg-[var(--surface)] px-2.5 py-1 font-mono text-[11px] font-medium text-[var(--ink)] transition-colors hover:bg-[var(--ink)] hover:text-[var(--bg)]"
                aria-label="Copy npx -y openapi-sync-mcp"
              >
                {copiedMcp ? (
                  <>
                    <FiCheck className="h-3 w-3 text-[var(--ok)]" />
                    <span>COPIED</span>
                  </>
                ) : (
                  <>
                    <FiCopy className="h-3 w-3" />
                    <span>npx -y openapi-sync-mcp</span>
                  </>
                )}
              </button>
            </div>

            <ul className="divide-y divide-[var(--border)]">
              {MCP_TOOLS.map((tool) => (
                <li
                  key={tool.name}
                  className="flex flex-col justify-between gap-0.5 px-4 py-2.5 sm:flex-row sm:items-center sm:gap-3"
                >
                  <code className="font-mono text-xs font-medium text-[var(--ink)]">
                    {tool.name}
                  </code>
                  <span className="text-xs text-[var(--ink-muted)] sm:text-right">
                    {tool.role}
                  </span>
                </li>
              ))}
            </ul>

            <div className="flex items-center justify-between border-t border-[var(--border)] bg-[var(--surface)] px-4 py-3 font-mono text-xs">
              <Link
                href={`${routes.docs().url}#mcp-integration`}
                className="font-semibold text-[var(--accent)] hover:underline"
              >
                MCP Setup Guide →
              </Link>
              <a
                href="/llms.txt"
                className="inline-flex items-center gap-1 text-[var(--ink-secondary)] hover:text-[var(--ink)]"
              >
                <span>Read llms.txt</span>
                <FiArrowUpRight className="h-3.5 w-3.5" />
              </a>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
