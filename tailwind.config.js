const withAlpha = (cssVar) => ({ opacityValue }) => {
  if (opacityValue === undefined) return `var(${cssVar})`;
  const parsed = Number(opacityValue);
  if (Number.isNaN(parsed) || parsed >= 1) return `var(${cssVar})`;
  const pct = Math.round(parsed * 10000) / 100;
  return `color-mix(in srgb, var(${cssVar}) ${pct}%, transparent)`;
};

/** @type {import('tailwindcss').Config} */
export default {
  content: ["./index.html", "./src/**/*.{js,ts,jsx,tsx}"],
  darkMode: "class",
  theme: {
    extend: {
      opacity: {
        12: "0.12",
      },
      colors: {
        app: {
          DEFAULT: withAlpha("--bg-app"),
          bg: withAlpha("--bg-app"),
          sidebar: withAlpha("--bg-sidebar"),
          header: withAlpha("--bg-header"),
          surface: withAlpha("--bg-surface"),
          elevated: withAlpha("--bg-elevated"),
          subtle: withAlpha("--bg-subtle"),
          hover: withAlpha("--bg-hover"),
          input: withAlpha("--bg-input"),
        },
        line: {
          subtle: withAlpha("--border-subtle"),
          DEFAULT: withAlpha("--border-default"),
          strong: withAlpha("--border-strong"),
        },
        ink: {
          DEFAULT: withAlpha("--text-primary"),
          secondary: withAlpha("--text-secondary"),
          muted: withAlpha("--text-muted"),
          inverted: withAlpha("--text-inverted"),
        },
        accent: {
          DEFAULT: "rgb(var(--accent-rgb) / <alpha-value>)",
          hover: "rgb(var(--accent-hover-rgb) / <alpha-value>)",
        },
        status: {
          success: "rgb(var(--status-success) / <alpha-value>)",
          warn: "rgb(var(--status-warn) / <alpha-value>)",
          danger: "rgb(var(--status-danger) / <alpha-value>)",
        },
      },
      boxShadow: {
        soft: "var(--shadow-soft)",
        card: "var(--shadow-card)",
        float: "var(--shadow-float)",
        glow: "0 8px 28px -6px rgb(var(--accent-rgb) / 0.42)",
      },
      fontFamily: {
        sans: [
          "Segoe UI Variable Text",
          "Segoe UI Variable Display",
          "Segoe UI",
          "Microsoft YaHei UI",
          "PingFang SC",
          "-apple-system",
          "BlinkMacSystemFont",
          "system-ui",
          "sans-serif",
        ],
      },
    },
  },
  plugins: [],
};
