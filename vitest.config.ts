import path from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: { alias: { "@": path.resolve(__dirname) } },
  test: {
    env: { BD_LOCAL: "memoria" },
    include: ["lib/**/*.test.ts"],
    // Preparar la base de pruebas en memoria (PGlite) con el esquema completo tarda unos 2,5 s;
    // con todos los procesos en paralelo se pasaba de los 5 s y 10 s por defecto.
    testTimeout: 20_000,
    hookTimeout: 30_000,
  },
});
