interface ArchitecturePillar {
  index: string;
  category: string;
  title: string;
  description: string;
  specBar: string;
}

const PILLARS: ArchitecturePillar[] = [
  {
    index: "01.1",
    category: "CLIENTS",
    title: "Six Typed Client Generators",
    description:
      "Emit production-ready Fetch, Next.js App Router Fetch, Axios, TanStack React Query v5, SWR, and RTK Query clients. Includes extensible ApiClient subclassing, method-level generics, and per-endpoint returnType overrides.",
    specBar: "npx openapi-sync generate-client --type react-query",
  },
  {
    index: "01.2",
    category: "VALIDATION",
    title: "Runtime Schemas & Python Codegen",
    description:
      "Compile OpenAPI constraints into Zod, Yup, or Joi schemas for DTOs, queries, and parameters alongside TypeScript interfaces—or target Python @dataclass types and typed endpoint helpers.",
    specBar: 'validations: { library: "zod", generate: { dto: true, query: true } }',
  },
  {
    index: "01.3",
    category: "CI & LOCKFILES",
    title: "Spec Pinning, Snapshots & Diffing",
    description:
      "Lock canonical SHA-256 digests in .openapi-sync/lock.json and store deterministic snapshots. Gate pull requests with --frozen, build offline with --use-snapshot, and block breaking changes.",
    specBar: "npx openapi-sync diff --fail-on-breaking",
  },
  {
    index: "01.4",
    category: "MCP & AGENTS",
    title: "11-Tool MCP Server & Agent-Safe CLI",
    description:
      "Ship a standalone stdio MCP server (openapi-sync-mcp) plus non-blocking --json CLI commands with stable exit codes 0–3. Agents paginate endpoints and read exact types without blowing context windows.",
    specBar: "npx -y openapi-sync-mcp  |  npx openapi-sync read-type --json",
  },
  {
    index: "01.5",
    category: "PRESETS & LAYOUT",
    title: "10 Presets, Tag Splitting & Auth",
    description:
      "Start with zero-config framework presets or serialize them cleanly with --preserve. Organize multi-API workspaces by tag folders, deduplicate URLs with sharedPaths, and load Bearer, Basic, or API Key auth from env.",
    specBar: "npx openapi-sync --preset next-fetch --shared-paths --preserve",
  },
  {
    index: "01.6",
    category: "MAINTENANCE",
    title: "Doctor, Stale Purge & Custom Code",
    description:
      "Audit config syntax, spec reachability, lockfile alignment, and peer dependencies with doctor. Remove orphaned files safely via manifest-tracked purge --dry-run while keeping custom code markers intact.",
    specBar: "npx openapi-sync doctor  &&  npx openapi-sync purge --dry-run",
  },
];

export default function Features() {
  return (
    <section
      id="features"
      className="border-b border-[var(--border-strong)] bg-[var(--bg)] py-16 lg:py-24"
    >
      <div className="mx-auto max-w-[1360px] px-4 sm:px-6 lg:px-8">
        {/* Section Header */}
        <div className="mb-12 grid grid-cols-1 items-end gap-6 lg:grid-cols-12">
          <div className="lg:col-span-7">
            <div className="mb-3 font-mono text-xs font-semibold uppercase tracking-[0.12em] text-[var(--accent)]">
              01 / ARCHITECTURE
            </div>
            <h2 className="font-display text-3xl font-extrabold leading-[1.04] tracking-[-0.03em] text-[var(--ink)] sm:text-4xl lg:text-[2.75rem]">
              Built for real API lifecycles, not toy demos.
            </h2>
          </div>
          <p className="text-base leading-relaxed text-[var(--ink-secondary)] lg:col-span-5">
            Every generated module is deterministic, lint-clean, and inspectable
            in code review—from initial setup through multi-service CI gating.
          </p>
        </div>

        {/* 6-Cell Swiss Hairline Specification Matrix */}
        <div className="grid grid-cols-1 gap-px border border-[var(--border-strong)] bg-[var(--border)] md:grid-cols-2 lg:grid-cols-3">
          {PILLARS.map((pillar) => (
            <article
              key={pillar.index}
              className="flex flex-col justify-between bg-[var(--surface)]"
            >
              <div className="p-6 sm:p-7">
                <div className="mb-4 flex items-center justify-between border-b border-[var(--border)] pb-3 font-mono text-[11px] uppercase tracking-[0.1em]">
                  <span className="font-semibold text-[var(--accent)]">
                    {pillar.index}
                  </span>
                  <span className="text-[var(--ink-muted)]">
                    {pillar.category}
                  </span>
                </div>
                <h3 className="font-display text-xl font-bold tracking-[-0.02em] text-[var(--ink)]">
                  {pillar.title}
                </h3>
                <p className="mt-3 text-sm leading-relaxed text-[var(--ink-secondary)]">
                  {pillar.description}
                </p>
              </div>
              <div className="overflow-x-auto whitespace-nowrap border-t border-[var(--border)] bg-[var(--recessed)] px-6 py-3 font-mono text-[11px] text-[var(--ink-secondary)]">
                <code>{pillar.specBar}</code>
              </div>
            </article>
          ))}
        </div>
      </div>
    </section>
  );
}
