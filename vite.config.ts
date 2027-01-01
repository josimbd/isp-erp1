import { defineConfig, parseAst, type Plugin } from "vite";
import { cloudflare } from "@cloudflare/vite-plugin";
import { reactRouter } from "@react-router/dev/vite";

// The minifier drops code comments but keeps strings, so notes inside inline <style>
// text would reach the browser. Cut them from the build; the source keeps them.
const comment = /\/\*[\s\S]*?\*\//g;
const cssRule = /\{[^{}]*[\w-]\s*:[^{}]*\}/;
const inlineStyleComments: Plugin = {
  name: "inline-style-comments",
  apply: "build",
  transform(code, id) {
    if (!/\/app\/.+\.[jt]sx?(?:\?|$)/.test(id) || code.search(comment) < 0) return null;
    const texts: { start: number; end: number }[] = [];
    (function visit(node: unknown) {
      if (!node || typeof node !== "object") return;
      const { type, value, start, end } = node as { type?: string; value?: unknown; start: number; end: number };
      if (type === "TemplateLiteral" || (type === "Literal" && typeof value === "string")) texts.push({ start, end });
      else Object.values(node).forEach(visit);
    })(parseAst(code));
    let output = code;
    for (const { start, end } of texts.sort((a, b) => b.start - a.start)) {
      const text = code.slice(start, end), plain = text.replace(comment, "");
      if (plain !== text && cssRule.test(plain)) output = output.slice(0, start) + plain + output.slice(end);
    }
    return output === code ? null : { code: output, map: null };
  },
};

export default defineConfig(({ command }) => ({
  build: { minify: "esbuild", sourcemap: false },
  esbuild: command === "build" ? { pure: ["console.log", "console.debug"] } : undefined,
  environments: { ssr: { build: { minify: "esbuild", sourcemap: false } } },
  plugins: [
    cloudflare({
      ...(process.env.ERP_WRANGLER_CONFIG ? { configPath: process.env.ERP_WRANGLER_CONFIG } : {}),
      viteEnvironment: { name: "ssr" },
    }),
    reactRouter(),
    inlineStyleComments,
  ],
}));
