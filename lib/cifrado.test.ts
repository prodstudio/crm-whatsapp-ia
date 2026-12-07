import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cifrar, descifrar, ErrorCifrado } from "./cifrado";

const LLAVE = "una-llave-de-prueba-de-al-menos-32-caracteres!!";

beforeEach(() => vi.stubEnv("CRM_CIFRADO_CLAVE", LLAVE));
afterEach(() => vi.unstubAllEnvs());

describe("cifrado de las claves guardadas", () => {
  it("lo que se cifra se descifra igual, con acentos y símbolos", () => {
    for (const valor of ["EAAG-token_largo.123", "contraseña ñ ü € \"comillas\" $x", "a"]) {
      expect(descifrar("WHATSAPP_TOKEN", cifrar("WHATSAPP_TOKEN", valor))).toBe(valor);
    }
  });

  it("el texto cifrado no contiene la clave y cambia en cada cifrado", () => {
    const a = cifrar("META_APP_SECRET", "secreto-visible");
    const b = cifrar("META_APP_SECRET", "secreto-visible");
    expect(a).not.toContain("secreto-visible");
    expect(a).not.toBe(b);
    expect(a.startsWith("v1.")).toBe(true);
  });

  it("un valor copiado a otra fila ya no descifra (el nombre va autenticado)", () => {
    const c = cifrar("ANTHROPIC_API_KEY", "sk-ant-123");
    expect(() => descifrar("WHATSAPP_TOKEN", c)).toThrow(ErrorCifrado);
  });

  it("un texto manipulado no descifra", () => {
    const partes = cifrar("WHATSAPP_TOKEN", "abc").split(".");
    partes[3] = Buffer.from("otra cosa").toString("base64url");
    expect(() => descifrar("WHATSAPP_TOKEN", partes.join("."))).toThrow(ErrorCifrado);
    expect(() => descifrar("WHATSAPP_TOKEN", "basura")).toThrow(ErrorCifrado);
  });

  it("con otra llave no descifra", () => {
    const c = cifrar("WHATSAPP_TOKEN", "abc");
    vi.stubEnv("CRM_CIFRADO_CLAVE", "otra-llave-distinta-de-al-menos-32-caracteres");
    expect(() => descifrar("WHATSAPP_TOKEN", c)).toThrow(/CRM_CIFRADO_CLAVE/);
  });

  it("sin llave, o con una demasiado corta, falla con un mensaje claro", () => {
    vi.stubEnv("CRM_CIFRADO_CLAVE", "");
    expect(() => cifrar("X", "y")).toThrow(/Falta CRM_CIFRADO_CLAVE/);
    vi.stubEnv("CRM_CIFRADO_CLAVE", "corta");
    expect(() => cifrar("X", "y")).toThrow(/demasiado corta/);
  });
});
