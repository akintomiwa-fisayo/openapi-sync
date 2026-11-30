import Link from "next/link";
import CodeSurface from "./CodeSurface";
import routes from "@/lib/routes";

const RUNBOOK_STEPS = [
  {
    number: "01",
    title: "Configure your APIs",
    description:
      "Declare your specification sources, framework preset, and optional version pin in openapi.sync.ts—or scaffold interactively with npx openapi-sync init.",
    note: "Supports .ts, .js, and .json configs, plus process.env credentials for protected specs.",
    filename: "openapi.sync.ts",
    language: "typescript",
    code: `import { defineConfig } from "openapi-sync";

export default defineConfig({
  preset: "react-query-zod",
  folder: "./src/api",
  api: {
    petstore: {
      url: "https://petstore3.swagger.io/api/v3/openapi.json",
      version: "1.0.27",
    },
  },
});`,
  },
  {
    number: "02",
    title: "Sync & Lock Snapshot",
    description:
      "Run the compiler to generate TypeScript types, endpoint definitions, Zod validation schemas, and client hooks while recording a canonical SHA-256 lockfile.",
    note: "Commit .openapi-sync/lock.json and .openapi-sync/snapshots/ so CI can enforce --frozen.",
    filename: "terminal",
    language: "bash",
    code: `$ npx openapi-sync

🔄 Syncing petstore...
✅ Successfully synced petstore
✅ petstore: 19 endpoints

🚀 Generating react-query client for 19 endpoint(s)...
✅ Generated axios client: ./src/api/petstore/clients.ts
✅ Generated React Query hooks: ./src/api/petstore/hooks.ts

✨ Client generation complete!`,
  },
  {
    number: "03",
    title: "Consume Types, Hooks & Schemas",
    description:
      "Import generated hooks, interfaces, and runtime validators directly into your application. Custom code inside protected markers survives every re-sync.",
    note: "Method-level generics allow return-type overrides at any call site.",
    filename: "src/components/PetCard.tsx",
    language: "typescript",
    code: `import { useGetPetById } from "@/api/petstore/hooks";
import { IaddPetDTOSchema } from "@/api/petstore/validations";
import type { IPet } from "@/api/petstore/types/shared";

export function PetCard({ petId }: { petId: number }) {
  const { data } = useGetPetById({ url: { petId } });

  const parseDraft = (input: unknown): IPet => {
    return IaddPetDTOSchema.parse(input);
  };

  return <span>{data?.name ?? "Loading..."}</span>;
}`,
  },
];

