import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cifrar } from "./cifrado";
import { hidratarEntorno, ponerLectorDeClaves, reiniciarEntorno } from "./entorno";

const LLAVE = "una-llave-de-prueba-de-al-menos-32-caracteres!!";

type Fila = { nombre: string; valor: string | null; borrada: boolean };
let filas: Fila[] = [];
let lecturas = 0;

beforeEach(() => {
  vi.stubEnv("CRM_ALMACEN", "bd");
  vi.stubEnv("CRM_CIFRADO_CLAVE", LLAVE);
  for (const n of ["WHATSAPP_TOKEN", "CODIGO_ALTA", "SESION_SECRETO", "CLAVE_PANEL_HASH"]) vi.stubEnv(n, "");
  reiniciarEntorno();
  filas = [];
  lecturas = 0;
  ponerLectorDeClaves(async (nombres) => {
    lecturas++;
    return filas.filter((f) => nombres.includes(f.nombre));
  });
});
afterEach(() => {
  ponerLectorDeClaves(undefined);
  reiniciarEntorno();
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

const fila = (nombre: string, valor: string): Fila => ({ nombre, valor: cifrar(nombre, valor), borrada: false });

describe("hidratarEntorno", () => {
  it("en local no hace nada ni lee la base de datos", async () => {
    vi.stubEnv("CRM_ALMACEN", "archivos");
    filas = [fila("WHATSAPP_TOKEN", "t")];
    await hidratarEntorno();
    expect(lecturas).toBe(0);
    expect(process.env.WHATSAPP_TOKEN).toBe("");
  });

  it("copia las claves de la base de datos (descifradas) a process.env", async () => {
    filas = [fila("WHATSAPP_TOKEN", "EAAG-token")];
    await hidratarEntorno();
    expect(process.env.WHATSAPP_TOKEN).toBe("EAAG-token");
  });

  it("una clave de la base de datos gana a la variable del servidor; sin fila, vale la variable", async () => {
    vi.stubEnv("WHATSAPP_TOKEN", "del-servidor");
    vi.stubEnv("SESION_SECRETO", "secreto-del-servidor");
    filas = [fila("WHATSAPP_TOKEN", "de-la-base")];
    await hidratarEntorno();
    expect(process.env.WHATSAPP_TOKEN).toBe("de-la-base");
    expect(process.env.SESION_SECRETO).toBe("secreto-del-servidor");
  });

  it("si la fila desaparece, vuelve la variable del servidor (no se queda la vieja)", async () => {
    vi.stubEnv("WHATSAPP_TOKEN", "del-servidor");
    filas = [fila("WHATSAPP_TOKEN", "de-la-base")];
    await hidratarEntorno();
    filas = [];
    await hidratarEntorno({ forzar: true });
    expect(process.env.WHATSAPP_TOKEN).toBe("del-servidor");
  });

  it("la lápida quita la clave aunque el servidor la traiga (el código de alta no vuelve a valer)", async () => {
    vi.stubEnv("CODIGO_ALTA", "ABCD2345");
    filas = [{ nombre: "CODIGO_ALTA", valor: null, borrada: true }];
    await hidratarEntorno();
    expect(process.env.CODIGO_ALTA).toBeUndefined();
  });

  it("la caché evita leer la base de datos en cada petición y «forzar» la salta", async () => {
    vi.useFakeTimers();
    await hidratarEntorno();
    await hidratarEntorno();
    expect(lecturas).toBe(1);
    await hidratarEntorno({ forzar: true });
    expect(lecturas).toBe(2);
    vi.advanceTimersByTime(5_000);
    await hidratarEntorno();
    expect(lecturas).toBe(3);
  });

  it("varias peticiones a la vez comparten una sola lectura", async () => {
    await Promise.all([hidratarEntorno(), hidratarEntorno(), hidratarEntorno()]);
    expect(lecturas).toBe(1);
  });

  it("«solo» toca solo esas claves (proxy.ts)", async () => {
    filas = [fila("WHATSAPP_TOKEN", "t"), fila("SESION_SECRETO", "s")];
    await hidratarEntorno({ solo: ["SESION_SECRETO"] });
    expect(process.env.SESION_SECRETO).toBe("s");
    expect(process.env.WHATSAPP_TOKEN).toBe("");
  });

  it("una clave ilegible (otra llave) no rompe nada y deja la del servidor", async () => {
    vi.stubEnv("WHATSAPP_TOKEN", "del-servidor");
    filas = [{ nombre: "WHATSAPP_TOKEN", valor: "v1.mal.mal.mal", borrada: false }];
    const aviso = vi.spyOn(console, "warn").mockImplementation(() => {});
    await hidratarEntorno();
    expect(process.env.WHATSAPP_TOKEN).toBe("del-servidor");
    expect(aviso).toHaveBeenCalled();
    aviso.mockRestore();
  });

  it("si la base de datos falla: sigue con lo que hay, salvo en modo estricto, que lanza", async () => {
    vi.stubEnv("WHATSAPP_TOKEN", "del-servidor");
    ponerLectorDeClaves(async () => {
      throw new Error("sin conexión");
    });
    const aviso = vi.spyOn(console, "warn").mockImplementation(() => {});
    await expect(hidratarEntorno()).resolves.toBeUndefined();
    expect(process.env.WHATSAPP_TOKEN).toBe("del-servidor");
    await expect(hidratarEntorno({ forzar: true, estricto: true })).rejects.toThrow("sin conexión");
    aviso.mockRestore();
  });
});
