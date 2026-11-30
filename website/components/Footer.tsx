import Link from "next/link";
import { FiGithub, FiArrowUpRight } from "react-icons/fi";
import BrandMark from "./BrandMark";
import routes from "@/lib/routes";
import versionsData from "@/lib/changelog-data.json";

export default function Footer() {
  return (
    <footer className="border-t border-[var(--border-strong)] bg-[var(--bg)] text-[var(--ink-secondary)]">
      <div className="mx-auto max-w-[1360px] px-4 py-12 sm:px-6 lg:px-8 lg:py-16">
        <div className="grid grid-cols-1 gap-10 md:grid-cols-12">
          {/* Brand Summary */}
          <div className="md:col-span-5">
            <div className="mb-4 flex items-center gap-2.5 text-[var(--ink)]">
              <BrandMark className="h-6 w-6" />
              <span className="font-mono text-sm font-semibold tracking-tight">
                openapi-sync
              </span>
              <span className="rounded-[2px] border border-[var(--border)] bg-[var(--surface)] px-1.5 py-0.5 font-mono text-[11px] text-[var(--ink-muted)]">
                v{versionsData[0].version}
              </span>
            </div>
            <p className="max-w-md text-sm leading-relaxed text-[var(--ink-secondary)]">
              Specification-driven codegen for OpenAPI 3.0, 3.1, and Swagger 2.0.
              Generates TypeScript types, six typed clients, runtime validators,
              Python dataclasses, deterministic SHA-256 lockfiles, and an
              11-tool MCP server.
            </p>
            <div className="mt-6 flex flex-wrap gap-2.5">
              <a
                href="https://github.com/akintomiwa-fisayo/openapi-sync"
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 rounded-[2px] border border-[var(--border-strong)] bg-[var(--surface)] px-3 py-1.5 font-mono text-[11px] font-medium uppercase tracking-[0.06em] text-[var(--ink)] transition-colors hover:bg-[var(--ink)] hover:text-[var(--bg)]"
              >
                <FiGithub className="h-3.5 w-3.5" />
                <span>GitHub</span>
              </a>
              <a
                href="https://github.com/sponsors/akintomiwa-fisayo"
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 rounded-[2px] border border-[var(--accent)] bg-[var(--accent)] px-3 py-1.5 font-mono text-[11px] font-semibold uppercase tracking-[0.06em] text-[#FDFCF9] transition-colors hover:bg-[var(--accent-hover)]"
              >
                <span>Sponsor</span>
                <FiArrowUpRight className="h-3.5 w-3.5" />
              </a>
            </div>
          </div>

          {/* Link Columns */}
          <div className="md:col-span-2 md:col-start-7">
            <h3 className="mb-4 font-mono text-[11px] font-semibold uppercase tracking-[0.12em] text-[var(--ink-muted)]">
              Overview
            </h3>
            <ul className="space-y-2.5 text-sm">
              <li>
                <Link
                  href="/#features"
                  className="transition-colors hover:text-[var(--accent)]"
                >
                  Architecture
                </Link>
              </li>
              <li>
                <Link
                  href="/#contract-guard"
                  className="transition-colors hover:text-[var(--accent)]"
                >
                  Contract CI &amp; MCP
                </Link>
              </li>
              <li>
                <Link
                  href="/#installation"
                  className="transition-colors hover:text-[var(--accent)]"
                >
                  Install &amp; Presets
                </Link>
              </li>
              <li>
                <Link
                  href="/#quick-start"
                  className="transition-colors hover:text-[var(--accent)]"
                >
                  Quick Start
                </Link>
              </li>
              <li>
                <Link
                  href="/#examples"
                  className="transition-colors hover:text-[var(--accent)]"
                >
                  Recipes
                </Link>
              </li>
            </ul>
          </div>

          <div className="md:col-span-2">
            <h3 className="mb-4 font-mono text-[11px] font-semibold uppercase tracking-[0.12em] text-[var(--ink-muted)]">
              Documentation
            </h3>
            <ul className="space-y-2.5 text-sm">
              <li>
                <Link
                  href={routes.docs().url}
                  className="transition-colors hover:text-[var(--accent)]"
                >
                  Reference Docs
                </Link>
              </li>
              <li>
                <Link
                  href={`${routes.docs().url}#presets`}
                  className="transition-colors hover:text-[var(--accent)]"
                >
                  Framework Presets
                </Link>
              </li>
              <li>
                <Link
                  href={`${routes.docs().url}#ci-pinning`}
                  className="transition-colors hover:text-[var(--accent)]"
                >
                  CI Spec Pinning
                </Link>
              </li>
              <li>
                <Link
                  href={`${routes.docs().url}#mcp-integration`}
                  className="transition-colors hover:text-[var(--accent)]"
                >
                  MCP Server Guide
                </Link>
              </li>
              <li>
                <a
                  href="/llms.txt"
                  className="font-mono text-xs transition-colors hover:text-[var(--accent)]"
                >
                  llms.txt ↗
                </a>
              </li>
            </ul>
          </div>

          <div className="md:col-span-2">
            <h3 className="mb-4 font-mono text-[11px] font-semibold uppercase tracking-[0.12em] text-[var(--ink-muted)]">
              Project
            </h3>
            <ul className="space-y-2.5 text-sm">
              <li>
                <Link
                  href={routes.changelog().url}
                  className="transition-colors hover:text-[var(--accent)]"
                >
                  Changelog
                </Link>
              </li>
              <li>
                <a
                  href="https://www.npmjs.com/package/openapi-sync"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="transition-colors hover:text-[var(--accent)]"
                >
                  npm: openapi-sync
                </a>
              </li>
              <li>
                <a
                  href="https://www.npmjs.com/package/openapi-sync-mcp"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="transition-colors hover:text-[var(--accent)]"
                >
                  npm: openapi-sync-mcp
                </a>
              </li>
              <li>
                <a
                  href="https://github.com/akintomiwa-fisayo/openapi-sync/issues"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="transition-colors hover:text-[var(--accent)]"
                >
                  Issue Tracker
                </a>
              </li>
            </ul>
          </div>
        </div>

        <div className="mt-12 flex flex-col items-start justify-between gap-3 border-t border-[var(--border)] pt-6 font-mono text-xs text-[var(--ink-muted)] sm:flex-row sm:items-center">
          <p>
            © {new Date().getFullYear()} OpenAPI Sync · ISC License · Built by
            P-Technologies
          </p>
          <span>RELEASE v{versionsData[0].version}</span>
        </div>
      </div>
    </footer>
  );
}
