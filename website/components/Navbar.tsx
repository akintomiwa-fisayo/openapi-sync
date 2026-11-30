"use client";

import { useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { FiMenu, FiX, FiGithub, FiArrowUpRight } from "react-icons/fi";
import BrandMark from "./BrandMark";
import ThemeToggle from "./ThemeToggle";
import routes from "@/lib/routes";
import versionsData from "@/lib/changelog-data.json";

export default function Navbar() {
  const [isOpen, setIsOpen] = useState(false);
  const pathname = usePathname();

  const navLinks = [
    { href: "/#features", label: "Architecture" },
    { href: "/#contract-guard", label: "Contract CI" },
    { href: "/#installation", label: "Presets" },
    { href: "/#quick-start", label: "Quick Start" },
    { href: "/#examples", label: "Recipes" },
    { href: routes.changelog().url, label: "Changelog" },
  ];

  const isDocsActive = pathname === routes.docs().url;
  const isChangelogActive = pathname === routes.changelog().url;

  return (
    <header className="sticky top-0 z-50 h-14 border-b border-[var(--border-strong)] bg-[var(--bg)]">
      <div className="mx-auto flex h-full max-w-[1360px] items-center justify-between px-4 sm:px-6 lg:px-8">
        {/* Brand + Version Stamp */}
        <div className="flex items-center gap-3">
          <Link
            href="/"
            className="flex items-center gap-2.5 text-[var(--ink)] transition-colors hover:text-[var(--accent)]"
          >
            <BrandMark className="h-6 w-6" />
            <span className="font-mono text-sm font-semibold tracking-tight text-[var(--ink)]">
              openapi-sync
            </span>
          </Link>
          <Link
            href={routes.changelog().url}
            className="hidden rounded-[2px] border border-[var(--border)] bg-[var(--surface)] px-1.5 py-0.5 font-mono text-[11px] font-medium text-[var(--ink-muted)] transition-colors hover:border-[var(--accent)] hover:text-[var(--accent)] sm:inline-block"
          >
            v{versionsData[0].version}
          </Link>
        </div>

        {/* Desktop Nav Links */}
        <nav
          aria-label="Primary navigation"
          className="hidden items-center gap-6 lg:flex"
        >
          {navLinks.map((link) => {
            const isActive =
              link.href === routes.changelog().url && isChangelogActive;
            return (
              <Link
                key={link.href}
                href={link.href}
                className={`font-mono text-[11px] font-medium uppercase tracking-[0.08em] transition-colors hover:text-[var(--accent)] ${
                  isActive
                    ? "font-semibold text-[var(--accent)]"
                    : "text-[var(--ink-secondary)]"
                }`}
              >
                {link.label}
              </Link>
            );
          })}
        </nav>

        {/* Right Controls */}
        <div className="hidden items-center gap-2.5 lg:flex">
          <ThemeToggle />
          <a
            href="https://github.com/akintomiwa-fisayo/openapi-sync"
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex h-8 items-center gap-1.5 rounded-[2px] border border-[var(--border)] bg-[var(--surface)] px-2.5 font-mono text-[11px] font-medium uppercase tracking-[0.06em] text-[var(--ink)] transition-colors hover:border-[var(--ink)]"
          >
            <FiGithub className="h-3.5 w-3.5" />
            <span>GitHub</span>
            <FiArrowUpRight className="h-3 w-3 text-[var(--ink-muted)]" />
          </a>
          <Link
            href={routes.docs().url}
            className={`inline-flex h-8 items-center rounded-[2px] border px-3.5 font-mono text-[11px] font-semibold uppercase tracking-[0.08em] transition-colors ${
              isDocsActive
                ? "border-[var(--accent)] bg-[var(--accent)] text-[#FDFCF9]"
                : "border-[var(--ink)] bg-[var(--ink)] text-[var(--bg)] hover:border-[var(--accent)] hover:bg-[var(--accent)] hover:text-[#FDFCF9]"
            }`}
          >
            Docs →
          </Link>
        </div>

        {/* Mobile Controls */}
        <div className="flex items-center gap-2 lg:hidden">
          <ThemeToggle />
          <button
            type="button"
            onClick={() => setIsOpen(!isOpen)}
            aria-label={isOpen ? "Close menu" : "Open menu"}
            aria-expanded={isOpen}
            className="inline-flex h-8 w-8 items-center justify-center rounded-[2px] border border-[var(--border)] bg-[var(--surface)] text-[var(--ink)] hover:border-[var(--ink)]"
          >
            {isOpen ? (
              <FiX className="h-4 w-4" />
            ) : (
              <FiMenu className="h-4 w-4" />
            )}
          </button>
        </div>
      </div>

      {/* Mobile Drawer */}
      {isOpen && (
        <div className="border-b border-[var(--border-strong)] bg-[var(--surface)] px-4 py-4 lg:hidden">
          <div className="flex flex-col divide-y divide-[var(--border)]">
            {navLinks.map((link) => {
              const isActive =
                link.href === routes.changelog().url && isChangelogActive;
              return (
                <Link
                  key={link.href}
                  href={link.href}
                  onClick={() => setIsOpen(false)}
                  className={`py-2.5 font-mono text-xs font-medium uppercase tracking-[0.08em] hover:text-[var(--accent)] ${
                    isActive
                      ? "font-semibold text-[var(--accent)]"
                      : "text-[var(--ink-secondary)]"
                  }`}
                >
                  {link.label}
                </Link>
              );
            })}
            <Link
              href={routes.docs().url}
              onClick={() => setIsOpen(false)}
              className="py-2.5 font-mono text-xs font-semibold uppercase tracking-[0.08em] text-[var(--accent)]"
            >
              Documentation →
            </Link>
            <a
              href="https://github.com/akintomiwa-fisayo/openapi-sync"
              target="_blank"
              rel="noopener noreferrer"
              className="flex items-center gap-2 py-2.5 font-mono text-xs font-medium uppercase tracking-[0.08em] text-[var(--ink-secondary)] hover:text-[var(--ink)]"
            >
              <FiGithub className="h-4 w-4" />
              <span>GitHub Repository</span>
            </a>
          </div>
        </div>
      )}
    </header>
  );
}
