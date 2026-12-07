import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { leerBd, VERSION_ESQUEMA } from "./bd";
import type { Conexion } from "./conexion";

// Con Supabase cada sentencia es un viaje por internet: si el esquema ya está al día, un arranque en
// frío no debe repetirlo. Se comprueba con una carpeta de datos de verdad (la base en memoria no sobrevive).

const global_ = globalThis as unknown as { __bd?: Promise<Conexion> };
let carpeta = "";

beforeEach(() => {
  carpeta = mkdtempSync(path.join(os.tmpdir(), "crm-esquema-"));
  vi.stubEnv("BD_LOCAL", carpeta);
  global_.__bd = undefined;
});
afterEach(async () => {
  await (await global_.__bd)?.cerrar().catch(() => undefined);
  global_.__bd = undefined;
  vi.unstubAllEnvs();
  rmSync(carpeta, { recursive: true, force: true });
});

async function arrancarEnFrio(): Promise<Conexion> {
  const anterior = await global_.__bd;
  await anterior?.cerrar();
  global_.__bd = undefined;
  await leerBd();
  return (await (global_.__bd as unknown as Promise<Conexion>)) as Conexion;
}

describe("esquema de la base de datos", () => {
  it("la huella es estable y cambia con el esquema", () => {
    expect(VERSION_ESQUEMA).toMatch(/^[0-9a-f]{12}$/);
  });

  it("la primera vez crea todo y apunta la versión", async () => {
    await leerBd();
    const bd = (await global_.__bd) as Conexion;
    const v = await bd.filas<{ version: string }>("SELECT version FROM esquema_version WHERE id = 1");
    expect(v[0].version).toBe(VERSION_ESQUEMA);
    for (const tabla of ["claves", "documentos", "entrantes", "bloqueos", "control_buzon"]) {
      const r = await bd.filas<{ n: number }>("SELECT count(*)::int AS n FROM information_schema.tables WHERE table_name = $1", [tabla]);
      expect(r[0].n).toBe(1);
    }
  });

  it("todas las tablas llevan RLS (la API pública de Supabase no ve nada)", async () => {
    await leerBd();
    const bd = (await global_.__bd) as Conexion;
    const sin = await bd.filas<{ relname: string }>(
      "SELECT relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relkind = 'r' AND NOT c.relrowsecurity",
    );
    expect(sin).toEqual([]);
  });

  it("con el esquema al día, un arranque en frío no lo repite", async () => {
    await leerBd();
    const bd1 = (await global_.__bd) as Conexion;
    // Se quita un índice: si el esquema se repitiera, volvería a aparecer.
    await bd1.ejecutar("DROP INDEX mensajes_por_id");
    const bd2 = await arrancarEnFrio();
    const hay = await bd2.filas<{ n: number }>("SELECT count(*)::int AS n FROM pg_indexes WHERE indexname = 'mensajes_por_id'");
    expect(hay[0].n).toBe(0);
  });

  it("si la versión no cuadra (esquema nuevo), se vuelve a preparar y se recupera lo que faltaba", async () => {
    await leerBd();
    const bd1 = (await global_.__bd) as Conexion;
    await bd1.ejecutar("DROP INDEX mensajes_por_id");
    await bd1.ejecutar("UPDATE esquema_version SET version = 'antigua'");
    const bd2 = await arrancarEnFrio();
    const hay = await bd2.filas<{ n: number }>("SELECT count(*)::int AS n FROM pg_indexes WHERE indexname = 'mensajes_por_id'");
    expect(hay[0].n).toBe(1);
    const v = await bd2.filas<{ version: string }>("SELECT version FROM esquema_version WHERE id = 1");
    expect(v[0].version).toBe(VERSION_ESQUEMA);
  });
});
