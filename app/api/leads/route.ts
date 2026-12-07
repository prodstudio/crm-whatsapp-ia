import { leerBdConConfiguracion } from "@/lib/configuracion-servidor";
import { hidratarEntorno } from "@/lib/entorno";

export const dynamic = "force-dynamic";

export async function GET() {
  await hidratarEntorno();
  return Response.json(await leerBdConConfiguracion());
}
