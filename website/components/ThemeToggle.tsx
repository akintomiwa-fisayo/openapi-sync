"use client";

import { useEffect, useState } from "react";
import { useTheme } from "next-themes";
import { FiSun, FiMoon, FiMonitor } from "react-icons/fi";

export default function ThemeToggle() {
  const [mounted, setMounted] = useState(false);
  const { theme, setTheme } = useTheme();

  useEffect(() => {
    setMounted(true);
  }, []);

  if (!mounted) {
    return (
      <div
        aria-hidden="true"
        className="h-8 w-[74px] rounded-[2px] border border-[var(--border)] bg-[var(--surface)]"
      />
    );
  }

  const cycleTheme = () => {
    if (theme === "light") {
      setTheme("dark");
    } else if (theme === "dark") {
      setTheme("system");
    } else {
      setTheme("light");
    }
  };

  const getIcon = () => {
    if (theme === "light") {
      return <FiSun className="h-3.5 w-3.5 text-[var(--ink)]" />;
    }
    if (theme === "dark") {
      return <FiMoon className="h-3.5 w-3.5 text-[var(--ink)]" />;
    }
    return <FiMonitor className="h-3.5 w-3.5 text-[var(--ink)]" />;
  };

  const getLabel = () => {
    if (theme === "light") return "LIGHT";
    if (theme === "dark") return "DARK";
    return "SYS";
  };

  return (
    <button
      type="button"
      onClick={cycleTheme}
      className="inline-flex h-8 items-center gap-1.5 rounded-[2px] border border-[var(--border)] bg-[var(--surface)] px-2.5 font-mono text-[11px] font-medium tracking-[0.06em] text-[var(--ink)] transition-colors hover:border-[var(--ink)]"
      title={`Theme: ${getLabel()}. Click to cycle Light / Dark / System.`}
      aria-label={`Switch theme (current: ${getLabel()})`}
    >
      {getIcon()}
      <span>{getLabel()}</span>
    </button>
  );
}
