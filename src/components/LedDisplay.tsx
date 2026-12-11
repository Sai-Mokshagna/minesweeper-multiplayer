"use client";

import React from "react";

interface LedDisplayProps {
  value: number;
  theme: "dark" | "light";
  label?: string;
}

export function LedDisplay({ value, theme, label }: LedDisplayProps) {
  const clamped = Math.max(-99, Math.min(999, Math.floor(value)));
  const formatted =
    clamped < 0
      ? `-${String(Math.abs(clamped)).padStart(2, "0")}`
      : String(clamped).padStart(3, "0");

  const ariaLabel = label ? `${label}: ${formatted}` : formatted;

  return (
    <div
      role="status"
      aria-label={ariaLabel}
      className={`relative inline-flex items-center justify-center px-2.5 py-1 rounded-sm font-mono font-black tracking-[0.14em] select-none tabular-nums text-2xl leading-none border-2 ${
        theme === "dark"
          ? "bg-[#0d1014] text-[#ff453a] border-t-[#14181d] border-l-[#14181d] border-b-[#4a535d] border-r-[#4a535d]"
          : "bg-[#120707] text-[#ff3326] border-t-[#6b6b6b] border-l-[#6b6b6b] border-b-[#ffffff] border-r-[#ffffff]"
      }`}
      style={{
        minWidth: "68px",
        boxShadow: "inset 0 1px 4px rgba(0, 0, 0, 0.85)",
        textShadow: "0 0 9px rgba(255, 59, 48, 0.65)",
      }}
    >
      <span
        aria-hidden="true"
        className="opacity-[0.14] absolute inset-0 flex items-center justify-center pointer-events-none"
      >
        888
      </span>
      <span className="relative z-10">{formatted}</span>
    </div>
  );
}
