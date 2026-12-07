// ¿Dónde viven las claves, las instrucciones del asistente y el buzón de entrada? En local, en archivos y
// en memoria (un proceso que no se apaga). En Vercel, cada petición puede caer en otra instancia sin
// disco: todo eso vive en la base de datos. Sin dependencias, para que lo cargue cualquiera.

/**
 * Vale CRM_ALMACEN=bd para forzarlo, CRM_ALMACEN=archivos para impedirlo y, sin nada, se activa solo en
 * Vercel (donde VERCEL=1). Las pruebas y el uso en local siguen exactamente igual que antes.
 */
export function almacenEnBd(env: Record<string, string | undefined> = process.env): boolean {
  const eleccion = env.CRM_ALMACEN?.trim().toLowerCase();
  if (eleccion === "bd") return true;
  if (eleccion === "archivos") return false;
  return env.VERCEL === "1";
}
