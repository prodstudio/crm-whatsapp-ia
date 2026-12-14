# El CRM en Vercel, con Supabase

Esta guía pone el CRM en [Vercel](https://vercel.com) con la base de datos en [Supabase](https://supabase.com): sin servidor propio y sin ordenador encendido. Es la vía de la **API oficial de WhatsApp (Meta)**. El modo prueba por QR no existe aquí (necesita un proceso que no se apague).

> Estado: el código está probado con la base de datos de pruebas y compila, pero **aún no se ha desplegado en un Vercel de verdad**. Lo que conviene mirar en el primer despliegue está en el apartado 8.

## 1. Qué cambia respecto al servidor propio

| En un servidor (`DESPLEGAR.md`) | En Vercel |
| --- | --- |
| Las claves se guardan en `.env` | Se guardan **cifradas en Supabase** (tabla `claves`) |
| `agente.md` es un archivo | Es una fila de la tabla `documentos` |
| El buzón de mensajes vive en memoria | Vive en la tabla `entrantes`; se procesa con `after()` |
| Túnel de ngrok o dominio con Caddy | El dominio de Vercel: **no hace falta ngrok** |
| Copias diarias en `copias/` | Las de Supabase |
| El panel se actualiza en directo | El panel se actualiza cada 3 s (sin cronómetro en vivo) |

En Vercel el CRM se activa solo (`VERCEL=1`). Con `CRM_ALMACEN=archivos` se vuelve al comportamiento de siempre.

## 2. Supabase

1. Crea un proyecto en Supabase. Elige la región más cercana a la de Vercel.
2. **Connect → Transaction pooler** (puerto **6543**). Copia la cadena y cambia `[YOUR-PASSWORD]` por la contraseña de la base de datos. Si lleva símbolos como `@`, `#` o `/`, cámbialos por su código (`%40`, `%23`, `%2F`) o pon una contraseña sin ellos.
3. No hace falta crear tablas: se crean solas la primera vez, todas con RLS activado (la API pública de Supabase no puede leer nada).

Usa el pooler de transacciones (puerto 6543): ni la conexión directa (sin IPv4 desde Vercel) ni el de sesiones (5432), que admite muy pocos clientes a la vez (15 en el plan pequeño) y se llena con varias instancias de Vercel. El CRM nunca manda a una conexión una consulta mientras tiene otra en marcha: con este pooler, a veces no se contesta.

## 3. Variables de entorno en Vercel

| Variable | Valor |
| --- | --- |
| `SUPABASE_DB_URL` | La cadena del paso 2 (puerto 6543). |
| `CRM_DOMINIO` | Tu dominio **sin** `https://`, por ejemplo `crm.tunegocio.com`. Tiene que ser el que usas en el navegador. |
| `CRM_CIFRADO_CLAVE` | Una cadena larga y aleatoria (mínimo 32 caracteres): `openssl rand -base64 32`. **No la cambies después**: las claves guardadas dejarían de poder leerse. Guárdala en tu gestor de contraseñas. |
| `CODIGO_ALTA` | Un código de un solo uso para crear la contraseña del panel, por ejemplo 8 caracteres de `ABCDEFGHJKLMNPQRSTUVWXYZ23456789`. |

Opcionales: `MODELO`, `NOMBRE_NEGOCIO`, `TELEFONO_COMERCIAL`. Con `CRM_WEB_OCULTA=1`, la portada y el formulario también piden la contraseña del panel (para cuando la web aún no se ha publicado); el webhook sigue abierto para Meta. Para publicarla, quita la variable y vuelve a desplegar. **No pongas** `PUERTO`, `NGROK_*`, `CRM_URL_PUBLICA` ni `BD_LOCAL`.

Las claves de Claude y de Meta **no** son variables: se pegan en el CRM (paso 6) y quedan cifradas en Supabase.

## 4. Desplegar

1. En Vercel: **Add New → Project** e importa este repositorio. Framework: Next.js (se detecta solo, con pnpm).
2. Pon las variables del paso 3 y despliega.
3. En **Settings → Domains** añade tu dominio y apunta el DNS donde Vercel te diga. Usa el dominio de producción, no la dirección `*.vercel.app` de cada despliegue.
4. **Deployment Protection:** Meta tiene que poder llamar a `https://tudominio/webhook`. Con tu dominio de producción lo normal es que funcione; si Vercel te pide iniciar sesión al abrir esa dirección sin estar conectado, desactiva la protección para producción.
5. Región de las funciones: la misma que Supabase (**Settings → Functions**).

## 5. La primera vez

1. Abre `https://tudominio/entrar`.
2. Escribe el **código de alta** (`CODIGO_ALTA`) y elige tu contraseña (mínimo 10 caracteres). El código sirve una sola vez: después puedes borrarlo de las variables de Vercel.
3. Dentro, la **Puesta en marcha** te guía: tu negocio, Claude y WhatsApp.

## 6. Conectar con Meta

Es el método oficial del vídeo de AILINK («Método oficial WhatsApp»), con una diferencia: **no hay token de ngrok**. De los tres códigos que pide, solo hacen falta dos.

1. En el CRM, **Puesta en marcha → WhatsApp oficial**.
2. Pega la **clave de Claude** (platform.claude.com → Claves de API).
3. Consigue en Meta el **token permanente** (usuario del sistema con rol Admin → Generar token, caducidad «nunca», permisos *Management* y *Messaging*) y la **clave secreta de la app** (Configuración de la app → Básica).
4. Pulsa **Conectar**. El CRM encuentra tu cuenta y tu número, suscribe la app, apunta el webhook a `https://tudominio/webhook` y comprueba la firma.
5. **Publica la app** en Meta (con la URL de tu política de privacidad). Sin eso, Meta no manda ni un mensaje.
6. Añade tu móvil como destinatario del número de prueba y escribe «hola».

**Si tu cuenta de WhatsApp ya tiene otros números** (por ejemplo, uno de campañas), lo más limpio es poner el del CRM en una cuenta de WhatsApp aparte y dar al usuario del sistema acceso solo a esa. Aun así, el CRM solo atiende el número que eliges al conectar: los mensajes que lleguen a los demás números de la cuenta no se guardan ni se contestan.

Para un cliente real: número propio verificado, PIN, método de pago y verificación del negocio, como explica el vídeo.

## 7. Cuánto cuesta

Vercel y Supabase tienen planes gratuitos con límites; mira sus páginas para el precio actual. Además, Meta cobra cada mensaje que se entrega según su categoría y país, y Claude se paga por uso.

**Tiempo de las funciones.** Contestar a un cliente (pensar la respuesta, transcribir un audio, esperar el turno) puede tardar. El webhook pide hasta 300 s (`maxDuration` en `app/webhook/route.ts`). Si tu plan de Vercel admite menos, baja ese valor; con menos de 60 s alguna respuesta larga podría cortarse.

## 8. Qué mirar en el primer despliegue

- **El panel pide contraseña en bucle:** `proxy.ts` lee la sesión de Supabase en cada petición. Si en tu entorno no puede conectarse, define `SESION_SECRETO` (una cadena larga aleatoria) y `CLAVE_PANEL_HASH` como variables de Vercel; el CRM las usa como respaldo.
- **«Falta CRM_DOMINIO»** en los registros: añade la variable y vuelve a desplegar.
- **Meta no verifica el webhook (403):** abre `https://tudominio/webhook` en el navegador (debe responder «Token incorrecto», no pedirte iniciar sesión).
- **Un mensaje no recibe respuesta:** mira los registros de Vercel. Si una función se cortó a mitad, el mensaje se contesta con el siguiente que escriba ese cliente.

## 9. Límites conocidos

- Sin modo prueba por QR.
- El aviso «el asistente está escribiendo» y el cronómetro en vivo de las llegadas no se ven: el panel se actualiza por sondeo.
- El indicador «Meta avisa» de Ajustes → Conexiones puede tardar un poco en ponerse en verde (se calcula por instancia y con la API de Meta).
- Los mensajes de un cliente se procesan de uno en uno en todo el CRM (para que dos conversaciones no cojan el mismo hueco de cita). Con mucho volumen habría que repartirlo.
- Cambiar `CRM_CIFRADO_CLAVE` obliga a volver a pegar todas las claves.
