"use client";

import { useMemo, useState } from "react";
import { FiCheck, FiCopy } from "react-icons/fi";
import { highlightCode, normalizeLanguage } from "@/lib/prism";

interface CodeSurfaceProps {
  code: string;
  language?: string;
  filename?: string;
  meta?: string;
  showLineNumbers?: boolean;
  maxHeightClass?: string;
  className?: string;
  hideHeader?: boolean;
}

export default function CodeSurface({
  code,
  language = "typescript",
  filename,
  meta,
  showLineNumbers = true,
  maxHeightClass = "",
  className = "",
  hideHeader = false,
}: CodeSurfaceProps) {
  const [copied, setCopied] = useState(false);

  const normalizedLanguage = normalizeLanguage(language);
  const highlighted = useMemo(
    () => highlightCode(code, normalizedLanguage),
    [code, normalizedLanguage]
  );

  const lineCount = useMemo(() => code.split("\n").length, [code]);

  const handleCopy = () => {
    if (typeof navigator !== "undefined" && navigator.clipboard) {
      navigator.clipboard.writeText(code);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    }
  };

  return (
    <div
      className={`overflow-hidden rounded-[2px] border border-[var(--code-border)] bg-[var(--code-bg)] ${className}`}
    >
      {!hideHeader && (
        <div className="flex items-center justify-between gap-3 border-b border-[var(--code-border)] bg-[var(--code-bar)] px-4 py-2">
          <div className="flex min-w-0 items-center gap-3 font-mono text-xs">
            <span className="truncate font-medium text-[#EBE8DF]">
              {filename || normalizedLanguage.toUpperCase()}
            </span>
            {meta && (
              <span className="hidden truncate text-[11px] text-[#8E897E] sm:inline">
                {meta}
              </span>
            )}
          </div>
          <div className="flex shrink-0 items-center gap-3">
            {filename && (
              <span className="hidden font-mono text-[11px] uppercase tracking-[0.08em] text-[#8E897E] sm:inline">
                {normalizedLanguage}
              </span>
            )}
            <button
              type="button"
              onClick={handleCopy}
              className="inline-flex items-center gap-1.5 rounded-[2px] border border-[#3D3C36] bg-[#161614] px-2.5 py-1 font-mono text-[11px] font-medium uppercase tracking-[0.06em] text-[#D8D3C8] transition-colors hover:border-[#EBE8DF] hover:text-[#FDFCF9]"
              aria-label="Copy code snippet"
            >
              {copied ? (
                <>
                  <FiCheck className="h-3 w-3 text-[#8FD19E]" />
                  <span className="text-[#8FD19E]">COPIED</span>
                </>
              ) : (
                <>
                  <FiCopy className="h-3 w-3" />
                  <span>COPY</span>
                </>
              )}
            </button>
          </div>
        </div>
      )}

      <div
        className={`code-prism overflow-auto font-mono text-[13px] leading-[1.65] ${maxHeightClass}`}
      >
        <div className="flex min-w-max py-4">
          {showLineNumbers && (
            <div
              aria-hidden="true"
              className="select-none border-r border-[#272622] px-3.5 text-right text-[#625E55]"
            >
              {Array.from({ length: lineCount }, (_, idx) => (
                <div key={idx}>{idx + 1}</div>
              ))}
            </div>
          )}
          <pre className="m-0 flex-1 bg-transparent px-4 py-0 font-mono text-[13px] leading-[1.65]">
            <code
              className={`language-${normalizedLanguage}`}
              dangerouslySetInnerHTML={{ __html: highlighted }}
            />
          </pre>
        </div>
      </div>
    </div>
  );
}
