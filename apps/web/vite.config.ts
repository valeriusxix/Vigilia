import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react()],
  server: { port: 5173 },
  build: {
    target: "es2022",
    rollupOptions: {
      output: {
        // three and R3F load behind the poster, in their own chunk (AGENT.md 7.7).
        manualChunks(id) {
          // Vite's preload helper must sit in a chunk the first page already loads.
          if (id.includes("vite/preload-helper") || id.includes("commonjsHelpers")) return "react";
          // React lives in its own chunk, or rollup would fold it into scene3d and drag three into the first paint.
          if (/node_modules\/(\.pnpm\/[^/]+\/node_modules\/)?(react|react-dom|scheduler|react-router|zustand|use-sync-external-store)\//.test(id)) return "react";
          if (/node_modules\/(\.pnpm\/[^/]+\/node_modules\/)?(three|@react-three|three-stdlib|maath|camera-controls)\//.test(id)) return "scene3d";
          if (/node_modules\/(\.pnpm\/[^/]+\/node_modules\/)?(@x402|viem|ox|@noble|@scure|abitype)\//.test(id)) return "wallet";
          return undefined;
        },
      },
    },
  },
});
