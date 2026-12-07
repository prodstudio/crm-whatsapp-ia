import { randomUUID } from "node:crypto";
import { after } from "next/server";
import {
  apuntarEntrante,
  cogerEntrantes,
  hayNovedadDe,
  marcarEnviado,
  olvidarEntrantes,
  pedirCancelar,
  registrarMensaje,
  soltarBloqueo,
  soltarLote,
  terminarLote,
  tomarBloqueo,
  ultimoEntrantePendiente,
  vaciarEntrantes,
} from "./bd";
import type { Ejecucion, Procesador } from "./buzon";
import { log, logAviso, logError } from "./log";
import type { Entrante, Lote } from "./tipos";

// El buzón para Vercel: lo mismo que lib/buzon.ts, pero sin nada en memoria. Cada petición puede caer en una
// instancia distinta y la función se congela al contestar, así que:
//  - cada mensaje se apunta en la base de datos (tabla entrantes) ANTES de contestar 200 a Meta;
//  - se procesa dentro de `after()`, que mantiene viva la función hasta que acabe (maxDuration);
//  - el «espera a ver si llegan más» (1,5 s) es: dormir y mirar en la base si ha entrado algo más nuevo de
//    ese número; si sí, esa petición se encarga y esta termina;
//  - los lotes van de uno en uno (el asistente decide con las reservas que ve al empezar), con un cerrojo
//    con caducidad en la base de datos;
//  - si mientras se piensa la respuesta entra otro mensaje, o una persona coge la conversación, se cancela
//    (mientras no se haya empezado a enviar) y los mensajes vuelven al buzón para contestarse juntos.

const SILENCIO_MS = 1_500;
const MENSAJE_VIEJO_MS = 120_000;
const CERROJO = "buzon";
const DURACION_CERROJO_MS = 120_000;
const ESPERA_CERROJO_MS = 100_000;
const SONDEO_CERROJO_MS = 300;
const VIGILANCIA_MS = 800;
/** Un lote que se cogió hace más que esto y no llegó a enviar se da por muerto (la función se cortó) y se vuelve a coger. */
const LOTE_MUERTO_MS = DURACION_CERROJO_MS + 60_000;

const dormir = (ms: number) => new Promise<void>((resolver) => setTimeout(resolver, ms));

export class BuzonBd {
  /** Lo que se está atendiendo fuera de una petición (pruebas y scripts; en una petición lo guarda `after`). */
  private readonly sueltas = new Set<Promise<void>>();

  /** Espera a que acabe todo lo que se haya empezado a atender. Solo para las pruebas. */
  async esperarTodo(): Promise<void> {
    while (this.sueltas.size) await Promise.all([...this.sueltas]);
  }

  /** Devuelve false si es un duplicado o un reintento antiguo de Meta. */
  async recibir(mensaje: Entrante, procesar: Procesador): Promise<boolean> {
    if (!(await registrarMensaje(mensaje.wamid))) return false;
    if (Date.now() - mensaje.ts > MENSAJE_VIEJO_MS) return false;
    const orden = await apuntarEntrante(mensaje);
    if (orden < 0) return false;
    this.despues(() => this.atender(mensaje.telefono, procesar, orden));
    return true;
  }

  /** Marca el punto sin retorno: lo que lleva este lote ya está contestado. */
  empezarEnvio(ejecucion: Ejecucion, lote: Lote): void {
    ejecucion.enviando = true;
    void marcarEnviado(lote.loteId).catch((error) => logError("al marcar un lote como enviado", error));
  }

  /**
   * Alguien del equipo coge la conversación desde el panel. Si el asistente le estaba contestando y aún no
   * ha enviado nada, se cancela y esos mensajes se procesan ya: se guardan y, como los lleva una persona, no
   * se contestan.
   */
  async tomarControl(telefono: string, procesar: Procesador): Promise<void> {
    await pedirCancelar(telefono);
    this.despues(() => this.atender(telefono, procesar, null));
  }

