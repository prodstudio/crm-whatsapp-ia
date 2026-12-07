import type { NombreClave } from "./api-tipos";

// Los nombres de las claves que el CRM guarda por su cuenta (en el archivo de claves en local, cifradas
// en la base de datos en Vercel). Un módulo aparte y sin dependencias: lo cargan claves.ts, entorno.ts
// y proxy.ts, y este último no debe arrastrar nada más.

/** Lo que un navegador puede guardar. El servidor guarda además las que genera o elige él. */
export const CLAVES_DESDE_EL_PANEL: readonly NombreClave[] = [
  "ANTHROPIC_API_KEY",
  "WHATSAPP_TOKEN",
  "META_APP_SECRET",
  "NGROK_AUTHTOKEN",
  "GEMINI_API_KEY",
  "GROQ_API_KEY",
  "OPENAI_API_KEY",
] as const;

/** Todos los nombres que se pueden escribir en el archivo de claves. Nada de puertos, URL ni BD_LOCAL (I22). */
export const NOMBRES_DE_CLAVES: readonly NombreClave[] = [
  ...CLAVES_DESDE_EL_PANEL,
  "WEBHOOK_VERIFY_TOKEN",
  "WHATSAPP_PHONE_NUMBER_ID",
  "WHATSAPP_BUSINESS_ACCOUNT_ID",
  "SESION_SECRETO",
  "CLAVE_PANEL_HASH",
  "CODIGO_ALTA",
] as const;

/** Lo único que necesita proxy.ts para decidir si hay sesión. */
export const NOMBRES_DE_SESION: readonly string[] = ["SESION_SECRETO", "CLAVE_PANEL_HASH"] as const;
