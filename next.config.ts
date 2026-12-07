import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // CLAUDE.md describe el proyecto para Claude Code: Next no debe añadir ni tocar archivos de agentes.
  agentRules: false,
  logging: { incomingRequests: false },
  images: { unoptimized: true },
  // Los dos motores de la base de datos se cargan tal cual desde node_modules: PGlite trae su
  // propio Postgres en WebAssembly y no se puede empaquetar. El túnel de ngrok es un módulo
  // nativo y también se carga tal cual.
  serverExternalPackages: ["postgres", "@electric-sql/pglite", "@ngrok/ngrok"],
  // Las instrucciones de partida de cada sector (perfiles/*.md) se leen del disco con una ruta que se
  // calcula al ejecutar: sin esto, el rastreo de archivos de Vercel no las meta en la función y el
  // asistente se quedaría sin su plantilla de arranque.
  outputFileTracingIncludes: { "/**/*": ["./perfiles/**/*"] },
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
