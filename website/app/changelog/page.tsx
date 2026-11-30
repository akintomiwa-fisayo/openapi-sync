import { FiArrowUpRight } from "react-icons/fi";
import versionsData from "../../lib/changelog-data.json";

export const metadata = {
  title: "Changelog - OpenAPI Sync",
  description: "Version history and release notes for OpenAPI Sync",
};

const versions = versionsData;

const typeStyles: Record<string, string> = {
  major:
    "border-[var(--accent)] bg-[var(--accent-tint)] text-[var(--accent)]",
  minor:
    "border-[var(--border-strong)] bg-[var(--ink)] text-[var(--bg)]",
  patch:
    "border-[var(--ok)] bg-[var(--ok-tint)] text-[var(--ok)]",
};

export default function ChangelogPage() {
  return (
    <div className="min-h-screen bg-[var(--bg)] py-14 lg:py-20">
      <div className="mx-auto max-w-[1100px] px-4 sm:px-6 lg:px-8">
        {/* Header */}
        <div className="mb-12">
          <div className="mb-3 font-mono text-xs font-semibold uppercase tracking-[0.12em] text-[var(--accent)]">
            00 / RELEASE LEDGER
          </div>
          <h1 className="font-display text-4xl font-extrabold tracking-[-0.03em] text-[var(--ink)] sm:text-5xl">
            Changelog
          </h1>
          <p className="mt-4 max-w-2xl text-base leading-relaxed text-[var(--ink-secondary)] sm:text-lg">
            Release history for <code className="font-mono text-sm">openapi-sync</code>.
            Follows{" "}
            <a
              href="https://semver.org/"
              target="_blank"
              rel="noopener noreferrer"
              className="font-medium text-[var(--accent)] underline-offset-4 hover:underline"
            >
              Semantic Versioning
            </a>
            .
          </p>
        </div>

        {/* Version List Ledger */}
        <div className="divide-y divide-[var(--border)] border-b border-t border-[var(--border-strong)] bg-[var(--surface)]">
          {versions.map((release, index) => (
            <article
              key={index}
              className="grid grid-cols-1 gap-6 px-5 py-7 sm:px-8 md:grid-cols-12"
            >
              {/* Left 3 Cols: Version, Date, Badge */}
              <div className="md:col-span-3">
                <div className="flex items-center gap-2.5">
                  <h2 className="font-mono text-xl font-bold text-[var(--ink)]">
                    v{release.version}
                  </h2>
                  <span
                    className={`rounded-[2px] border px-2 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-[0.08em] ${
                      typeStyles[release.type] || typeStyles.patch
                    }`}
                  >
                    {release.type}
                  </span>
                </div>
                <div className="mt-1.5 font-mono text-xs text-[var(--ink-muted)]">
                  {release.date}
                </div>
              </div>

              {/* Right 9 Cols: Changes */}
              <ul className="space-y-2.5 md:col-span-9">
                {release.changes.map((change, idx) => (
                  <li
                    key={idx}
                    className="flex items-start gap-3 text-sm leading-relaxed text-[var(--ink-secondary)]"
                  >
                    <span
                      aria-hidden="true"
                      className="mt-1.5 inline-block h-1.5 w-1.5 shrink-0 bg-[var(--accent)]"
                    />
                    <span>{change}</span>
                  </li>
                ))}
              </ul>
            </article>
          ))}
        </div>

        {/* Bottom Links Strip */}
        <div className="mt-10 flex flex-col justify-between gap-6 rounded-[2px] border border-[var(--border-strong)] bg-[var(--surface)] p-6 sm:flex-row sm:items-center sm:p-8">
          <div>
            <h3 className="font-display text-lg font-bold text-[var(--ink)]">
              Follow Upstream Releases
            </h3>
            <p className="mt-1 text-sm text-[var(--ink-secondary)]">
              Track commits, release tags, and npm publications directly.
            </p>
          </div>
          <div className="flex flex-wrap gap-3">
            <a
              href="https://github.com/akintomiwa-fisayo/openapi-sync"
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 rounded-[2px] border border-[var(--ink)] bg-[var(--ink)] px-4 py-2.5 font-mono text-xs font-semibold uppercase tracking-[0.06em] text-[var(--bg)] transition-colors hover:border-[var(--accent)] hover:bg-[var(--accent)] hover:text-[#FDFCF9]"
            >
              <span>View on GitHub</span>
              <FiArrowUpRight className="h-3.5 w-3.5" />
            </a>
            <a
              href="https://www.npmjs.com/package/openapi-sync"
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 rounded-[2px] border border-[var(--border-strong)] bg-[var(--surface)] px-4 py-2.5 font-mono text-xs font-semibold uppercase tracking-[0.06em] text-[var(--ink)] transition-colors hover:bg-[var(--ink)] hover:text-[var(--bg)]"
            >
              <span>NPM Package</span>
              <FiArrowUpRight className="h-3.5 w-3.5" />
            </a>
          </div>
        </div>
      </div>
    </div>
  );
}
