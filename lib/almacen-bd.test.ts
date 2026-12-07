import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { leerClavesGuardadas, leerDocumento } from "./bd";
import { borrarClave, guardarClave } from "./claves";
import { hidratarEntorno, reiniciarEntorno } from "./entorno";
import { escribirAgente, leerPerfil } from "./perfil";

// Las claves y agente.md en la base de datos (lo que se usa en Vercel), contra la base de datos de
// pruebas de verdad (PGlite en memoria). «Otra instancia» = olvidar la caché y process.env.

const LLAVE = "una-llave-de-prueba-de-al-menos-32-caracteres!!";
const global_ = globalThis as unknown as { __perfilBd?: unknown };

beforeEach(() => {
  vi.stubEnv("CRM_ALMACEN", "bd");
  vi.stubEnv("CRM_CIFRADO_CLAVE", LLAVE);
  reiniciarEntorno();
  global_.__perfilBd = undefined;
});
afterEach(() => {
  reiniciarEntorno();
  vi.unstubAllEnvs();
});

/** Lo que vería una instancia nueva: sin caché y sin lo que la anterior copió a process.env. */
function otraInstancia(nombres: string[]): void {
  reiniciarEntorno();
  for (const n of nombres) delete process.env[n];
  global_.__perfilBd = undefined;
}

describe("claves en la base de datos", () => {
  it("se guardan cifradas y las ve otra instancia", async () => {
    const r = await guardarClave("ANTHROPIC_API_KEY", "sk-ant-clave-secreta-1234");
    expect(r).toEqual({ ok: true, terminaEn: "…1234" });

    const filas = await leerClavesGuardadas();
    const fila = filas.find((f) => f.nombre === "ANTHROPIC_API_KEY");
    expect(fila?.valor).toBeTruthy();
    expect(fila?.valor).not.toContain("sk-ant-clave-secreta");
    expect(fila?.borrada).toBe(false);

    otraInstancia(["ANTHROPIC_API_KEY"]);
    expect(process.env.ANTHROPIC_API_KEY).toBeUndefined();
    await hidratarEntorno({ forzar: true });
    expect(process.env.ANTHROPIC_API_KEY).toBe("sk-ant-clave-secreta-1234");
  });

  it("cambiar una clave la sustituye", async () => {
    await guardarClave("WHATSAPP_TOKEN", "primero");
    await guardarClave("WHATSAPP_TOKEN", "segundo");
    otraInstancia(["WHATSAPP_TOKEN"]);
    await hidratarEntorno({ forzar: true });
    expect(process.env.WHATSAPP_TOKEN).toBe("segundo");
  });

  it("borrar deja una lápida: aunque el servidor traiga la variable, ya no vale", async () => {
    await guardarClave("CODIGO_ALTA", "ABCD2345");
    await borrarClave("CODIGO_ALTA");
    expect(process.env.CODIGO_ALTA).toBeUndefined();

    // Otra instancia arranca con la variable de entorno de Vercel todavía puesta.
    otraInstancia([]);
    process.env.CODIGO_ALTA = "ABCD2345";
    await hidratarEntorno({ forzar: true });
    expect(process.env.CODIGO_ALTA).toBeUndefined();
  });

  it("guardar una clave que no está en la lista no se puede", async () => {
    const r = await guardarClave("PUERTO" as never, "1");
    expect(r.ok).toBe(false);
  });

  it("sin CRM_CIFRADO_CLAVE no guarda nada y lo dice", async () => {
    vi.stubEnv("CRM_CIFRADO_CLAVE", "");
    const antes = (await leerClavesGuardadas()).length;
    const r = await guardarClave("GROQ_API_KEY", "gsk_x");
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/CRM_CIFRADO_CLAVE/);
    expect((await leerClavesGuardadas()).length).toBe(antes);
    expect(process.env.GROQ_API_KEY).toBeUndefined();
  });

  it("una clave con salto de línea se rechaza igual que en local", async () => {
    const r = await guardarClave("GROQ_API_KEY", "a\nb");
    expect(r.ok).toBe(false);
  });
});

