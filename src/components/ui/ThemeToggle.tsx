"use client";

import React, { useEffect, useState } from "react";
import { Moon, Sun } from "lucide-react";

interface ThemeToggleProps {
  className?: string;
  compact?: boolean;
}

export function ThemeToggle({ className = "", compact = false }: ThemeToggleProps) {
  const [isDark, setIsDark] = useState(false);

  useEffect(() => {
    try {
      const saved = localStorage.getItem("veilx_theme");
      const activeDark = saved === "dark";
      setIsDark(activeDark);
      document.documentElement.classList.toggle("dark", activeDark);
    } catch {
      // ignore storage errors
    }
  }, []);

  const toggleTheme = () => {
    const next = !isDark;
    setIsDark(next);
    try {
      document.documentElement.classList.toggle("dark", next);
      localStorage.setItem("veilx_theme", next ? "dark" : "light");
    } catch {
      // ignore storage errors
    }
  };

  return (
    <button
      type="button"
      onClick={toggleTheme}
      title={isDark ? "Switch to Butter Light mode" : "Switch to Espresso Dark mode"}
      aria-label={isDark ? "Switch to light mode" : "Switch to dark mode"}
      className={`inline-flex items-center justify-center gap-1.5 rounded-xl transition-all cursor-pointer ${
        compact ? "p-2" : "px-2.5 py-1.5 text-xs font-semibold"
      } ${className}`}
    >
      {isDark ? (
        <>
          <Sun className="w-4 h-4 text-[#DECFA8]" />
          {!compact && <span>Light</span>}
        </>
      ) : (
        <>
          <Moon className="w-4 h-4" />
          {!compact && <span>Dark</span>}
        </>
      )}
    </button>
  );
}