  /** Se borran los datos de un cliente (RGPD): lo que quedaba por contestar se tira sin procesarlo. */
  async olvidar(telefono: string): Promise<void> {
    await olvidarEntrantes(telefono);
    await pedirCancelar(telefono);
  }

  async reiniciar(): Promise<void> {
    await vaciarEntrantes();
  }

  /** En una petición, con `after`; fuera de una (pruebas, scripts), sin esperar. */
  private despues(tarea: () => Promise<void>): void {
    const correr = () => tarea().catch((error) => logError("al atender un mensaje", error));
    try {
      after(correr);
    } catch {
      const tarea = correr().finally(() => this.sueltas.delete(tarea));
      this.sueltas.add(tarea);
    }
  }

  /** `miOrden`: el mensaje que lo ha despertado (espera el silencio); null: procesar ya lo que haya. */
  private async atender(telefono: string, procesar: Procesador, miOrden: number | null): Promise<void> {
    if (miOrden !== null) {
      await dormir(SILENCIO_MS);
      // Si ha entrado otro después, o ya lo ha cogido otro lote, quien corresponda se encarga.
      if ((await ultimoEntrantePendiente(telefono)) !== miOrden) return;
    }

    const dueno = randomUUID();
    if (!(await this.esperarCerrojo(dueno))) {
      logAviso("El buzón estaba ocupado demasiado tiempo: los mensajes se contestarán con el siguiente que llegue");
      return;
    }
    try {
      const loteId = randomUUID();
      const mensajes = await cogerEntrantes(telefono, loteId, LOTE_MUERTO_MS);
      if (!mensajes.length) return;
      const lote: Lote = { loteId, telefono, mensajes };
      const ejecucion: Ejecucion = { controlador: new AbortController(), enviando: false };
      await this.ejecutar(lote, ejecucion, procesar, dueno);
    } finally {
      await soltarBloqueo(CERROJO, dueno).catch(() => undefined);
    }
  }

  private async ejecutar(lote: Lote, ejecucion: Ejecucion, procesar: Procesador, dueno: string): Promise<void> {
    const inicio = Date.now();
    let vueltas = 0;
    let mirando = false;
    const vigilante = setInterval(() => {
      if (mirando) return;
      mirando = true;
      void (async () => {
        try {
          // El cerrojo caduca a los 2 minutos: mientras se trabaja, se renueva.
          if (++vueltas % 12 === 0) await tomarBloqueo(CERROJO, dueno, DURACION_CERROJO_MS);
          if (ejecucion.enviando || ejecucion.controlador.signal.aborted) return;
          if (await hayNovedadDe(lote.telefono, inicio)) {
            // Se vuelve a mirar tras la espera: si entretanto ha empezado a enviar, ya no se cancela.
            if (!ejecucion.enviando) ejecucion.controlador.abort();
          }
        } catch {
          // Un fallo al vigilar nunca tumba la respuesta.
        } finally {
          mirando = false;
        }
      })();
    }, VIGILANCIA_MS);

    try {
      await procesar(lote, ejecucion);
    } catch (error) {
      logError("al procesar un lote", error);
    } finally {
      clearInterval(vigilante);
      // Cancelado sin haber enviado nada: los mensajes vuelven al buzón y se contestarán juntos con los nuevos.
      // En cualquier otro caso (contestado, en pausa, fallido) ya están dados: no se procesan dos veces.
      if (ejecucion.controlador.signal.aborted && !ejecucion.enviando) {
        await soltarLote(lote.loteId).catch((error) => logError("al devolver un lote al buzón", error));
        log(`Se rehace la respuesta con los mensajes nuevos (${lote.telefono.slice(-4)})`);
      } else {
        await terminarLote(lote.loteId).catch((error) => logError("al cerrar un lote", error));
      }
    }
  }

  private async esperarCerrojo(dueno: string): Promise<boolean> {
    const limite = Date.now() + ESPERA_CERROJO_MS;
    while (Date.now() < limite) {
      if (await tomarBloqueo(CERROJO, dueno, DURACION_CERROJO_MS)) return true;
      await dormir(SONDEO_CERROJO_MS + Math.floor(Math.random() * 150));
    }
    return false;
  }
}
