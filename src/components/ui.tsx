import React from "react";

export const ACCENT_PRESETS = [
  { id: "#5b6cf9", name: "系统蓝", lightRgb: "0 122 255", darkRgb: "10 132 255", hex: "#007aff" },
  { id: "#8b5cf6", name: "宵樱幻紫", lightRgb: "139 92 246", darkRgb: "167 139 250", hex: "#8b5cf6" },
  { id: "#d97706", name: "月见流金", lightRgb: "217 119 6", darkRgb: "251 191 36", hex: "#f59e0b" },
  { id: "#0d9488", name: "青岚松绿", lightRgb: "13 148 136", darkRgb: "45 212 191", hex: "#14b8a6" },
  { id: "#e11d48", name: "绯月珊瑚", lightRgb: "225 29 72", darkRgb: "251 113 133", hex: "#f43f5e" },
];

export function applyThemeToDom(themePref: "dark" | "light" | "system", accentColor?: string) {
  const prefersDark =
    typeof window !== "undefined" &&
    window.matchMedia?.("(prefers-color-scheme: dark)").matches;
  const isDark = themePref === "dark" || (themePref === "system" && prefersDark);

  const root = document.documentElement;
  if (isDark) {
    root.classList.add("dark");
  } else {
    root.classList.remove("dark");
  }

  const preset =
    ACCENT_PRESETS.find((p) => p.id === accentColor || p.hex === accentColor) ||
    ACCENT_PRESETS[0];
  const rgb = isDark ? preset.darkRgb : preset.lightRgb;
  root.style.setProperty("--accent-rgb", rgb);
  root.style.setProperty("--accent-hover-rgb", rgb);
}

/* Smooth Libadwaita / Fluent Toggle Switch */
export const ToggleSwitch: React.FC<{
  checked: boolean;
  onChange: (next: boolean) => void;
  label?: React.ReactNode;
  description?: string;
}> = ({ checked, onChange, label, description }) => {
  const labelId = React.useId();
  const descriptionId = React.useId();
  return (
    <div className="flex items-center justify-between gap-4 group py-1">
      {(label || description) && (
        <div className="min-w-0">
          {label && (
            <div
              id={labelId}
              className="text-xs font-medium text-ink group-hover:text-accent transition-colors flex items-center gap-1.5"
            >
              {label}
            </div>
          )}
          {description && (
            <div id={descriptionId} className="text-[11px] text-ink-muted mt-0.5">
              {description}
            </div>
          )}
        </div>
      )}
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-labelledby={label ? labelId : undefined}
        aria-label={!label ? "切换选项" : undefined}
        aria-describedby={description ? descriptionId : undefined}
        onClick={() => onChange(!checked)}
        className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors duration-200 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent ${
          checked ? "bg-accent shadow-sm" : "bg-line-strong"
        }`}
      >
        <span
          className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow transition-transform duration-200 ${
            checked ? "translate-x-4" : "translate-x-1"
          }`}
        />
      </button>
    </div>
  );
};

/* Segmented Pill Tabs */
export function SegmentedTabs<T extends string>({
  options,
  value,
  onChange,
  size = "sm",
}: {
  options: { value: T; label: React.ReactNode }[];
  value: T;
  onChange: (val: T) => void;
  size?: "xs" | "sm";
}) {
  return (
    <div
      role="group"
      className="inline-flex items-center rounded-xl bg-app-subtle p-1 border border-line-subtle"
    >
      {options.map((opt) => {
        const active = opt.value === value;
        return (
          <button
            key={opt.value}
            type="button"
            onClick={() => onChange(opt.value)}
            aria-pressed={active}
            className={`${
              size === "xs" ? "px-2.5 py-1 text-xs" : "px-3.5 py-1.5 text-xs"
            } rounded-lg font-medium transition-all flex items-center gap-1.5 ${
              active
                ? "bg-app-elevated text-ink shadow-soft border border-line-subtle"
                : "text-ink-secondary hover:text-ink"
            }`}
          >
            {opt.label}
          </button>
        );
      })}
    </div>
  );
}
