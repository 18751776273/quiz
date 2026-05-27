import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

const katexWoff2Only = () => ({
  name: "katex-woff2-only",
  enforce: "pre",
  transform(code, id) {
    if (!id.includes("katex") || !id.endsWith(".css")) return null;

    return {
      code: code.replace(
        /src:url\(([^)]+\.woff2)\) format\("woff2"\),url\([^)]+\.woff\) format\("woff"\),url\([^)]+\.ttf\) format\("truetype"\)/g,
        'src:url($1) format("woff2")',
      ),
      map: null,
    };
  },
});

export default defineConfig({
  base: "/",
  plugins: [katexWoff2Only(), react(), tailwindcss()],
  build: {
    assetsInlineLimit: 30 * 1024,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (!id.includes("node_modules")) return;
          if (id.includes("react-markdown") || id.includes("remark-")) {
            return "markdown-vendor";
          }
          if (id.includes("pocketbase")) {
            return "pocketbase-vendor";
          }
          if (id.includes("react") || id.includes("scheduler")) {
            return "react-vendor";
          }
          return "vendor";
        },
      },
    },
  },
});
