/** @type {import('tailwindcss').Config} */
export default {
  content: ["./index.html", "./src/**/*.{js,ts,jsx,tsx}"],
  darkMode: "class",
  theme: {
    extend: {
      colors: {
        tsukimi: {
          bg: "#0f1117",
          surface: "#171a23",
          card: "#1e2230",
          hover: "#262b3d",
          border: "#2a3042",
          accent: "#7aa2f7",
          moon: "#e0af68",
        },
      },
      fontFamily: {
        sans: [
          "Segoe UI Variable Display",
          "Segoe UI",
          "PingFang SC",
          "Microsoft YaHei UI",
          "system-ui",
          "sans-serif",
        ],
      },
    },
  },
  plugins: [],
};