describe("agente.md en la base de datos", () => {
  const TEXTO = "# Asistente de WhatsApp · Peluquería Luna\n\n" + "Contesta con amabilidad y propón siempre una cita. ".repeat(3);

  it("se guarda en la tabla documentos y lo lee otra instancia", async () => {
    const perfil = await escribirAgente(TEXTO);
    expect(perfil.nombre).toContain("Peluquería Luna");
    expect((await leerDocumento("agente.md"))?.contenido).toBe(TEXTO);

    otraInstancia([]);
    const leido = await leerPerfil();
    expect(leido.instrucciones).toBe(TEXTO);
    expect(leido.hash).toBe(perfil.hash);
  });

  it("un cambio hecho en otra instancia se ve en cuanto caduca la caché", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    await escribirAgente(TEXTO);
    const nuevo = TEXTO + "\nNunca des precios.";
    // Otra instancia escribe directamente en la base de datos.
    const { guardarDocumento } = await import("./bd");
    await guardarDocumento("agente.md", nuevo);
    expect((await leerPerfil()).instrucciones).toBe(TEXTO); // la caché de esta instancia aún vale
    vi.setSystemTime(Date.now() + 4_000);
    expect((await leerPerfil()).instrucciones).toBe(nuevo);
    vi.useRealTimers();
  });

  it("un documento casi vacío no deja al asistente sin instrucciones: usa las de reformas, solo en memoria", async () => {
    const { guardarDocumento } = await import("./bd");
    await guardarDocumento("agente.md", "corto");
    otraInstancia([]);
    const perfil = await leerPerfil();
    expect(perfil.instrucciones).not.toBe("corto");
    expect(perfil.instrucciones.length).toBeGreaterThan(100);
    // Y no se ha escrito nada en la base de datos.
    expect((await leerDocumento("agente.md"))?.contenido).toBe("corto");
  });
});

describe("límite de intentos de entrar, compartido", () => {
  it("en la base de datos: 5 por IP y ventana, y entrar bien los borra", async () => {
    const { intentoLoginCompartido, olvidarIntentosCompartidos } = await import("./sesion");
    const ahora = Date.now();
    for (let i = 0; i < 5; i++) expect((await intentoLoginCompartido("1.2.3.4", ahora + i)).permitido).toBe(true);
    expect((await intentoLoginCompartido("1.2.3.4", ahora + 6)).permitido).toBe(false);
    // Otra IP no se ve afectada.
    expect((await intentoLoginCompartido("5.6.7.8", ahora)).permitido).toBe(true);
    // Pasada la ventana de 10 minutos vuelve a valer.
    expect((await intentoLoginCompartido("1.2.3.4", ahora + 10 * 60_000 + 10)).permitido).toBe(true);
    // Entrar bien borra los fallos.
    for (let i = 0; i < 4; i++) await intentoLoginCompartido("9.9.9.9", ahora + 20 * 60_000 + i);
    await olvidarIntentosCompartidos("9.9.9.9");
    for (let i = 0; i < 5; i++) expect((await intentoLoginCompartido("9.9.9.9", ahora + 20 * 60_000 + 10 + i)).permitido).toBe(true);
  });

  it("si la base de datos falla, no deja pasar", async () => {
    const { intentoLoginCompartido } = await import("./sesion");
    vi.resetModules();
    vi.doMock("./bd", () => ({
      apuntarIntentoLogin: async () => {
        throw new Error("sin conexión");
      },
    }));
    const { intentoLoginCompartido: conFallo } = await import("./sesion");
    expect((await conFallo("1.1.1.1", Date.now())).permitido).toBe(false);
    vi.doUnmock("./bd");
    vi.resetModules();
    void intentoLoginCompartido;
  });
});
