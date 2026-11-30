import Link from "next/link";
import BrandMark from "@/components/BrandMark";
import routes from "@/lib/routes";

export default function NotFound() {
  return (
    <section className="flex min-h-[72vh] items-center bg-[var(--bg)] py-16">
      <div className="mx-auto w-full max-w-[820px] px-4 sm:px-6 lg:px-8">
        <div className="rounded-[2px] border border-[var(--border-strong)] bg-[var(--surface)] p-8 sm:p-12">
          <div className="mb-6 flex items-center gap-3">
            <BrandMark className="h-7 w-7" />
            <span className="font-mono text-xs font-semibold uppercase tracking-[0.12em] text-[var(--accent)]">
              404 // ROUTE NOT FOUND
            </span>
          </div>

          <h1 className="font-display text-3xl font-extrabold tracking-[-0.03em] text-[var(--ink)] sm:text-5xl">
            That specification path does not exist.
          </h1>
          <p className="mt-4 max-w-xl text-base leading-relaxed text-[var(--ink-secondary)]">
            The requested route is not defined on this site. Return to the
            overview, jump into the reference documentation, or inspect recent
            releases.
          </p>

          <div className="mt-8 flex flex-wrap gap-3 border-t border-[var(--border)] pt-6">
            <Link
              href="/"
              className="inline-flex items-center rounded-[2px] border border-[var(--accent)] bg-[var(--accent)] px-5 py-2.5 font-mono text-xs font-semibold uppercase tracking-[0.08em] text-[#FDFCF9] transition-colors hover:border-[var(--accent-hover)] hover:bg-[var(--accent-hover)]"
            >
              Back to Home →
            </Link>
            <Link
              href={routes.docs().url}
              className="inline-flex items-center rounded-[2px] border border-[var(--border-strong)] bg-[var(--bg)] px-5 py-2.5 font-mono text-xs font-semibold uppercase tracking-[0.08em] text-[var(--ink)] transition-colors hover:bg-[var(--ink)] hover:text-[var(--bg)]"
            >
              Documentation
            </Link>
            <Link
              href={routes.changelog().url}
              className="inline-flex items-center rounded-[2px] border border-[var(--border)] bg-[var(--surface)] px-5 py-2.5 font-mono text-xs font-semibold uppercase tracking-[0.08em] text-[var(--ink-secondary)] transition-colors hover:border-[var(--ink)] hover:text-[var(--ink)]"
            >
              Changelog
            </Link>
          </div>
        </div>
      </div>
    </section>
  );
}
