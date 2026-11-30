"use client";

import { useState } from "react";
import Link from "next/link";
import { FiCheck, FiCopy, FiArrowUpRight, FiChevronDown, FiChevronUp } from "react-icons/fi";
import CodeSurface from "./CodeSurface";
import routes from "@/lib/routes";
import versionsData from "@/lib/changelog-data.json";

const SOURCE_SPEC_YAML = `openapi: 3.0.3
info:
  title: Swagger Petstore
  version: 1.0.19
paths:
  /pet/{petId}:
    get:
      operationId: getPetById
      tags: [pet]
      parameters:
        - name: petId
          in: path
          required: true
          schema: { type: integer, format: int64 }
      responses:
        "200":
          content:
            application/json:
              schema: { $ref: "#/components/schemas/Pet" }
  /pet:
    post:
      operationId: addPet
      tags: [pet]
      requestBody:
        required: true
        content:
          application/json:
            schema: { $ref: "#/components/schemas/Pet" }`;

interface WorkbenchTab {
  id: string;
  label: string;
  language: string;
  command: string;
  outputPath: string;
  code: string;
}

const WORKBENCH_TABS: WorkbenchTab[] = [
  {
    id: "types",
    label: "types.ts",
    language: "typescript",
    command: "npx openapi-sync --preset react-query-zod",
    outputPath: "src/api/petstore/types/index.ts",
    code: `import * as Shared from "./shared";

export type IupdatePetDTO = Shared.IPet;
export type IupdatePet200Response = Shared.IPet;
export type IaddPetDTO = Shared.IPet;
export type IaddPet200Response = Shared.IPet;

export type IfindPetsByStatusQuery = {
  "status": ("available" | "pending" | "sold");
};

export type IgetPetById200Response = Shared.IPet;`,
  },
  {
    id: "react-query",
    label: "react-query",
    language: "typescript",
    command: "npx openapi-sync generate-client --type react-query",
    outputPath: "src/api/petstore/hooks.ts",
    code: `import { useQuery, useMutation } from "@tanstack/react-query";
import apiClient from "./clients";
import type {
  IaddPetDTO,
  IaddPet200Response,
  IgetPetById200Response,
} from "./types";

export function useGetPetById(params: { url: { petId: number } }) {
  return useQuery({
    queryKey: ["getPetById", params],
    queryFn: () => apiClient.getPetById(params),
  });
}

export function useAddPet() {
  return useMutation({
    mutationFn: (variables: { data: IaddPetDTO }) =>
      apiClient.addPet(variables),
  });
}`,
  },
  {
    id: "next-fetch",
    label: "next-fetch",
    language: "typescript",
    command: "npx openapi-sync generate-client --type next-fetch",
    outputPath: "app/pets/[id]/page.tsx",
    code: `import { getPetById, setApiConfig } from "@/api/petstore/clients";

setApiConfig({
  baseURL: process.env.API_BASE_URL || "https://petstore3.swagger.io/api/v3",
});

export default async function PetPage({
  params,
}: {
  params: { id: string };
}) {
  const pet = await getPetById(
    { url: { petId: Number(params.id) } },
    { cache: "force-cache", next: { revalidate: 3600, tags: ["pets"] } }
  );

  return <article>{pet.name}</article>;
}`,
  },
  {
    id: "validation",
    label: "validations.ts",
    language: "typescript",
    command: "npx openapi-sync --validation-lib zod",
    outputPath: "src/api/petstore/validations.ts",
    code: `import { z } from "zod";

export const IaddPetDTOSchema = z.object({
  id: z.number().int().optional(),
  name: z.string(),
  photoUrls: z.array(z.string()),
  status: z.enum(["available", "pending", "sold"]).optional(),
});

export const IfindPetsByStatusQuerySchema = z.object({
  status: z.enum(["available", "pending", "sold"]),
});

export type ValidatedPetDTO = z.infer<typeof IaddPetDTOSchema>;`,
  },
  {
    id: "lock",
    label: "lock.json",
    language: "json",
    command: "npx openapi-sync validate --frozen --json",
    outputPath: ".openapi-sync/lock.json",
    code: `{
  "lockfileVersion": 1,
  "apis": {
    "petstore": {
      "specVersion": "1.0.27",
      "openapiVersion": "3.0.4",
      "title": "Swagger Petstore - OpenAPI 3.0",
      "sha256": "371bf7809f1aa3ac786fbadb5331254ad6c6b74e5d67028e779858bc8d279780",
      "source": "https://petstore3.swagger.io/api/v3/openapi.json",
      "snapshotPath": ".openapi-sync/snapshots/petstore.json",
      "operationCount": 19,
      "syncedAt": "2026-11-30T13:41:53.277Z"
    }
  }
}`,
  },
  {
    id: "mcp",
    label: "mcp",
    language: "json",
    command: "npx -y openapi-sync-mcp",
    outputPath: ".cursor/mcp.json + tool call",
    code: `// .cursor/mcp.json
{
  "mcpServers": {
    "openapi-sync": {
      "command": "npx",
      "args": ["-y", "openapi-sync-mcp"],
      "cwd": "\${workspaceFolder}"
    }
  }
}

// Tool call: openapi_sync_get_endpoint_details
{ "apiName": "petstore", "operationId": "getPetById" }`,
  },
];