export default function QuickStart() {
  return (
    <section
      id="quick-start"
      className="border-b border-[var(--border-strong)] bg-[var(--surface)] py-16 lg:py-24"
    >
      <div className="mx-auto max-w-[1360px] px-4 sm:px-6 lg:px-8">
        {/* Section Header */}
        <div className="mb-12 grid grid-cols-1 items-end gap-6 lg:grid-cols-12">
          <div className="lg:col-span-7">
            <div className="mb-3 font-mono text-xs font-semibold uppercase tracking-[0.12em] text-[var(--accent)]">
              04 / QUICK START
            </div>
            <h2 className="font-display text-3xl font-extrabold leading-[1.04] tracking-[-0.03em] text-[var(--ink)] sm:text-4xl lg:text-[2.75rem]">
              Three commands from spec to typed code.
            </h2>
          </div>
          <p className="text-base leading-relaxed text-[var(--ink-secondary)] lg:col-span-5">
            No custom templates or AST boilerplate required. Configure once,
            lock the contract, and import typed hooks and validators.
          </p>
        </div>

        {/* Vertical Hairline-Ruled 3-Step Runbook */}
        <div className="divide-y divide-[var(--border)] border-b border-t border-[var(--border-strong)] bg-[var(--bg)]">
          {RUNBOOK_STEPS.map((step) => (
            <div
              key={step.number}
              className="grid grid-cols-1 gap-8 px-4 py-8 sm:px-6 lg:grid-cols-12 lg:gap-10 lg:px-8 lg:py-10"
            >
              <div className="flex flex-col justify-between lg:col-span-4">
                <div>
                  <div className="mb-3 flex items-center gap-3">
                    <span className="inline-flex h-7 w-9 items-center justify-center rounded-[2px] border border-[var(--accent)] bg-[var(--accent-tint)] font-mono text-xs font-bold text-[var(--accent)]">
                      {step.number}
                    </span>
                    <span className="font-mono text-[11px] uppercase tracking-[0.1em] text-[var(--ink-muted)]">
                      STEP {step.number}
                    </span>
                  </div>
                  <h3 className="font-display text-2xl font-bold tracking-[-0.02em] text-[var(--ink)]">
                    {step.title}
                  </h3>
                  <p className="mt-3 text-sm leading-relaxed text-[var(--ink-secondary)]">
                    {step.description}
                  </p>
                </div>
                <p className="mt-5 border-l-2 border-[var(--border-strong)] pl-3 font-mono text-xs leading-relaxed text-[var(--ink-muted)]">
                  {step.note}
                </p>
              </div>

              <div className="lg:col-span-8">
                <CodeSurface
                  code={step.code}
                  language={step.language}
                  filename={step.filename}
                />
              </div>
            </div>
          ))}
        </div>

        {/* Bottom 3-Column Hairline Navigation Bar */}
        <div className="mt-10 grid grid-cols-1 gap-px border border-[var(--border-strong)] bg-[var(--border)] md:grid-cols-3">
          <a
            href="#examples"
            className="group flex flex-col justify-between bg-[var(--surface)] p-6 transition-colors hover:bg-[var(--recessed)]"
          >
            <div>
              <div className="font-mono text-[11px] uppercase tracking-[0.1em] text-[var(--ink-muted)]">
                NEXT · RECIPES
              </div>
              <h3 className="mt-2 font-display text-lg font-bold text-[var(--ink)]">
                Explore Production Recipes
              </h3>
              <p className="mt-1.5 text-sm text-[var(--ink-secondary)]">
                Multi-API setups, Next.js Server Components, Axios subclassing,
                and CI diffing.
              </p>
            </div>
            <span className="mt-4 font-mono text-xs font-semibold text-[var(--accent)] group-hover:underline">
              Browse Recipes →
            </span>
          </a>

          <Link
            href={routes.docs().url}
            className="group flex flex-col justify-between bg-[var(--surface)] p-6 transition-colors hover:bg-[var(--recessed)]"
          >
            <div>
              <div className="font-mono text-[11px] uppercase tracking-[0.1em] text-[var(--ink-muted)]">
                NEXT · REFERENCE
              </div>
              <h3 className="mt-2 font-display text-lg font-bold text-[var(--ink)]">
                Read Full Documentation
              </h3>
              <p className="mt-1.5 text-sm text-[var(--ink-secondary)]">
                Complete CLI flags, config schema options, programmatic API, and
                error codes.
              </p>
            </div>
            <span className="mt-4 font-mono text-xs font-semibold text-[var(--accent)] group-hover:underline">
              Open Docs →
            </span>
          </Link>

          <a
            href="https://github.com/akintomiwa-fisayo/openapi-sync/issues"
            target="_blank"
            rel="noopener noreferrer"
            className="group flex flex-col justify-between bg-[var(--surface)] p-6 transition-colors hover:bg-[var(--recessed)]"
          >
            <div>
              <div className="font-mono text-[11px] uppercase tracking-[0.1em] text-[var(--ink-muted)]">
                NEXT · COMMUNITY
              </div>
              <h3 className="mt-2 font-display text-lg font-bold text-[var(--ink)]">
                Report Issues &amp; Edge Cases
              </h3>
              <p className="mt-1.5 text-sm text-[var(--ink-secondary)]">
                Share OpenAPI 3.1 edge cases, feature proposals, or integration
                questions on GitHub.
              </p>
            </div>
            <span className="mt-4 font-mono text-xs font-semibold text-[var(--accent)] group-hover:underline">
              GitHub Issues ↗
            </span>
          </a>
        </div>
      </div>
    </section>
  );
}
