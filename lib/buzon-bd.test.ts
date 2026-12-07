import { beforeEach, describe, expect, it } from "vitest";
import { vaciarEntrantes } from "./bd";
import type { Ejecucion } from "./buzon";
import { BuzonBd } from "./buzon-bd";
import type { Entrante, Lote } from "./tipos";

// El buzón de Vercel contra la base de datos de pruebas de verdad (PGlite en memoria) y con el reloj
// real: el «espera a ver si llegan más» dura 1,5 s y la vigilancia 0,8 s, y eso es lo que se prueba.

let n = 0;
const nuevo = (telefono = "34600000001", texto = "hola"): Entrante => ({
  wamid: `wamid-${Date.now()}-${++n}`,
  telefono,
  nombrePerfil: "Ana",
  tipo: "texto",
  texto,
  ts: Date.now(),
  recibidoEn: Date.now(),
});
const espera = (ms: number) => new Promise((r) => setTimeout(r, ms));

interface Registro {
  lote: Lote;
  ejecucion: Ejecucion;
  abortado: boolean;
}
let registros: Registro[];
let buzon: BuzonDeLote;
type BuzonDeLote = BuzonBd;

beforeEach(async () => {
  await vaciarEntrantes();
  registros = [];
  buzon = new BuzonBd();
});

/** Un procesador que contesta al momento. */
const rapido = async (lote: Lote, ejecucion: Ejecucion) => {
  registros.push({ lote, ejecucion, abortado: false });
  buzon.empezarEnvio(ejecucion, lote);
};