export default function Hero() {
  const [activeTabId, setActiveTabId] = useState<string>("types");
  const [showSpec, setShowSpec] = useState(false);
  const [copiedCmd, setCopiedCmd] = useState(false);

  const activeTab =
    WORKBENCH_TABS.find((tab) => tab.id === activeTabId) || WORKBENCH_TABS[0];

  const copyInitCommand = () => {
    if (typeof navigator !== "undefined" && navigator.clipboard) {
      navigator.clipboard.writeText("npx openapi-sync init");
      setCopiedCmd(true);
      setTimeout(() => setCopiedCmd(false), 1800);
    }
  };

  return (
    <section className="border-b border-[var(--border-strong)] bg-[var(--bg)]">
      {/* Top Technical Metadata Bar */}
      <div className="border-b border-[var(--border)] bg-[var(--recessed)]">
        <div className="mx-auto flex max-w-[1360px] flex-wrap items-center justify-between gap-2 px-4 py-2 font-mono text-[11px] uppercase tracking-[0.1em] text-[var(--ink-muted)] sm:px-6 lg:px-8">
          <span>SPECIFICATION-DRIVEN CODEGEN // OPENAPI 3.0 · 3.1 · SWAGGER 2.0</span>
          <span>v{versionsData[0].version} · ISC LICENSE · CLI + SDK + MCP</span>
        </div>
      </div>

      {/* Main Asymmetric 12-Column Grid */}
      <div className="mx-auto grid max-w-[1360px] grid-cols-1 items-start gap-10 px-4 py-12 sm:px-6 lg:grid-cols-12 lg:gap-12 lg:px-8 lg:py-16">
        {/* Left Column: Typography, Command, Actions, Nameplate Ledger */}
        <div className="flex flex-col justify-between lg:col-span-5">
          <div>
            <h1 className="font-display text-[2.5rem] font-extrabold leading-[0.98] tracking-[-0.035em] text-[var(--ink)] sm:text-[3.35rem] xl:text-[3.8rem]">
              Your OpenAPI spec, compiled into typed code.
            </h1>
            <p className="mt-6 text-base leading-relaxed text-[var(--ink-secondary)] sm:text-[17px]">
              Point <code className="font-mono text-[0.92em] text-[var(--ink)]">openapi-sync</code> at any
              remote or local OpenAPI specification. It pins the canonical SHA-256 hash, flags breaking
              contract changes in CI, and emits TypeScript types, six typed clients, runtime validators,
              and an 11-tool MCP server.
            </p>

            {/* Inline Copyable Command Bar */}
            <div className="mt-7 flex items-center justify-between rounded-[2px] border border-[var(--border-strong)] bg-[var(--surface)]">
              <div className="flex min-w-0 items-center gap-2.5 px-3.5 py-2.5 font-mono text-sm">
                <span className="select-none text-[var(--accent)]">$</span>
                <code className="truncate text-[var(--ink)]">
                  npx openapi-sync init
                </code>
              </div>
              <button
                type="button"
                onClick={copyInitCommand}
                className="flex shrink-0 items-center gap-1.5 border-l border-[var(--border)] bg-[var(--recessed)] px-3.5 py-2.5 font-mono text-[11px] font-semibold uppercase tracking-[0.08em] text-[var(--ink)] transition-colors hover:bg-[var(--ink)] hover:text-[var(--bg)]"
                aria-label="Copy npx openapi-sync init command"
              >
                {copiedCmd ? (
                  <>
                    <FiCheck className="h-3.5 w-3.5 text-[var(--ok)]" />
                    <span>COPIED</span>
                  </>
                ) : (
                  <>
                    <FiCopy className="h-3.5 w-3.5" />
                    <span>COPY</span>
                  </>
                )}
              </button>
            </div>

            {/* Flat Action Buttons */}
            <div className="mt-4 flex flex-wrap gap-3">
              <Link
                href={routes.docs().url}
                className="inline-flex items-center justify-center rounded-[2px] border border-[var(--accent)] bg-[var(--accent)] px-5 py-2.5 font-mono text-xs font-semibold uppercase tracking-[0.08em] text-[#FDFCF9] transition-colors hover:border-[var(--accent-hover)] hover:bg-[var(--accent-hover)]"
              >
                Read Documentation →
              </Link>
              <a
                href="https://github.com/akintomiwa-fisayo/openapi-sync"
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center justify-center gap-1.5 rounded-[2px] border border-[var(--border-strong)] bg-[var(--surface)] px-5 py-2.5 font-mono text-xs font-semibold uppercase tracking-[0.08em] text-[var(--ink)] transition-colors hover:bg-[var(--ink)] hover:text-[var(--bg)]"
              >
                <span>GitHub</span>
                <FiArrowUpRight className="h-3.5 w-3.5" />
              </a>
            </div>
          </div>

          {/* Technical Nameplate Ledger (no stat cards) */}
          <dl className="mt-10 space-y-2.5 border-t border-[var(--border)] pt-6 font-mono text-xs">
            <div className="flex flex-col gap-1 sm:flex-row sm:items-baseline sm:gap-4">
              <dt className="w-24 shrink-0 text-[11px] font-semibold uppercase tracking-[0.1em] text-[var(--ink-muted)]">
                CLIENTS
              </dt>
              <dd className="text-[var(--ink)]">
                fetch · next-fetch · axios · react-query · swr · rtk-query
              </dd>
            </div>
            <div className="flex flex-col gap-1 sm:flex-row sm:items-baseline sm:gap-4">
              <dt className="w-24 shrink-0 text-[11px] font-semibold uppercase tracking-[0.1em] text-[var(--ink-muted)]">
                SCHEMAS
              </dt>
              <dd className="text-[var(--ink)]">
                zod · yup · joi · python @dataclass
              </dd>
            </div>
            <div className="flex flex-col gap-1 sm:flex-row sm:items-baseline sm:gap-4">
              <dt className="w-24 shrink-0 text-[11px] font-semibold uppercase tracking-[0.1em] text-[var(--ink-muted)]">
                GUARDRAILS
              </dt>
              <dd className="text-[var(--ink)]">
                sha-256 lockfile · breaking diff · 11 mcp tools
              </dd>
            </div>
          </dl>
        </div>

        {/* Right Column: Interactive Spec-to-Code Workbench */}
        <div className="lg:col-span-7">
          <div className="overflow-hidden rounded-[2px] border border-[var(--border-strong)] bg-[var(--code-bg)]">
            {/* Workbench Input Spec Strip */}
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--code-border)] bg-[var(--code-bar)] px-4 py-2.5">
              <div className="flex items-center gap-2 font-mono text-[11px] text-[#B5B0A6]">
                <span className="inline-block h-2 w-2 bg-[var(--accent)]" />
                <span className="font-semibold uppercase tracking-[0.06em] text-[#EBE8DF]">
                  INPUT
                </span>
                <span className="text-[#8E897E]">
                  petstore.openapi.yaml · GET /pet/&#123;petId&#125;, POST /pet
                </span>
              </div>
              <button
                type="button"
                onClick={() => setShowSpec((prev) => !prev)}
                className="inline-flex items-center gap-1 rounded-[2px] border border-[#3D3C36] bg-[#161614] px-2.5 py-1 font-mono text-[11px] font-medium uppercase tracking-[0.06em] text-[#D8D3C8] transition-colors hover:border-[#EBE8DF] hover:text-[#FDFCF9]"
              >
                <span>{showSpec ? "Hide Spec" : "Inspect Spec"}</span>
                {showSpec ? (
                  <FiChevronUp className="h-3 w-3" />
                ) : (
                  <FiChevronDown className="h-3 w-3" />
                )}
              </button>
            </div>

            {/* Optional Collapsible Source Spec */}
            {showSpec && (
              <div className="border-b border-[var(--code-border)] bg-[#11110F]">
                <CodeSurface
                  code={SOURCE_SPEC_YAML}
                  language="yaml"
                  filename="petstore.openapi.yaml"
                  maxHeightClass="max-h-56"
                  className="rounded-none border-0"
                />
              </div>
            )}

            {/* Output Target Tab Strip */}
            <div
              role="tablist"
              aria-label="Compiled output targets"
              className="flex overflow-x-auto border-b border-[var(--code-border)] bg-[var(--code-bar)]"
            >
              {WORKBENCH_TABS.map((tab) => {
                const isActive = tab.id === activeTab.id;
                return (
                  <button
                    key={tab.id}
                    role="tab"
                    type="button"
                    aria-selected={isActive}
                    onClick={() => setActiveTabId(tab.id)}
                    className={`shrink-0 border-r border-[var(--code-border)] px-3.5 py-2.5 font-mono text-xs transition-colors ${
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

            {/* Compiled Output Surface */}
            <CodeSurface
              code={activeTab.code}
              language={activeTab.language}
              filename={activeTab.outputPath}
              maxHeightClass="max-h-[380px]"
              className="rounded-none border-0"
            />

            {/* Workbench Bottom Status Bar */}
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--code-border)] bg-[var(--code-bar)] px-4 py-2 font-mono text-[11px] text-[#9E998E]">
              <span className="truncate">
                <span className="text-[var(--accent)]">$</span>{" "}
                {activeTab.command}
              </span>
              <span className="shrink-0 uppercase tracking-[0.06em] text-[#B5B0A6]">
                OUTPUT → {activeTab.outputPath}
              </span>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
