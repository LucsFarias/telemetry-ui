import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// Dev: Vite serves the UI on :5173 and proxies API + SSE to the Node backend on
// :8080, so the browser talks same-origin (no CORS) and SSE streams through.
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    host: true, // reachable from phones on the LAN (/drive)
    proxy: {
      "/api": "http://localhost:8080",
      "/stream": {
        target: "http://localhost:8080",
        changeOrigin: true,
      },
    },
  },
});
