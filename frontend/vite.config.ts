import { defineConfig } from "vite";

export default defineConfig({
  server: {
    host: true, // reachable from your phone on the same Wi-Fi
    port: 5173,
    proxy: {
      "/api": "http://localhost:8000",
      "/ws": { target: "ws://localhost:8000", ws: true },
    },
  },
});
