import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  server: { host: true },
  // The app's own page only. Vite scans every HTML file under the root for
  // dependencies to pre-bundle, and the module-demo pages in public/ load
  // their players through import maps from a CDN, which it cannot resolve.
  optimizeDeps: { entries: ["index.html"] },
  plugins: [react()],
});
