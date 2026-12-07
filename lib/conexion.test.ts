import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { ARCHIVO_CERROJO, conectar, copiaDeDatos, queBaseDeDatos, soloLee } from "./conexion";
import { ConsultaSinRespuesta, limitador, poolReciclable } from "./pool-reciclable";
import { ErrorCrm, explicarBd } from "./errores";

// Las carpetas de prueba van en la carpeta temporal del sistema: nunca la carpeta `datos` del proyecto.
const carpetas: string[] = [];
function carpetaNueva(): string {
  const carpeta = mkdtempSync(path.join(os.tmpdir(), "crm-conexion-"));
  carpetas.push(carpeta);
  return carpeta;
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

afterAll(() => {
  for (const carpeta of carpetas) rmSync(carpeta, { recursive: true, force: true });
});

describe("qué base de datos", () => {
  const datos = path.join(process.cwd(), "datos");
  it.each([
    [{ BD_LOCAL: "memoria", SUPABASE_DB_URL: "postgres://x" }, { motor: "pglite", carpeta: "memoria" }],
    [{ BD_LOCAL: "bd-pruebas/servidor" }, { motor: "pglite", carpeta: "bd-pruebas/servidor" }],
    [{ SUPABASE_DB_URL: "postgres://usuario@host:5432/postgres" }, { motor: "supabase", url: "postgres://usuario@host:5432/postgres" }],
    [{ BD_LOCAL: "", SUPABASE_DB_URL: "postgres://x" }, { motor: "supabase", url: "postgres://x" }],
    [{}, { motor: "pglite", carpeta: datos }],
    [{ BD_LOCAL: "", SUPABASE_DB_URL: "" }, { motor: "pglite", carpeta: datos }],
  ])("%o → %o", (env, esperado) => {
    expect(queBaseDeDatos(env)).toEqual(esperado);
  });
});

describe("el cerrojo de la carpeta", () => {
  it("con otro proceso vivo dentro, no se abre", async () => {
    const carpeta = carpetaNueva();
    writeFileSync(path.join(carpeta, ARCHIVO_CERROJO), JSON.stringify({ pid: process.ppid, desde: Date.now() }));
    vi.stubEnv("BD_LOCAL", carpeta);
    vi.spyOn(console, "log").mockImplementation(() => {});
    const error = await conectar().then(
      () => null,
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(ErrorCrm);
    expect((error as ErrorCrm).codigo).toBe("bd.ocupada");
    expect(explicarBd(error).titulo).toBe("Ya hay un CRM abierto con estos datos en este ordenador.");
    // El cerrojo sigue siendo del otro.
    expect(JSON.parse(readFileSync(path.join(carpeta, ARCHIVO_CERROJO), "utf8")).pid).toBe(process.ppid);
  });

  it("si el proceso que lo tenía ya no existe, se coge; al cerrar se suelta", async () => {
    const carpeta = carpetaNueva();
    const muerto = spawnSync(process.execPath, ["-e", ""]).pid;
    const archivo = path.join(carpeta, ARCHIVO_CERROJO);
    writeFileSync(archivo, JSON.stringify({ pid: muerto, desde: 1 }));
    vi.stubEnv("BD_LOCAL", carpeta);
    const bd = await conectar();
    try {
      expect(JSON.parse(readFileSync(archivo, "utf8")).pid).toBe(process.pid);
      expect(await bd.filas("SELECT 1 AS uno")).toEqual([{ uno: 1 }]);
    } finally {
      await bd.cerrar();
    }
    expect(existsSync(archivo)).toBe(false);
  }, 60_000);

  it("volver a abrir la misma carpeta en el mismo proceso reutiliza el cerrojo", async () => {
    const carpeta = carpetaNueva();
    vi.stubEnv("BD_LOCAL", carpeta);
    const primera = await conectar();
    await primera.cerrar();
    writeFileSync(path.join(carpeta, ARCHIVO_CERROJO), JSON.stringify({ pid: process.pid, desde: 1 }));
    const segunda = await conectar();
    try {
      expect(JSON.parse(readFileSync(path.join(carpeta, ARCHIVO_CERROJO), "utf8")).pid).toBe(process.pid);
    } finally {
      await segunda.cerrar();
    }
  }, 60_000);

  it("en memoria no hay cerrojo ni copia", async () => {
    vi.stubEnv("BD_LOCAL", "memoria");
    const bd = await conectar();
    try {
      expect(existsSync(path.join("memoria", ARCHIVO_CERROJO))).toBe(false);
      expect(await copiaDeDatos()).toBeNull();
    } finally {
      await bd.cerrar();
    }
  });
});

describe("la copia de los datos", () => {
  it("es un gzip de la carpeta abierta, y null cuando ya está cerrada", async () => {
    const carpeta = carpetaNueva();
    vi.stubEnv("BD_LOCAL", carpeta);
    const bd = await conectar();
    let copia: Uint8Array | null;
    try {
      await bd.ejecutar("CREATE TABLE prueba (n integer)");
      copia = await copiaDeDatos();
    } finally {
      await bd.cerrar();
    }
    expect(copia).toBeInstanceOf(Uint8Array);
    expect(copia?.length).toBeGreaterThan(100);
    expect([copia?.[0], copia?.[1]]).toEqual([0x1f, 0x8b]);
    expect(await copiaDeDatos()).toBeNull();
  }, 60_000);
});

describe("pool reciclable (Vercel congela la instancia entre peticiones)", () => {
  function preparar(reposoMs: number) {
    let reloj = 0;
    let creados = 0;
    const soltados: number[] = [];
    const pool = poolReciclable(() => ++creados, (viejo) => soltados.push(viejo), { reposoMs, ahora: () => reloj });
    return { pool, soltados, avanzar: (ms: number) => (reloj += ms), creados: () => creados };
  }

  it("tras un rato sin uso, la siguiente consulta va por conexiones nuevas y suelta las viejas", async () => {
    const p = preparar(5_000);
    expect(await p.pool.usar(async (id) => id)).toBe(1);
    p.avanzar(4_000);
    expect(await p.pool.usar(async (id) => id)).toBe(1);
    p.avanzar(6_000);
    expect(await p.pool.usar(async (id) => id)).toBe(2);
    expect(p.soltados).toEqual([1]);
  });

  it("nunca cambia el pool con una consulta en marcha", async () => {
    const p = preparar(5_000);
    let soltar!: () => void;
    const larga = p.pool.usar((id) => new Promise<number>((r) => (soltar = () => r(id))));
    p.avanzar(60_000);
    expect(await p.pool.usar(async (id) => id)).toBe(1);
    soltar();
    expect(await larga).toBe(1);
    expect(p.creados()).toBe(1);
    expect(p.soltados).toEqual([]);
  });

  it("con reposo 0 (servidor fijo) no recicla nunca", async () => {
    const p = preparar(0);
    p.avanzar(3_600_000);
    expect(await p.pool.usar(async (id) => id)).toBe(1);
    expect(p.creados()).toBe(1);
  });

  it("si la consulta falla, el pool queda libre para reciclarse después", async () => {
    const p = preparar(5_000);
    await expect(p.pool.usar(async () => Promise.reject(new Error("caída")))).rejects.toThrow("caída");
    p.avanzar(6_000);
    expect(await p.pool.usar(async (id) => id)).toBe(2);
  });
  it("una consulta sin respuesta suelta las conexiones; la que solo lee se repite con otras", async () => {
    let creados = 0;
    const soltados: number[] = [];
    const pool = poolReciclable(() => ++creados, (v) => soltados.push(v), { reposoMs: 0, esperaMs: 30 });
    const colgada = (id: number) => (id === 1 ? new Promise<number>(() => {}) : Promise.resolve(id));
    expect(await pool.usar(colgada, { repetible: true })).toBe(2);
    expect(soltados).toEqual([1]);
    const pool2 = poolReciclable(() => ++creados, (v) => soltados.push(v), { reposoMs: 0, esperaMs: 30 });
    await expect(pool2.usar(() => new Promise<number>(() => {}))).rejects.toBeInstanceOf(ConsultaSinRespuesta);
    expect(soltados).toEqual([1, 3]);
    expect(await pool2.usar(async (id) => id)).toBe(4);
  });

  it("solo se repiten las consultas que leen", () => {
    expect(soloLee("SELECT valor FROM documentos WHERE nombre = $1")).toBe(true);
    expect(soloLee("  select 1")).toBe(true);
    expect(soloLee("INSERT INTO x VALUES (1) RETURNING id")).toBe(false);
    expect(soloLee("SELECT * FROM x FOR UPDATE")).toBe(false);
    expect(soloLee("WITH a AS (DELETE FROM x RETURNING *) SELECT * FROM a")).toBe(false);
  });
  it("el limitador nunca deja más trabajos a la vez de los que hay y respeta el orden", async () => {
    const turno = limitador(2);
    let enMarcha = 0;
    let maximo = 0;
    const orden: number[] = [];
    const trabajo = (i: number) =>
      turno(async () => {
        maximo = Math.max(maximo, ++enMarcha);
        await new Promise((r) => setTimeout(r, 5));
        orden.push(i);
        enMarcha--;
        if (i === 3) throw new Error("falla");
        return i;
      });
    const r = await Promise.allSettled([1, 2, 3, 4, 5, 6].map(trabajo));
    expect(maximo).toBe(2);
    expect(r.map((x) => x.status)).toEqual(["fulfilled", "fulfilled", "rejected", "fulfilled", "fulfilled", "fulfilled"]);
    expect(orden.slice(0, 2).sort()).toEqual([1, 2]);
  });

  it("el pool reparte los turnos y, al descartarse por una consulta colgada, el nuevo no hereda la cola", async () => {
    let creados = 0;
    const pool = poolReciclable(() => ++creados, () => {}, { reposoMs: 0, esperaMs: 40, concurrencia: 1 });
    const colgada = pool.usar(() => new Promise<number>(() => {}));
    const detras = pool.usar(async (id) => id, { repetible: true });
    await expect(colgada).rejects.toBeInstanceOf(ConsultaSinRespuesta);
    // La que esperaba turno en el pool viejo también se rinde y se repite en el nuevo.
    expect(await detras).toBe(2);
    expect(await pool.usar(async (id) => id)).toBe(2);
  });
});