describe("el buzón en la base de datos", () => {
  it("un mensaje se procesa una vez, tras el silencio, y no deja nada pendiente", async () => {
    const t0 = Date.now();
    expect(await buzon.recibir(nuevo(), rapido)).toBe(true);
    expect(registros).toHaveLength(0); // contesta 200 y procesa después
    await buzon.esperarTodo();
    expect(registros).toHaveLength(1);
    expect(registros[0].lote.mensajes).toHaveLength(1);
    expect(Date.now() - t0).toBeGreaterThanOrEqual(1_400);
  }, 15_000);

  it("varios mensajes seguidos forman un solo lote, en orden", async () => {
    const a = nuevo(undefined, "uno");
    const b = nuevo(undefined, "dos");
    const c = nuevo(undefined, "tres");
    await buzon.recibir(a, rapido);
    await espera(300);
    await buzon.recibir(b, rapido);
    await espera(300);
    await buzon.recibir(c, rapido);
    await buzon.esperarTodo();
    expect(registros).toHaveLength(1);
    expect(registros[0].lote.mensajes.map((m) => m.texto)).toEqual(["uno", "dos", "tres"]);
  }, 15_000);

  it("el mismo mensaje dos veces (Meta reintenta) se procesa una sola", async () => {
    const m = nuevo();
    expect(await buzon.recibir(m, rapido)).toBe(true);
    expect(await buzon.recibir({ ...m }, rapido)).toBe(false);
    await buzon.esperarTodo();
    expect(registros).toHaveLength(1);
    expect(registros[0].lote.mensajes).toHaveLength(1);
  }, 15_000);

  it("un mensaje viejo (reintento de hace más de 2 minutos) se ignora", async () => {
    expect(await buzon.recibir({ ...nuevo(), ts: Date.now() - 200_000 }, rapido)).toBe(false);
    await buzon.esperarTodo();
    expect(registros).toHaveLength(0);
  });

  it("si entra otro mientras piensa y aún no ha enviado, se cancela y se contesta a los dos juntos", async () => {
    const lentos: Registro[] = [];
    const pensando = async (lote: Lote, ejecucion: Ejecucion) => {
      const r: Registro = { lote, ejecucion, abortado: false };
      lentos.push(r);
      // «Piensa» hasta 6 s o hasta que la cancelen; solo envía si nadie la ha cancelado.
      const fin = Date.now() + 6_000;
      while (Date.now() < fin && !ejecucion.controlador.signal.aborted) await espera(50);
      r.abortado = ejecucion.controlador.signal.aborted;
      if (r.abortado) return;
      buzon.empezarEnvio(ejecucion, lote);
    };
    const a = nuevo(undefined, "primero");
    const b = nuevo(undefined, "segundo");
    await buzon.recibir(a, pensando);
    await espera(2_000); // ya está pensando
    expect(lentos).toHaveLength(1);
    await buzon.recibir(b, pensando);
    await buzon.esperarTodo();
    expect(lentos).toHaveLength(2);
    expect(lentos[0].abortado).toBe(true);
    expect(lentos[1].abortado).toBe(false);
    expect(lentos[1].lote.mensajes.map((m) => m.texto)).toEqual(["primero", "segundo"]);
  }, 25_000);

  it("si ya ha empezado a enviar, el mensaje nuevo no la cancela y va en un lote aparte", async () => {
    const lotes: Registro[] = [];
    const enviando = async (lote: Lote, ejecucion: Ejecucion) => {
      lotes.push({ lote, ejecucion, abortado: false });
      buzon.empezarEnvio(ejecucion, lote);
      await espera(2_500); // el envío tarda
    };
    await buzon.recibir(nuevo(undefined, "primero"), enviando);
    await espera(2_000);
    await buzon.recibir(nuevo(undefined, "segundo"), enviando);
    await buzon.esperarTodo();
    expect(lotes).toHaveLength(2);
    expect(lotes[0].ejecucion.controlador.signal.aborted).toBe(false);
    expect(lotes[0].lote.mensajes.map((m) => m.texto)).toEqual(["primero"]);
    expect(lotes[1].lote.mensajes.map((m) => m.texto)).toEqual(["segundo"]);
  }, 25_000);

  it("nunca se procesan dos lotes a la vez, aunque sean de números distintos", async () => {
    let activos = 0;
    let maximo = 0;
    const contando = async (lote: Lote, ejecucion: Ejecucion) => {
      activos++;
      maximo = Math.max(maximo, activos);
      registros.push({ lote, ejecucion, abortado: false });
      await espera(600);
      buzon.empezarEnvio(ejecucion, lote);
      activos--;
    };
    await Promise.all([
      buzon.recibir(nuevo("34600000001"), contando),
      buzon.recibir(nuevo("34600000002"), contando),
      buzon.recibir(nuevo("34600000003"), contando),
    ]);
    await buzon.esperarTodo();
    expect(registros).toHaveLength(3);
    expect(maximo).toBe(1);
  }, 25_000);

  it("una persona coge la conversación: se cancela lo que se pensaba y los mensajes se procesan ya", async () => {
    const lotes: Registro[] = [];
    const pensando = async (lote: Lote, ejecucion: Ejecucion) => {
      const r: Registro = { lote, ejecucion, abortado: false };
      lotes.push(r);
      const fin = Date.now() + 6_000;
      while (Date.now() < fin && !ejecucion.controlador.signal.aborted) await espera(50);
      r.abortado = ejecucion.controlador.signal.aborted;
      if (!r.abortado) buzon.empezarEnvio(ejecucion, lote);
    };
    await buzon.recibir(nuevo("34600000009", "hola"), pensando);
    await espera(2_000);
    expect(lotes).toHaveLength(1);
    await buzon.tomarControl("34600000009", pensando);
    await buzon.esperarTodo();
    expect(lotes).toHaveLength(2);
    expect(lotes[0].abortado).toBe(true);
    expect(lotes[1].lote.mensajes.map((m) => m.texto)).toEqual(["hola"]);
  }, 25_000);

  it("olvidar a un cliente tira lo que quedaba por contestar", async () => {
    await buzon.recibir(nuevo("34600000007"), rapido);
    await buzon.olvidar("34600000007");
    await buzon.esperarTodo();
    expect(registros).toHaveLength(0);
  }, 15_000);

  it("un lote que falla no se repite ni bloquea a los siguientes", async () => {
    let intento = 0;
    const roto = async (lote: Lote, ejecucion: Ejecucion) => {
      intento++;
      registros.push({ lote, ejecucion, abortado: false });
      if (intento === 1) throw new Error("se ha roto");
      buzon.empezarEnvio(ejecucion, lote);
    };
    await buzon.recibir(nuevo("34600000005", "uno"), roto);
    await buzon.esperarTodo();
    await buzon.recibir(nuevo("34600000005", "dos"), roto);
    await buzon.esperarTodo();
    expect(registros.map((r) => r.lote.mensajes.map((m) => m.texto))).toEqual([["uno"], ["dos"]]);
  }, 20_000);
});
