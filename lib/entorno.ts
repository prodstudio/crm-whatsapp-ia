import { almacenEnBd } from "./almacen";
import { descifrar } from "./cifrado";
import { NOMBRES_DE_CLAVES } from "./nombres-claves";
import { ESPERA_MAXIMA_MS, type PoolReciclable, poolReciclable, REPOSO_MAXIMO_MS } from "./pool-reciclable";

// En Vercel no hay un proceso que viva mucho ni un disco: las claves que se pegan en el panel están en la
// base de datos (cifradas) y cada instancia las copia a process.env, que es de donde las lee todo el
// código, con una caché de unos segundos. Lo llama cada ruta y cada página al empezar (y proxy.ts, solo
// para la sesión). En local no hace nada.
//
// Reglas: una clave de la base gana al entorno; sin fila, vale la variable de entorno del servidor; con
// lápida (borrada), no existe aunque el entorno la traiga (así el código de alta no vuelve a valer).

const TTL_MS = 4_000;

interface Filas {
  nombre: string;
  valor: string | null;
  borrada: boolean;
}
export type LectorDeClaves = (nombres: readonly string[]) => Promise<Filas[]>;

interface Estado {
  base: Map<string, string | undefined> | null;
  hasta: Map<string, number>;
  enCurso: Map<string, Promise<void>>;
  avisado: number;
  lector?: LectorDeClaves;
  cliente?: Promise<PoolReciclable<import("postgres").Sql>>;
}
const g = globalThis as unknown as { __entorno?: Estado };
const estado = (): Estado => (g.__entorno ??= { base: null, hasta: new Map(), enCurso: new Map(), avisado: 0 });

/** Solo para las pruebas: quién lee las claves. */
export function ponerLectorDeClaves(lector: LectorDeClaves | undefined): void {
  estado().lector = lector;
}

/** Solo para las pruebas: olvida la caché y la foto del entorno original. */
export function reiniciarEntorno(): void {
  g.__entorno = undefined;
}

/**
 * Un cliente de Postgres mínimo y propio: proxy.ts y las rutas lo usan sin cargar bd.ts (que arrastra
 * medio CRM) y sin crear las tablas. Una sola conexión, que se cierra sola.
 */
async function lectorPorDefecto(nombres: readonly string[]): Promise<Filas[]> {
  const e = estado();
  if (process.env.BD_LOCAL) {
    const { leerClavesGuardadas } = await import("./bd");
    return (await leerClavesGuardadas()).filter((f) => nombres.includes(f.nombre));
  }
  const url = process.env.SUPABASE_DB_URL;
  if (!url) throw new Error("Falta SUPABASE_DB_URL");
  e.cliente ??= import("postgres").then(({ default: postgres }) =>
    // Como en lib/conexion.ts: tras un rato sin uso (la instancia pudo congelarse) o sin respuesta, una conexión nueva.
    poolReciclable(
      () =>
        postgres(url, {
          max: 1,
          prepare: false,
          idle_timeout: 10,
          connect_timeout: 10,
          ssl: /@(localhost|127\.0\.0\.1)[:/]/.test(url) ? false : "require",
          onnotice: () => {},
        }),
      (viejo) => void viejo.end({ timeout: 0 }).catch(() => {}),
      {
        reposoMs: process.env.VERCEL ? REPOSO_MAXIMO_MS : 0,
        esperaMs: process.env.VERCEL ? ESPERA_MAXIMA_MS : 0,
        // Una conexión: una consulta a la vez (proxy.ts y la página pueden pedir claves a la vez).
        concurrencia: 1,
      },
    ),
  );
  const cliente = await e.cliente;
  try {
    return await cliente.usar(
      async (sql) =>
        (await sql.unsafe("SELECT nombre, valor, borrada FROM claves WHERE nombre = ANY($1)", [[...nombres]])) as unknown as Filas[],
      { repetible: true },
    );
  } catch (error) {
    // Sin la tabla aún (primera vez, antes de que nadie haya preparado la base): no hay claves guardadas.
    if ((error as { code?: string }).code === "42P01") return [];
    throw error;
  }
}

function aplicar(nombres: readonly string[], filas: Filas[], base: Map<string, string | undefined>): void {
  const porNombre = new Map(filas.map((f) => [f.nombre, f]));
  for (const nombre of nombres) {
    const fila = porNombre.get(nombre);
    let valor: string | undefined;
    if (fila?.borrada) valor = undefined;
    else if (fila?.valor) {
      try {
        valor = descifrar(nombre, fila.valor);
      } catch (error) {
        console.warn(`Clave ${nombre} de la base de datos ilegible: ${error instanceof Error ? error.message : "error"}`);
        valor = base.get(nombre);
      }
    } else valor = base.get(nombre);
    if (valor === undefined) delete process.env[nombre];
    else process.env[nombre] = valor;
  }
}

export interface OpcionesEntorno {
  /** Sin caché: para decisiones de seguridad (crear la contraseña). */
  forzar?: boolean;
  /** Si no se puede leer la base de datos, lanza en vez de seguir con lo que hay. */
  estricto?: boolean;
  /** Solo estas claves (proxy.ts). */
  solo?: readonly string[];
}

export async function hidratarEntorno(opciones: OpcionesEntorno = {}): Promise<void> {
  if (!almacenEnBd()) return;
  const e = estado();
  const nombres = opciones.solo ?? NOMBRES_DE_CLAVES;
  const clave = nombres.join(",");
  e.base ??= new Map([...NOMBRES_DE_CLAVES, ...(opciones.solo ?? [])].map((n) => [n, process.env[n]]));
  for (const n of nombres) if (!e.base.has(n)) e.base.set(n, process.env[n]);

  const ahora = Date.now();
  if (!opciones.forzar && ahora < (e.hasta.get(clave) ?? 0)) return;
  const enCurso = e.enCurso.get(clave);
  if (enCurso && !opciones.forzar) return enCurso;

  const tarea = (async () => {
    try {
      const filas = await (e.lector ?? lectorPorDefecto)(nombres);
      aplicar(nombres, filas, e.base as Map<string, string | undefined>);
      e.hasta.set(clave, Date.now() + TTL_MS);
    } catch (error) {
      if (opciones.estricto) throw error;
      // Sin la base de datos se sigue con lo que hay (lo último que se leyó, o el entorno), y se avisa a lo sumo cada minuto.
      if (Date.now() - e.avisado > 60_000) {
        e.avisado = Date.now();
        console.warn(`No se han podido leer las claves de la base de datos: ${error instanceof Error ? error.name : "error"}`);
      }
      e.hasta.set(clave, Date.now() + 1_000);
    } finally {
      e.enCurso.delete(clave);
    }
  })();
  e.enCurso.set(clave, tarea);
  return tarea;
}
