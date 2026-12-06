"use client";

import { useState } from "react";
import Link from "next/link";
import CodeSurface from "./CodeSurface";
import routes from "@/lib/routes";
import versionsData from "@/lib/changelog-data.json";

interface Recipe {
  id: string;
  category: string;
  title: string;
  description: string;
  filename: string;
  language: string;
  code: string;
}

const RECIPES: Recipe[] = [
  {
    id: "init-modes",
    category: "Getting Started",
    title: "Interactive & Non-Interactive Init",
    description:
      "Run the interactive wizard locally or pass explicit flags for automated CI/agent provisioning.",
    filename: "terminal",
    language: "bash",
    code: `# Interactive setup wizard (TypeScript, JSON, or JS)
npx openapi-sync init

# Non-interactive setup for CI or AI agents (zero prompts)
npx openapi-sync init --no-interactive \\
  --api-name petstore \\
  --api-url https://petstore3.swagger.io/api/v3/openapi.json \\
  --output-folder ./src/api \\
  --preset react-query-zod \\
  --config-format typescript \\
  --json`,
  },
  {
    id: "zero-config-preserve",
    category: "Getting Started",
    title: "Zero-Config CLI with --preserve",
    description:
      "Sync immediately from CLI flags without a config file, then persist settings to disk with --preserve.",
    filename: "terminal",
    language: "bash",
    code: `# Sync without an existing config file and write openapi.sync.ts on success
npx openapi-sync \\
  --api-url https://petstore3.swagger.io/api/v3/openapi.json \\
  --preset react-query-zod \\
  --folder ./src/api \\
  --shared-paths \\
  --preserve

# Override disk config properties on-the-fly
npx openapi-sync --folder ./dist/api --validation-lib yup --no-docs`,
  },
  {
    id: "next-fetch",
    category: "Clients",
    title: "Next.js App Router (next-fetch)",
    description:
      "Generate Server-Component-friendly Fetch functions with Next.js cache and revalidate tag options.",
    filename: "app/pets/[id]/page.tsx",
    language: "typescript",
    code: `// Generate with: npx openapi-sync generate-client --type next-fetch
import { getPetById, setApiConfig } from "@/api/petstore/clients";

setApiConfig({
  baseURL: process.env.API_BASE_URL || "https://api.example.com",
});

export default async function PetPage({
  params,
}: {
  params: { id: string };
}) {
  const pet = await getPetById(
    { url: { petId: params.id } },
    {
      cache: "force-cache",
      next: { revalidate: 3600, tags: ["pets"] },
    }
  );

  return <h1>{pet.name}</h1>;
}`,
  },
  {
    id: "react-query",
    category: "Clients",
    title: "TanStack React Query v5 Hooks",
    description:
      "Generate typed query and mutation hooks synchronized with your validation and returnType settings.",
    filename: "src/components/PetDetails.tsx",
    language: "typescript",
    code: `import { useGetPetById, useAddPet } from "@/api/petstore/hooks";
import apiClient from "@/api/petstore/clients";

apiClient.updateConfig({
  baseURL: "https://api.example.com",
  headers: { Authorization: "Bearer token" },
});

export function PetDetails({ petId }: { petId: number }) {
  const { data, isLoading, error } = useGetPetById({
    url: { petId },
  });

  const addPet = useAddPet({
    onSuccess: () => console.log("Pet created"),
  });

  if (isLoading) return <div>Loading...</div>;
  if (error) return <div>Error: {error.message}</div>;

  return (
    <button onClick={() => addPet.mutate({ data: { name: "Fluffy", photoUrls: [] } })}>
      {data?.name}
    </button>
  );
}`,
  },
  {
    id: "apiclient-subclass",
    category: "Clients",
    title: "Extensible ApiClient & returnType",
    description:
      "Subclass the generated Axios ApiClient for custom interceptors and override endpoint return types globally or per call.",
    filename: "src/api/customClient.ts",
    language: "typescript",
    code: `import { ApiClient } from "./petstore/clients";
import type { IfindPetsByStatus200Response } from "./petstore/types";

export class CustomApiClient extends ApiClient {
  constructor() {
    super({ baseURL: "https://api.example.com" });
  }

  protected setupInterceptors(): void {
    super.setupInterceptors();
    this.client.interceptors.request.use((config) => {
      config.headers["X-Custom-Auth"] = "secret-token";
      return config;
    });
  }
}

export const customClient = new CustomApiClient();

// Method-level generic override at call site
const pets = await customClient.findPetsByStatus<
  IfindPetsByStatus200Response | undefined
>({ query: { status: ["available"] } });`,
  },
  {
    id: "swr-rtk",
    category: "Clients",
    title: "SWR & RTK Query Setup",
    description:
      "Generate Vercel SWR mutation/query hooks or Redux Toolkit Query slices with setupApiStore.",
    filename: "src/store/index.ts",
    language: "typescript",
    code: `// Generate SWR:       npx openapi-sync generate-client --type swr
// Generate RTK Query: npx openapi-sync generate-client --type rtk-query

import { configureStore } from "@reduxjs/toolkit";
import { setupApiStore } from "@/api/petstore/apis";

export const store = configureStore({
  reducer: setupApiStore.reducer,
  middleware: (getDefaultMiddleware) =>
    getDefaultMiddleware().concat(setupApiStore.middleware),
});`,
  },
  {
    id: "ci-pinning-diff",
    category: "CI & Pinning",
    title: "Spec Pinning & Breaking-Change CI",
    description:
      "Pin explicit spec versions or canonical SHA-256 digests and fail CI builds on drift or breaking changes.",
    filename: "openapi.sync.ts + CI",
    language: "typescript",
    code: `import { defineConfig } from "openapi-sync";

export default defineConfig({
  api: {
    petstore: {
      url: "https://petstore3.swagger.io/api/v3/openapi.json",
      version: "1.0.19",
      // sha256: "9f86d081884c7d659a2feaa0c55ad015...",
    },
  },
});

// CI pipeline gates:
// npx openapi-sync validate --frozen --json
// npx openapi-sync diff --fail-on-breaking
// npx openapi-sync --use-snapshot`,
  },
  {
    id: "zod-express",
    category: "Validation",
    title: "Zod Schemas & Express Middleware",
    description:
      "Validate request bodies and query parameters at runtime using schemas generated directly from OpenAPI constraints.",
    filename: "src/middleware/validate.ts",
    language: "typescript",
    code: `import type { Request, Response, NextFunction } from "express";
import { z } from "zod";
import { IaddPetDTOSchema } from "../api/petstore/validations";

export const validateBody =
  <T extends z.ZodTypeAny>(schema: T) =>
  (req: Request, res: Response, next: NextFunction) => {
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({
        error: "Validation failed",
        details: parsed.error.issues,
      });
    }
    req.body = parsed.data;
    next();
  };

// router.post("/pet", validateBody(IaddPetDTOSchema), createPetHandler);`,
  },
  {
    id: "mcp-config",
    category: "MCP & Agents",
    title: "MCP Host Config & Tool Workflow",
    description:
      "Connect Cursor, Claude Desktop, Windsurf, Zed, or Antigravity via stdio without pasting large OpenAPI files into context.",
    filename: ".cursor/mcp.json",
    language: "json",
    code: `{
  "mcpServers": {
    "openapi-sync": {
      "command": "npx",
      "args": ["-y", "openapi-sync-mcp"],
      "cwd": "\${workspaceFolder}"
    }
  }
}

// 11 exposed MCP tools:
// openapi_sync_read_config, openapi_sync_init, openapi_sync_doctor,
// openapi_sync_validate, openapi_sync_diff, openapi_sync_list_endpoints,
// openapi_sync_get_endpoint_details, openapi_sync_read_generated_type,
// openapi_sync_sync, openapi_sync_generate_client, openapi_sync_purge`,
  },
  {
    id: "agent-cli-json",
    category: "MCP & Agents",
    title: "Agent-Safe --json Discovery",
    description:
      "Paginate endpoints, inspect deep schemas, and read exact generated TypeScript blocks as pure JSON stdout.",
    filename: "terminal",
    language: "bash",
    code: `# Paginated endpoint listing (side-effect free)
npx openapi-sync list-endpoints --api petstore --path-contains pet --limit 5 --json

# 4-tier fuzzy lookup for a single endpoint
npx openapi-sync get-endpoint --api petstore --operation-id getPetById --json

# Extract exact generated TypeScript type block
npx openapi-sync read-type --api petstore --type-name Pet --json

# Diagnostic check + dry-run stale file audit
npx openapi-sync doctor --json
npx openapi-sync purge --dry-run --json`,
  },
  {
    id: "folder-split-shared-paths",
    category: "Layout & Auth",
    title: "Tag Folder Splitting & sharedPaths",
    description:
      "Organize large APIs into tag subdirectories and deduplicate common URL path segments cleanly.",
    filename: "openapi.sync.ts",
    language: "typescript",
    code: `import { defineConfig } from "openapi-sync";

export default defineConfig({
  folder: "./src/api",
  api: {
    users: "https://users.example.com/openapi.json",
    billing: "https://billing.example.com/openapi.json",
  },
  folderSplit: { byTags: true },
  endpoints: {
    sharedPaths: true,
    exclude: { tags: ["deprecated", "internal"] },
    doc: { showCurl: true },
  },
  clientGeneration: {
    enabled: true,
    type: "react-query",
    outputDir: {
      users: "./src/api/users/client",
      billing: "./src/api/billing/client",
    },
  },
});`,
  },
  {
    id: "protected-auth-object-endpoints",
    category: "Layout & Auth",
    title: "Protected Specs & Object Endpoints",
    description:
      "Fetch authenticated specs with Bearer, Basic, or API Key auth and export endpoint metadata objects.",
    filename: "openapi.sync.ts",
    language: "typescript",
    code: `import { defineConfig } from "openapi-sync";

export default defineConfig({
  folder: "./src/api",
  api: {
    billingApi: {
      url: "https://api.example.com/billing/openapi.json",
      auth: {
        type: "bearer",
        token: process.env.BILLING_API_TOKEN!,
      },
    },
    analyticsApi: {
      url: "https://analytics.example.com/openapi.json",
      auth: {
        type: "apiKey",
        in: "header",
        name: "X-API-Key",
        value: process.env.ANALYTICS_KEY!,
      },
    },
  },
  endpoints: {
    value: { type: "object", includeServer: true },
  },
});`,
  },
  {
    id: "custom-code-markers",
    category: "Layout & Auth",
    title: "Preserving Custom Code Sections",
    description:
      "Keep custom helper functions, interceptors, or middleware across regenerations with protected markers.",
    filename: "src/api/petstore/endpoints.ts",
    language: "typescript",
    code: `export const getPetById = (petId: string) => \`/pet/\${petId}\`;

// 🔒 CUSTOM CODE START
// Add your custom helpers below; preserved cleanly on every re-sync
export const legacyGetPet = (id: string) => \`/api/v1/pet/\${id}\`;

export const buildPetUrl = (petId: string, includePhotos: boolean) => {
  const base = getPetById(petId);
  return includePhotos ? \`\${base}?include=photos\` : base;
};
// 🔒 CUSTOM CODE END`,
  },
  {
    id: "python-and-sdk",
    category: "Python & SDK",
    title: "Python Dataclasses & Node.js SDK",
    description:
      "Target Python @dataclass models or orchestrate validation, diffing, and client codegen from Node.js.",
    filename: "scripts/sync-api.ts",
    language: "typescript",
    code: `import {
  ValidateConfig,
  Doctor,
  DiffSpecs,
  Init,
  GenerateClient,
  Purge,
} from "openapi-sync";

const health = await Doctor({ silent: true });
if (!health.healthy) throw new Error("Doctor check failed");

const validation = await ValidateConfig({ frozen: true, silent: true });
if (!validation.valid) {
  const diff = await DiffSpecs({ silent: true });
  console.log("Contract drift:", diff);
}

await Init({ silent: true });
await GenerateClient({ type: "react-query", silent: true });
await Purge({ yes: true, silent: true });`,
  },
];

