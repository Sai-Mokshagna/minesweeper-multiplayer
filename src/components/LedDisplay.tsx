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

  return (
    <div
      aria-label={label}
      className={`relative inline-flex items-center justify-center px-2 py-1 rounded-sm font-mono font-black tracking-widest select-none tabular-nums text-2xl leading-none border-2 ${
        theme === "dark"
          ? "bg-[#111417] text-[#ff3b30] border-t-[#1a1e22] border-l-[#1a1e22] border-b-[#555e68] border-r-[#555e68] shadow-inner"
          : "bg-[#140808] text-[#ff2d20] border-t-[#7a7a7a] border-l-[#7a7a7a] border-b-[#ffffff] border-r-[#ffffff] shadow-inner"
      }`}
      style={{
        minWidth: "66px",
        textShadow: "0 0 8px rgba(255, 45, 32, 0.55)",
      }}
    >
      <span className="opacity-15 absolute inset-0 flex items-center justify-center pointer-events-none">
        888
      </span>
      <span className="relative z-10">{formatted}</span>
    </div>
  );
}
