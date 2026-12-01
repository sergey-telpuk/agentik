import { readFileSync } from "node:fs";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

const pkg = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8")) as { version: string };

/**
 * Public base path. `/` serves from a domain root; a GitHub Pages project
 * page needs `/<repo>/`. Set VITE_BASE at build time; a missing leading or
 * trailing slash is added so `agentik` and `/agentik` both work.
 */
export function normalizeBase(raw: string | undefined): string {
  const value = (raw ?? "").trim();
  if (value === "" || value === "/") return "/";
  return `/${value.replace(/^\/+|\/+$/g, "")}/`;
}

export default defineConfig({
  plugins: [react(), {
    name: "production-security-headers",
    apply: "build",
    transformIndexHtml() {
      return [{ tag: "meta", attrs: {
        "http-equiv": "Content-Security-Policy",
        content: "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self' wss:; worker-src 'self' blob:; base-uri 'none'; form-action 'none'; object-src 'none'",
      }, injectTo: "head-prepend" }, { tag: "meta", attrs: { name: "referrer", content: "no-referrer" }, injectTo: "head-prepend" }];
    },
  }],
  base: normalizeBase(process.env.VITE_BASE),
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version),
  },
  build: {
    target: "es2022",
    sourcemap: false,
  },
  test: {
    environment: "jsdom",
    include: ["src/**/*.test.ts", "src/**/*.test.tsx"],
  },
});
