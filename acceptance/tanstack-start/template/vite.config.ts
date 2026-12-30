import { cloudflare } from "@cloudflare/vite-plugin";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const targetConfigPath = process.env.MIZAN_ACCEPTANCE_WRANGLER_CONFIG;

export default defineConfig({
  plugins: [cloudflare({
    ...(targetConfigPath ? { configPath: targetConfigPath } : {}),
    viteEnvironment: { name: "ssr" },
  }), tanstackStart(), react()],
});