export default function Examples() {
  const categories = [
    "All",
    ...Array.from(new Set(RECIPES.map((r) => r.category))),
  ];

  const [activeCategory, setActiveCategory] = useState("All");
  const [selectedId, setSelectedId] = useState(RECIPES[0].id);

  const visibleRecipes =
    activeCategory === "All"
      ? RECIPES
      : RECIPES.filter((r) => r.category === activeCategory);

  const activeRecipe =
    visibleRecipes.find((r) => r.id === selectedId) || visibleRecipes[0];

  const handleCategoryChange = (category: string) => {
    setActiveCategory(category);
    const nextList =
      category === "All"
        ? RECIPES
        : RECIPES.filter((r) => r.category === category);
    if (nextList.length > 0) {
      setSelectedId(nextList[0].id);
    }
  };

  return (
    <section
      id="examples"
      className="border-b border-[var(--border-strong)] bg-[var(--bg)] py-16 lg:py-24"
    >
      <div className="mx-auto max-w-[1360px] px-4 sm:px-6 lg:px-8">
        {/* Section Header */}
        <div className="mb-10 grid grid-cols-1 items-end gap-6 lg:grid-cols-12">
          <div className="lg:col-span-7">
            <div className="mb-3 font-mono text-xs font-semibold uppercase tracking-[0.12em] text-[var(--accent)]">
              05 / RECIPES
            </div>
            <h2 className="font-display text-3xl font-extrabold leading-[1.04] tracking-[-0.03em] text-[var(--ink)] sm:text-4xl lg:text-[2.75rem]">
              Production configurations &amp; client recipes.
            </h2>
          </div>
          <div className="flex flex-col items-start gap-2 lg:col-span-5 lg:items-end">
            <p className="text-base leading-relaxed text-[var(--ink-secondary)] lg:text-right">
              Inspect real v{versionsData[0].version} recipes for every client generator, CI lockfile
              workflow, and MCP integration.
            </p>
            <Link
              href={routes.docs().url}
              className="font-mono text-xs font-semibold uppercase tracking-[0.08em] text-[var(--accent)] hover:underline"
            >
              View Full Reference Docs →
            </Link>
          </div>
        </div>

        {/* Sharp Category Filter Bar */}
        <div
          className="mb-6 flex flex-wrap gap-1.5"
          role="tablist"
          aria-label="Recipe categories"
        >
          {categories.map((category) => {
            const isActive = category === activeCategory;
            return (
              <button
                key={category}
                role="tab"
                type="button"
                aria-selected={isActive}
                onClick={() => handleCategoryChange(category)}
                className={`rounded-[2px] border px-3 py-1.5 font-mono text-[11px] font-semibold uppercase tracking-[0.06em] transition-colors ${
                  isActive
                    ? "border-[var(--ink)] bg-[var(--ink)] text-[var(--bg)]"
                    : "border-[var(--border)] bg-[var(--surface)] text-[var(--ink-secondary)] hover:border-[var(--ink)] hover:text-[var(--ink)]"
                }`}
              >
                {category}
              </button>
            );
          })}
        </div>

        {/* Master-Detail Split Workbench */}
        <div className="grid grid-cols-1 overflow-hidden rounded-[2px] border border-[var(--border-strong)] bg-[var(--surface)] lg:grid-cols-12">
          {/* Left 4 Cols: Selectable Recipe Index */}
          <div
            className="max-h-[540px] divide-y divide-[var(--border)] overflow-y-auto border-b border-[var(--border)] lg:col-span-4 lg:border-b-0 lg:border-r"
            role="listbox"
            aria-label="Recipes"
          >
            {visibleRecipes.map((recipe) => {
              const isSelected = recipe.id === activeRecipe.id;
              return (
                <button
                  key={recipe.id}
                  type="button"
                  role="option"
                  aria-selected={isSelected}
                  onClick={() => setSelectedId(recipe.id)}
                  className={`block w-full px-4 py-3.5 text-left transition-colors ${
                    isSelected
                      ? "border-l-[3px] border-l-[var(--accent)] bg-[var(--recessed)]"
                      : "border-l-[3px] border-l-transparent hover:bg-[var(--bg)]"
                  }`}
                >
                  <div className="font-mono text-[10px] font-semibold uppercase tracking-[0.1em] text-[var(--accent)]">
                    {recipe.category}
                  </div>
                  <div className="mt-1 font-display text-sm font-bold text-[var(--ink)]">
                    {recipe.title}
                  </div>
                  <p className="mt-1 line-clamp-2 text-xs leading-relaxed text-[var(--ink-muted)]">
                    {recipe.description}
                  </p>
                </button>
              );
            })}
          </div>

          {/* Right 8 Cols: Active Recipe Code Surface */}
          <div className="flex flex-col bg-[var(--code-bg)] lg:col-span-8">
            <div className="border-b border-[var(--code-border)] bg-[var(--code-bar)] px-5 py-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="font-display text-lg font-bold text-[#FDFCF9]">
                  {activeRecipe.title}
                </h3>
                <span className="rounded-[2px] border border-[#3D3C36] px-2 py-0.5 font-mono text-[10px] uppercase tracking-[0.08em] text-[#B5B0A6]">
                  {activeRecipe.category}
                </span>
              </div>
              <p className="mt-1.5 text-sm text-[#B5B0A6]">
                {activeRecipe.description}
              </p>
            </div>

            <CodeSurface
              code={activeRecipe.code}
              language={activeRecipe.language}
              filename={activeRecipe.filename}
              maxHeightClass="max-h-[450px]"
              className="flex-1 rounded-none border-0"
            />
          </div>
        </div>
      </div>
    </section>
  );
}
