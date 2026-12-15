// Solid tokens are RGB channels, so Tailwind can apply an alpha to them;
// translucent tokens are complete colours. See src/styles/globals.css.
const solid = (name) => `rgb(var(${name}) / <alpha-value>)`;

/** @type {import('tailwindcss').Config} */
export default {
  darkMode: "class",
  content: ["./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        border: "var(--border)",
        input: "var(--input)",
        ring: solid("--ring"),
        background: solid("--background"),
        foreground: "var(--foreground)",
        sidebar: solid("--sidebar"),
        faint: "var(--faint)",
        hover: "var(--hover)",
        selected: "var(--selected)",
        overlay: "var(--overlay)",
        primary: {
          DEFAULT: solid("--primary"),
          foreground: solid("--primary-foreground"),
        },
        secondary: {
          DEFAULT: "var(--secondary)",
          foreground: "var(--secondary-foreground)",
        },
        muted: {
          DEFAULT: "var(--muted)",
          foreground: "var(--muted-foreground)",
        },
        accent: {
          DEFAULT: "var(--accent)",
          foreground: "var(--accent-foreground)",
        },
        destructive: {
          DEFAULT: solid("--destructive"),
          strong: solid("--destructive-strong"),
          foreground: solid("--destructive-foreground"),
        },
        card: {
          DEFAULT: solid("--card"),
          foreground: "var(--card-foreground)",
        },
        popover: {
          DEFAULT: solid("--popover"),
          foreground: "var(--popover-foreground)",
        },
        toast: {
          DEFAULT: solid("--toast"),
          foreground: solid("--toast-foreground"),
        },
      },
      // 4px rows and inputs, 6px buttons and cards, 8px dialogs.
      borderRadius: {
        lg: "calc(var(--radius) + 2px)",
        md: "var(--radius)",
        sm: "calc(var(--radius) - 2px)",
      },
      boxShadow: {
        float: "var(--shadow-float)",
      },
      fontFamily: {
        sans: ["var(--font-sans)"],
        mono: ["var(--font-mono)"],
      },
      keyframes: {
        "fade-in": {
          from: { opacity: "0" },
          to: { opacity: "1" },
        },
        "fade-out": {
          from: { opacity: "1" },
          to: { opacity: "0" },
        },
        // Dialog enter/exit. The centering `translate(-50%, -50%)` is baked in
        // so the scale animation never clobbers it.
        "dialog-in": {
          from: { opacity: "0", transform: "translate(-50%, -50%) scale(0.98)" },
          to: { opacity: "1", transform: "translate(-50%, -50%) scale(1)" },
        },
        "dialog-out": {
          from: { opacity: "1", transform: "translate(-50%, -50%) scale(1)" },
          to: { opacity: "0", transform: "translate(-50%, -50%) scale(0.98)" },
        },
        "slide-in-left": {
          from: { transform: "translateX(-100%)" },
          to: { transform: "translateX(0)" },
        },
        "slide-out-left": {
          from: { transform: "translateX(0)" },
          to: { transform: "translateX(-100%)" },
        },
        "pop-in": {
          from: { opacity: "0", transform: "scale(0.98)" },
          to: { opacity: "1", transform: "scale(1)" },
        },
        "toast-in": {
          from: { opacity: "0", transform: "translateY(8px)" },
          to: { opacity: "1", transform: "translateY(0)" },
        },
        shimmer: {
          "100%": { transform: "translateX(100%)" },
        },
      },
      animation: {
        "fade-in": "fade-in 150ms ease-out",
        "fade-out": "fade-out 120ms ease-in",
        "dialog-in": "dialog-in 160ms cubic-bezier(0.32, 0.72, 0, 1)",
        "dialog-out": "dialog-out 120ms ease-in",
        "slide-in-left": "slide-in-left 240ms cubic-bezier(0.32, 0.72, 0, 1)",
        "slide-out-left": "slide-out-left 200ms cubic-bezier(0.32, 0.72, 0, 1)",
        "pop-in": "pop-in 120ms ease-out",
        "toast-in": "toast-in 160ms ease-out",
        shimmer: "shimmer 1.6s linear infinite",
      },
    },
  },
  plugins: [
    // `touch:` styles a phone or tablet (a coarse primary pointer): rows and
    // icon buttons grow to finger size there (KG-18), the desktop is untouched.
    ({ addVariant }) => {
      addVariant("touch", "@media (pointer: coarse)");
    },
  ],
};
