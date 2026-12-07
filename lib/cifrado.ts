import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";

// Las claves guardadas en la base de datos van cifradas con AES-256-GCM: quien lea la base (una copia
// de seguridad, una cuenta de Supabase comprometida) no ve ninguna clave de Meta ni de Claude. La llave
// es CRM_CIFRADO_CLAVE, una variable del servidor que nunca entra en la base. El nombre de la clave va
// como dato autenticado: un valor copiado a otra fila ya no descifra.

const VERSION = "v1";
const MINIMO = 32;

export class ErrorCifrado extends Error {
  constructor(mensaje: string) {
    super(mensaje);
    this.name = "ErrorCifrado";
  }
}

function llave(): Buffer {
  const secreto = process.env.CRM_CIFRADO_CLAVE?.trim();
  if (!secreto) throw new ErrorCifrado("Falta CRM_CIFRADO_CLAVE en las variables de entorno del servidor");
  if (secreto.length < MINIMO) throw new ErrorCifrado(`CRM_CIFRADO_CLAVE es demasiado corta: al menos ${MINIMO} caracteres`);
  return createHash("sha256").update(secreto, "utf8").digest();
}

/** `v1.<iv>.<etiqueta>.<texto cifrado>`, todo en base64url. */
export function cifrar(nombre: string, valor: string): string {
  const iv = randomBytes(12);
  const cifrador = createCipheriv("aes-256-gcm", llave(), iv);
  cifrador.setAAD(Buffer.from(nombre, "utf8"));
  const cuerpo = Buffer.concat([cifrador.update(valor, "utf8"), cifrador.final()]);
  return [VERSION, iv.toString("base64url"), cifrador.getAuthTag().toString("base64url"), cuerpo.toString("base64url")].join(".");
}

/** Lanza ErrorCifrado si el texto no es nuestro, está manipulado o la llave es otra. */
export function descifrar(nombre: string, texto: string): string {
  const partes = texto.split(".");
  if (partes.length !== 4 || partes[0] !== VERSION) throw new ErrorCifrado("Formato de clave guardada desconocido");
  try {
    const descifrador = createDecipheriv("aes-256-gcm", llave(), Buffer.from(partes[1], "base64url"));
    descifrador.setAAD(Buffer.from(nombre, "utf8"));
    descifrador.setAuthTag(Buffer.from(partes[2], "base64url"));
    return Buffer.concat([descifrador.update(Buffer.from(partes[3], "base64url")), descifrador.final()]).toString("utf8");
  } catch (error) {
    if (error instanceof ErrorCifrado) throw error;
    throw new ErrorCifrado("No se puede descifrar la clave guardada (¿ha cambiado CRM_CIFRADO_CLAVE?)");
  }
}
