"use client";

import { useEffect, useMemo, useState } from "react";
import { FiMenu, FiX, FiChevronRight, FiSearch } from "react-icons/fi";
import Link from "next/link";

interface NavLink {
  id: string;
  label: string;
  subtext?: string;
}

interface NavSection {
  title: string;
  links: NavLink[];
}

const sections: NavSection[] = [
  {
    title: "Getting Started",
    links: [
      { id: "introduction", label: "Introduction" },
      { id: "installation", label: "Installation" },
      { id: "quick-start", label: "Quick Start" },
      { id: "presets", label: "Presets" },
    ],
  },
  {
    title: "Core Features",
    links: [
      { id: "basic-config", label: "Basic Configuration" },
      { id: "folder-splitting", label: "Folder Splitting" },
      { id: "validation-schemas", label: "Validation Schemas" },
      { id: "custom-code", label: "Custom Code Preservation" },
      { id: "endpoint-filtering", label: "Endpoint Filtering" },
      { id: "python-generation", label: "Python Codegen" },
    ],
  },
  {
    title: "Client Generation",
    links: [
      { id: "client-generation", label: "Overview" },
      {
        id: "client-fetch",
        label: "Fetch Client",
        subtext: "Native browser API",
      },
      {
        id: "client-axios",
        label: "Axios Client",
        subtext: "Extensible ApiClient",
      },
      {
        id: "client-react-query",
        label: "React Query",
        subtext: "TanStack Query v5 hooks",
      },
      {
        id: "client-swr",
        label: "SWR Hooks",
        subtext: "Vercel data fetching",
      },
      {
        id: "client-rtk-query",
        label: "RTK Query",
        subtext: "Redux Toolkit Query",
      },
      {
        id: "client-extensible",
        label: "ApiClient & Generics",
        subtext: "Subclassing & returnType",
      },
    ],
  },
  {
    title: "Usage & CLI",
    links: [
      { id: "cli-usage", label: "CLI Commands" },
      { id: "ci-pinning", label: "CI Pinning & Diff" },
      { id: "doctor", label: "Diagnostic Doctor" },
      { id: "purge", label: "Stale File Purge" },
      { id: "programmatic-usage", label: "Programmatic API" },
      { id: "mcp-integration", label: "AI Agent (MCP)" },
    ],
  },
  {
    title: "Resources",
    links: [
      { id: "error-codes", label: "Error Code Reference" },
      { id: "api-reference", label: "API Reference" },
      { id: "troubleshooting", label: "Troubleshooting" },
      { id: "changelog", label: "Changelog" },
    ],
  },
];

