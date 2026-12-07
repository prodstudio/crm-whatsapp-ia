// En Vercel la instancia se congela entre peticiones. Mientras tanto el pooler de Supabase puede cerrar
// las conexiones sin que el cliente se entere, y la primera consulta al despertar se queda esperando en un
// socket muerto hasta que Vercel corta la función. Además, el pooler en modo transacción (puerto 6543)
// a veces no contesta a una consulta que el cliente ha puesto en cola detrás de otra en la misma
// conexión: por eso nunca hay más consultas en marcha que conexiones. Lo usan lib/conexion.ts y
// lib/entorno.ts.

/** Sin consultas durante más de esto, en Vercel la siguiente abre conexiones nuevas. */
export const REPOSO_MAXIMO_MS = 5_000;

/** En Vercel, una consulta que tarda más que esto se da por perdida: el CRM no hace ninguna tan larga. */
export const ESPERA_MAXIMA_MS = 20_000;

/** La consulta no ha contestado a tiempo y se han descartado las conexiones. */
export class ConsultaSinRespuesta extends Error {
  constructor(ms: number) {
    super(`La base de datos no ha contestado en ${Math.round(ms / 1000)} s`);
    this.name = "ConsultaSinRespuesta";
  }
}

/**
 * Como mucho `k` trabajos a la vez; los demás esperan su turno en orden. Con k = conexiones del pool,
 * el cliente de Postgres nunca encola una consulta detrás de otra en la misma conexión.
 */
export function limitador(k: number) {
  let libres = k;
  const cola: (() => void)[] = [];
  return async <T>(trabajo: () => Promise<T>): Promise<T> => {
    if (libres > 0) libres--;
    else await new Promise<void>((r) => cola.push(r));
    try {
      return await trabajo();
    } finally {
      const siguiente = cola.shift();
      if (siguiente) siguiente();
      else libres++;
    }
  };
}

export interface OpcionesPool {
  /** Sin consultas durante más de esto, conexiones nuevas (0: nunca). */
  reposoMs: number;
  /** Una consulta que tarda más se abandona y se descartan las conexiones (0: sin límite). */
  esperaMs?: number;
  ahora?: () => number;
  /** Cuántas consultas a la vez como mucho (las conexiones del pool). Sin él, sin límite. */
  concurrencia?: number;
}

export interface OpcionesUso {
  /** Si no contesta a tiempo, se repite una vez con conexiones nuevas. Solo para lo que no cambia nada. */
  repetible?: boolean;
}

/**
 * Un pool que se cambia por otro nuevo si lleva más de `reposoMs` sin uso y no tiene nada en marcha, o si
 * una consulta no contesta en `esperaMs`. El viejo se entrega a `soltar` para cerrarlo sin esperar.
 */
export type PoolReciclable<P> = ReturnType<typeof poolReciclable<P>>;

export function poolReciclable<P>(crear: () => P, soltar: (viejo: P) => void, opciones: OpcionesPool) {
  const { reposoMs, esperaMs = 0, ahora = Date.now, concurrencia } = opciones;
  // Cada pool trae su propio límite: si se descarta con consultas colgadas, sus turnos no bloquean al nuevo.
  const nuevoTurno = () => (concurrencia ? limitador(concurrencia) : <T>(t: () => Promise<T>) => t());
  let pool = crear();
  let turno = nuevoTurno();
  let enMarcha = 0;
  let ultimoUso = ahora();

  const cambiar = (viejo: P) => {
    // Si otra consulta ya lo ha cambiado, no se tira el nuevo.
    if (pool !== viejo) return;
    pool = crear();
    turno = nuevoTurno();
    soltar(viejo);
  };

  async function unaVez<T>(trabajo: (p: P) => Promise<T>): Promise<T> {
    if (reposoMs > 0 && enMarcha === 0 && ahora() - ultimoUso > reposoMs) cambiar(pool);
    const usado = pool;
    const enSuTurno = turno;
    enMarcha++;
    let reloj: ReturnType<typeof setTimeout> | undefined;
    try {
      // La espera del turno cuenta para el límite de tiempo: si el pool se atasca, también se descarta.
      const resultado = enSuTurno(() => trabajo(usado));
      if (esperaMs <= 0) return await resultado;
      // Si al final contesta tarde (o falla al cerrar el pool), que no quede un rechazo sin atender.
      resultado.catch(() => {});
      return await Promise.race([
        resultado,
        new Promise<never>((_, rechazar) => {
          reloj = setTimeout(() => {
            cambiar(usado);
            rechazar(new ConsultaSinRespuesta(esperaMs));
          }, esperaMs);
        }),
      ]);
    } finally {
      clearTimeout(reloj);
      enMarcha--;
      ultimoUso = ahora();
    }
  }

  return {
    actual: () => pool,
    async usar<T>(trabajo: (p: P) => Promise<T>, uso: OpcionesUso = {}): Promise<T> {
      try {
        return await unaVez(trabajo);
      } catch (error) {
        if (!(error instanceof ConsultaSinRespuesta) || !uso.repetible) throw error;
        return unaVez(trabajo);
      }
    },
  };
}
