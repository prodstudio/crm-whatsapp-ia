import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// En Vercel las claves viven en la base de datos y cada ruta las copia a process.env al empezar
// (lib/entorno.ts). Una ruta o página nueva que se olvide de hacerlo funciona en local y falla solo allí,
// y sin ruido: «Faltan las claves», un 403 del webhook. Esta prueba lo impide.

const RAIZ = path.resolve(__dirname, "..");

function archivos(carpeta: string, acumulado: string[] = []): string[] {
  for (const nombre of readdirSync(carpeta)) {
    const ruta = path.join(carpeta, nombre);
    if (statSync(ruta).isDirectory()) archivos(ruta, acumulado);
    else if (nombre === "route.ts" || nombre === "page.tsx") acumulado.push(ruta);
  }
  return acumulado;
}

/** Los que solo reexportan lo de otro archivo (y por tanto lo heredan). */
const esReexportacion = (texto: string) => /export \{[^}]*\} from "@\//.test(texto) && !/export (async )?function/.test(texto);

describe("hidratarEntorno en cada ruta y página", () => {
  const lista = archivos(path.join(RAIZ, "app"));

  it("hay rutas que comprobar", () => {
    expect(lista.length).toBeGreaterThan(30);
  });

  for (const ruta of lista) {
    const rel = path.relative(RAIZ, ruta);
    it(rel, () => {
      const texto = readFileSync(ruta, "utf8");
      if (esReexportacion(texto)) return;
      // Todo manejador (GET, POST…) la llama antes que nada; las páginas, tras `connection()`.
      const manejadores = [...texto.matchAll(/export async function (GET|POST|PUT|PATCH|DELETE)\b/g)].length;
      const llamadas = [...texto.matchAll(/await hidratarEntorno\(/g)].length;
      if (rel.endsWith("page.tsx")) {
        // /entrar no usa connection(): es force-dynamic y la llama de todos modos.
        expect(llamadas, `${rel} no llama a hidratarEntorno`).toBeGreaterThanOrEqual(1);
      } else {
        expect(llamadas, `${rel}: ${manejadores} manejador(es) y ${llamadas} llamada(s) a hidratarEntorno`).toBeGreaterThanOrEqual(manejadores);
      }
    });
  }

  it("proxy.ts lee la sesión de la base de datos antes de decidir", () => {
    const texto = readFileSync(path.join(RAIZ, "proxy.ts"), "utf8");
    expect(texto).toMatch(/await hidratarEntorno\(\{ solo: NOMBRES_DE_SESION \}\)/);
  });
});
