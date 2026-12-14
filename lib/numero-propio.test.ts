import { describe, expect, it } from "vitest";
import { esDeMiNumero } from "./numero-propio";

describe("esDeMiNumero: solo se atiende el número del CRM", () => {
  it("atiende los avisos de su número", () => {
    expect(esDeMiNumero("111", "111")).toBe(true);
  });
  it("ignora los avisos de otro número de la misma cuenta", () => {
    expect(esDeMiNumero("222", "111")).toBe(false);
  });
  it("sin dato del aviso (simulador, modo prueba) o sin número elegido, atiende como siempre", () => {
    expect(esDeMiNumero(undefined, "111")).toBe(true);
    expect(esDeMiNumero("222", undefined)).toBe(true);
    expect(esDeMiNumero("", "")).toBe(true);
  });
});