export default function DocsLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const [isSidebarOpen, setIsSidebarOpen] = useState(false);
  const [activeId, setActiveId] = useState<string>("introduction");
  const [query, setQuery] = useState("");

  const filteredSections = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return sections;
    return sections
      .map((sec) => ({
        ...sec,
        links: sec.links.filter(
          (l) =>
            l.label.toLowerCase().includes(q) ||
            (l.subtext && l.subtext.toLowerCase().includes(q)) ||
            sec.title.toLowerCase().includes(q)
        ),
      }))
      .filter((sec) => sec.links.length > 0);
  }, [query]);

  useEffect(() => {
    const ids = Array.from(
      new Set(sections.flatMap((s) => s.links.map((l) => l.id)))
    );
    const elements = ids
      .map((id) => document.getElementById(id))
      .filter((el): el is HTMLElement => el !== null);

    if (elements.length === 0) return;

    const observer = new IntersectionObserver(
      (entries) => {
        const visible = entries
          .filter((e) => e.isIntersecting)
          .sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top);
        if (visible.length > 0 && visible[0].target.id) {
          setActiveId(visible[0].target.id);
        }
      },
      { rootMargin: "-90px 0px -65% 0px", threshold: 0.01 }
    );

    elements.forEach((el) => observer.observe(el));
    return () => observer.disconnect();
  }, []);

  const scrollToSection = (id: string) => {
    setActiveId(id);
    const element = document.getElementById(id);
    if (element) {
      element.scrollIntoView({ behavior: "smooth" });
      setIsSidebarOpen(false);
    }
  };

  return (
    <div className="min-h-screen bg-[var(--bg)]">
      <div className="mx-auto max-w-[1360px] px-4 py-8 sm:px-6 lg:px-8">
        <div className="flex items-start gap-8">
          {/* Mobile Backdrop Scrim */}
          {isSidebarOpen && (
            <div
              onClick={() => setIsSidebarOpen(false)}
              aria-hidden="true"
              className="fixed inset-0 z-30 bg-[#141413]/50 lg:hidden"
            />
          )}

          {/* Mobile Sidebar Toggle */}
          <button
            type="button"
            onClick={() => setIsSidebarOpen(!isSidebarOpen)}
            aria-label={
              isSidebarOpen
                ? "Close documentation menu"
                : "Open documentation menu"
            }
            className="fixed bottom-4 right-4 z-50 rounded-[2px] border border-[var(--border-strong)] bg-[var(--ink)] p-3 text-[var(--bg)] lg:hidden"
          >
            {isSidebarOpen ? (
              <FiX className="h-5 w-5" />
            ) : (
              <FiMenu className="h-5 w-5" />
            )}
          </button>

          {/* Sidebar */}
          <aside
            className={`fixed top-16 z-40 h-[calc(100vh-4.5rem)] w-64 shrink-0 overflow-y-auto rounded-[2px] border border-[var(--border-strong)] bg-[var(--surface)] p-5 transition-all lg:sticky lg:top-20 ${
              isSidebarOpen ? "left-4" : "-left-full lg:left-0"
            }`}
          >
            {/* Instant Section Filter */}
            <div className="mb-5">
              <label htmlFor="docs-filter" className="sr-only">
                Filter documentation sections
              </label>
              <div className="relative flex items-center">
                <FiSearch className="pointer-events-none absolute left-2.5 h-3.5 w-3.5 text-[var(--ink-muted)]" />
                <input
                  id="docs-filter"
                  type="text"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Filter docs..."
                  className="w-full rounded-[2px] border border-[var(--border)] bg-[var(--bg)] py-1.5 pl-8 pr-7 font-mono text-xs text-[var(--ink)] placeholder:text-[var(--ink-muted)] focus:border-[var(--ink)] focus:outline-none"
                />
                {query && (
                  <button
                    type="button"
                    onClick={() => setQuery("")}
                    aria-label="Clear filter"
                    className="absolute right-2 text-[var(--ink-muted)] hover:text-[var(--ink)]"
                  >
                    <FiX className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            </div>

            <nav aria-label="Documentation sections" className="space-y-6">
              {filteredSections.length === 0 ? (
                <p className="font-mono text-xs text-[var(--ink-muted)]">
                  No matching section.
                </p>
              ) : (
                filteredSections.map((section, idx) => (
                  <div key={idx}>
                    <h3 className="mb-2.5 border-b border-[var(--border)] pb-1.5 font-mono text-[11px] font-semibold uppercase tracking-[0.1em] text-[var(--ink-muted)]">
                      {section.title}
                    </h3>
                    <ul className="space-y-0.5">
                      {section.links.map((link, linkIdx) => {
                        const isActive = activeId === link.id;
                        return (
                          <li key={`${link.id}-${linkIdx}`}>
                            <button
                              type="button"
                              onClick={() => scrollToSection(link.id)}
                              className={`group flex w-full items-start border-l-2 px-2.5 py-1.5 text-left transition-colors ${
                                isActive
                                  ? "border-l-[var(--accent)] bg-[var(--recessed)] text-[var(--ink)]"
                                  : "border-l-transparent text-[var(--ink-secondary)] hover:bg-[var(--bg)] hover:text-[var(--ink)]"
                              }`}
                            >
                              <FiChevronRight
                                className={`mr-1.5 mt-1 h-3 w-3 shrink-0 transition-opacity ${
                                  isActive
                                    ? "text-[var(--accent)] opacity-100"
                                    : "opacity-0 group-hover:opacity-100"
                                }`}
                              />
                              <div className="flex-1">
                                <div className="text-sm font-medium">
                                  {link.label}
                                </div>
                                {link.subtext && (
                                  <div className="mt-0.5 font-mono text-[11px] text-[var(--ink-muted)]">
                                    {link.subtext}
                                  </div>
                                )}
                              </div>
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                  </div>
                ))
              )}
            </nav>

            <div className="mt-8 flex items-center justify-between border-t border-[var(--border)] pt-5 font-mono text-xs">
              <Link
                href="/"
                className="font-semibold uppercase tracking-[0.06em] text-[var(--accent)] hover:underline"
              >
                ← Home
              </Link>
              <button
                type="button"
                onClick={() => window.scrollTo({ top: 0, behavior: "smooth" })}
                className="uppercase tracking-[0.06em] text-[var(--ink-muted)] hover:text-[var(--ink)]"
              >
                ↑ Top
              </button>
            </div>
          </aside>

          {/* Main Content */}
          <div className="min-w-0 flex-1 rounded-[2px] border border-[var(--border-strong)] bg-[var(--surface)] p-6 sm:p-8 lg:p-12">
            {children}
          </div>
        </div>
      </div>
    </div>
  );
}
