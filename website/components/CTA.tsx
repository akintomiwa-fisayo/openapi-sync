"use client";

import { useState } from "react";
import Link from "next/link";
import { FiCheck, FiCopy, FiArrowUpRight } from "react-icons/fi";
import routes from "@/lib/routes";

export default function CTA() {
  const [copied, setCopied] = useState(false);

  const handleCopy = () => {
    if (typeof navigator !== "undefined" && navigator.clipboard) {
      navigator.clipboard.writeText("npx openapi-sync init");
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    }
  };

  return (
    <section className="border-t-[3px] border-t-[var(--accent)] bg-[#141413] text-[#F5F3EE] dark:bg-[#181816]">
      <div className="mx-auto grid max-w-[1360px] grid-cols-1 items-center gap-10 px-4 py-16 sm:px-6 lg:grid-cols-12 lg:px-8 lg:py-20">
        {/* Left Copy */}
        <div className="lg:col-span-7">
          <div className="mb-3 font-mono text-xs font-semibold uppercase tracking-[0.12em] text-[var(--accent)]">
            06 / SHIP WITHOUT DRIFT
          </div>
          <h2 className="font-display text-3xl font-extrabold leading-[1.04] tracking-[-0.03em] text-[#FDFCF9] sm:text-4xl lg:text-[2.75rem]">
            Keep your specs, types, and clients locked together.
          </h2>
          <p className="mt-4 max-w-2xl text-base leading-relaxed text-[#B5B0A6]">
            Initialize a typed configuration in seconds, commit your snapshot
            lockfile, and let OpenAPI Sync guard every contract change across
            humans, CI pipelines, and MCP-enabled agents.
          </p>
        </div>

        {/* Right Actions */}
        <div className="flex flex-col gap-3.5 lg:col-span-5">
          <div className="flex items-center justify-between rounded-[2px] border border-[#3D3C36] bg-[#0C0C0B]">
            <div className="flex min-w-0 items-center gap-2.5 px-4 py-3 font-mono text-sm">
              <span className="select-none text-[var(--accent)]">$</span>
              <code className="truncate text-[#EBE8DF]">
                npx openapi-sync init
              </code>
            </div>
            <button
              type="button"
              onClick={handleCopy}
              className="flex shrink-0 items-center gap-1.5 border-l border-[#3D3C36] bg-[#1F1F1C] px-3.5 py-3 font-mono text-[11px] font-semibold uppercase tracking-[0.08em] text-[#EBE8DF] transition-colors hover:bg-[#EBE8DF] hover:text-[#141413]"
              aria-label="Copy npx openapi-sync init"
            >
              {copied ? (
                <>
                  <FiCheck className="h-3.5 w-3.5 text-[#8FD19E]" />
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

          <div className="flex flex-wrap gap-3">
            <Link
              href={routes.docs().url}
              className="inline-flex flex-1 items-center justify-center rounded-[2px] border border-[var(--accent)] bg-[var(--accent)] px-5 py-3 font-mono text-xs font-semibold uppercase tracking-[0.08em] text-[#FDFCF9] transition-colors hover:border-[var(--accent-hover)] hover:bg-[var(--accent-hover)]"
            >
              Read Documentation →
            </Link>
            <a
              href="https://github.com/akintomiwa-fisayo/openapi-sync"
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center justify-center gap-1.5 rounded-[2px] border border-[#52504A] bg-transparent px-5 py-3 font-mono text-xs font-semibold uppercase tracking-[0.08em] text-[#EBE8DF] transition-colors hover:border-[#EBE8DF] hover:bg-[#EBE8DF] hover:text-[#141413]"
            >
              <span>View on GitHub</span>
              <FiArrowUpRight className="h-3.5 w-3.5" />
            </a>
          </div>

          <a
            href="/llms.txt"
            className="inline-flex items-center gap-1 self-start font-mono text-[11px] text-[#9E998E] transition-colors hover:text-[#FDFCF9]"
          >
            <span>Agent discovery: /llms.txt</span>
            <FiArrowUpRight className="h-3 w-3" />
          </a>
        </div>
      </div>
    </section>
  );
}
