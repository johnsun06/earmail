import { defineConfig } from "vite";

export default defineConfig({
  base: "/earmail/",
  build: {
    outDir: "docs",
    emptyOutDir: true,
  },
});
