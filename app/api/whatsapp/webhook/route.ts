// Misma ruta con otro nombre, para quien ya tenga el webhook de Meta configurado así.
// La configuración de segmento no se hereda al reexportar: va aquí también, con el mismo valor.
export const maxDuration = 300;
export { GET, POST } from "@/app/webhook/route";
