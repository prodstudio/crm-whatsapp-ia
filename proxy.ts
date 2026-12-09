import { NextResponse, type NextRequest } from "next/server";
import { decidirAcceso } from "@/lib/acceso";
import { hidratarEntorno } from "@/lib/entorno";
import { NOMBRES_DE_SESION } from "@/lib/nombres-claves";
import { verificarCookie } from "@/lib/sesion";

// Solo traduce la petición y el entorno para lib/acceso.ts, donde está toda la decisión, y su
// respuesta para Next. Sin config.matcher: un matcher que se salta rutas les quita la protección.

export async function proxy(request: NextRequest) {
  const dominio = process.env.CRM_DOMINIO?.trim().toLowerCase() || undefined;
  const cookie = dominio ? (request.cookies.get("crm_sesion")?.value ?? null) : null;
  // En Vercel la contraseña y el secreto de la sesión están en la base de datos, y este archivo se ejecuta
  // aparte de las rutas: aquí se leen solo esos dos (con caché), y solo si hay una cookie que comprobar.
  if (cookie && !request.nextUrl.pathname.startsWith("/_next/")) await hidratarEntorno({ solo: NOMBRES_DE_SESION });
  const decision = decidirAcceso(
    {
      ruta: request.nextUrl.pathname,
      consulta: request.nextUrl.search,
      metodo: request.method,
      host: request.headers.get("host"),
      reenviado: request.headers.get("x-forwarded-host"),
      sitio: request.headers.get("sec-fetch-site"),
      origen: request.headers.get("origin"),
      tipo: request.headers.get("content-type"),
      // En local no se lee nunca la sesión (I21).
      cookie,
    },
    {
      dominio,
      sesionValida: (cookie) => verificarCookie(cookie, Date.now()),
      // La web del negocio aún sin publicar: la portada y el formulario también piden la contraseña.
      webOculta: process.env.CRM_WEB_OCULTA === "1",
    },
  );
  if (decision.tipo === "pasa") return NextResponse.next();
  if (decision.tipo === "redirige") {
    // Next exige aquí una URL completa y la vuelve relativa al enviarla (mismo origen que request.url):
    // el navegador recibe «/entrar?volver=…» y la resuelve en su dominio, aunque detrás de Caddy
    // request.url diga 127.0.0.1.
    const destino = new URL(decision.a, request.url).toString();
    return new NextResponse(null, { status: 307, headers: { Location: destino, "Cache-Control": "no-store" } });
  }
  const headers = new Headers();
  if (decision.json) headers.set("Content-Type", "application/json");
  if (decision.status === 401) headers.set("Cache-Control", "no-store");
  return new NextResponse(decision.cuerpo, { status: decision.status, headers });
}
