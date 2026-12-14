/**
 * Una cuenta de WhatsApp (WABA) puede tener varios números, y Meta avisa al webhook
 * de todos ellos. El CRM solo atiende el suyo (`WHATSAPP_PHONE_NUMBER_ID`): los
 * demás números de la cuenta (por ejemplo, uno de campañas) no se guardan ni se contestan.
 *
 * Si el aviso no dice a qué número llegó (simulador, modo prueba) o aún no hay número
 * elegido, se atiende como siempre.
 */
export function esDeMiNumero(idDelAviso: string | undefined, idPropio: string | undefined): boolean {
  const aviso = idDelAviso?.trim();
  const propio = idPropio?.trim();
  if (!aviso || !propio) return true;
  return aviso === propio;
}
