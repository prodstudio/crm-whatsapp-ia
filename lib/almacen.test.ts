import { describe, expect, it } from "vitest";
import { almacenEnBd } from "./almacen";

describe("almacenEnBd", () => {
  it("en local (sin Vercel) son archivos", () => {
    expect(almacenEnBd({})).toBe(false);
  });
  it("en Vercel es la base de datos", () => {
    expect(almacenEnBd({ VERCEL: "1" })).toBe(true);
  });
  it("CRM_ALMACEN manda sobre VERCEL, en los dos sentidos", () => {
    expect(almacenEnBd({ CRM_ALMACEN: "bd" })).toBe(true);
    expect(almacenEnBd({ VERCEL: "1", CRM_ALMACEN: "archivos" })).toBe(false);
    expect(almacenEnBd({ CRM_ALMACEN: " BD " })).toBe(true);
  });
});
