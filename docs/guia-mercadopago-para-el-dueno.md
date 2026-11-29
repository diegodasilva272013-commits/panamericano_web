# Mercado Pago para la web y las boleterías de Panamericano

**Para:** el titular de la cuenta de Mercado Pago de Panamericano de Jujuy S.A.
**Tiempo:** unos 15 minutos, desde una computadora.
**Qué se logra:** que los pasajes que se venden por la web y con el QR de las boleterías se cobren con Mercado Pago, y que el sistema confirme cada pago solo.

---

## Antes de empezar

- Usá **la cuenta de Mercado Pago de la empresa**, la que recibe la plata de los pasajes. La plata va a esa cuenta, nunca a la cuenta de quien programa la web.
- Entrá desde una computadora, no desde el celular.
- Lo que vas a obtener son **dos claves**. Funcionan como la contraseña de la cuenta para cobrar: **no las mandes por WhatsApp ni por mail**. Más abajo te explico cómo compartirlas de forma segura.

---

## Paso 1 · Entrar al panel de desarrolladores

1. Abrí **https://www.mercadopago.com.ar/developers/panel/app** e iniciá sesión con la cuenta de la empresa.
2. Vas a ver la sección **"Tus integraciones"**.

## Paso 2 · Crear la aplicación

1. Tocá **"Crear aplicación"** y elegí **crearla manualmente**.
2. Nombre: `Panamericano web`.
3. Si te pregunta qué vas a integrar, elegí **pagos online** con **Checkout Pro** (el pasajero paga en la pantalla de Mercado Pago).
4. Aceptá los términos y creala.

## Paso 3 · Activar las credenciales de producción

1. Dentro de la aplicación, arriba hay un selector con dos opciones: **"Prueba"** y **"Producción"**. Elegí **"Producción"**.
2. Si Mercado Pago pide activar las credenciales de producción, completá lo que pregunta: el rubro (transporte de pasajeros) y el sitio web, `https://panamericanoweb.vercel.app`.
3. Vas a ver **"Credenciales"**. La que se usa es el **Access Token**, un texto largo que empieza con `APP_USR-`. La "Public Key" no hace falta.

## Paso 4 · Configurar el aviso automático de pagos (Webhooks)

Con este aviso, Mercado Pago le confirma a la web cada pago apenas se hace.

1. En el menú de la izquierda de la aplicación: **"Webhooks" → "Configurar notificaciones"**.
2. En **"URL modo producción"** pegá exactamente esto:
   `https://panamericanoweb.vercel.app/api/webhooks/mp`
3. En eventos, marcá **solo "Pagos"**.
4. Tocá **"Guardar"**.
5. Al guardar, Mercado Pago genera una **"clave secreta"**. Es la segunda clave que necesitamos. Se ve en esa misma pantalla.

## Paso 5 · Pasar las dos claves de forma segura

Necesitamos estas dos:

| Qué | Dónde está | Cómo empieza |
|---|---|---|
| **Access Token de producción** | Credenciales, en modo "Producción" | `APP_USR-` |
| **Clave secreta de Webhooks** | Webhooks → Configurar notificaciones | (texto largo) |

Elegí una de estas dos formas:

- **La mejor:** en **"Credenciales"** (en modo "Producción") usá **"Compartir credenciales"**, en la sección para compartirlas con un desarrollador, e invitá al mail de quien programa la web. Así no viajan por chat.
- **O** las cargamos juntos en una videollamada, compartiendo pantalla, directamente en el servidor de la web. Las claves nunca quedan escritas en un chat.

---

## Lo que hace quien programa la web (no te ocupa a vos)

- Cargar las dos claves en el servidor de la web (Vercel): `MP_ACCESS_TOKEN` y `MP_WEBHOOK_SECRET`.
- Pedirte que cargues en el panel de la web las **tarifas de cada tramo**. Sin tarifa no se puede cobrar online.
- Definir cuántos minutos queda reservado un asiento mientras el pasajero paga (por ejemplo, 20).
- Hacer **una compra real chica de prueba** y devolverla, para confirmar que el pago entra, el asiento se confirma solo y la devolución se registra.

## Bueno saber

- **Comisiones y plazo de cobro:** los pone Mercado Pago según el plazo de acreditación que elijas en tu cuenta. Conviene revisarlo en la cuenta antes de empezar a cobrar.
- **Si alguna vez una clave se filtra:** en el panel se pueden **renovar** las credenciales y **"Restablecer"** la clave secreta de Webhooks. Después hay que avisar para cargar las nuevas en la web.
- **Mercado Pago de siempre del local:** si en una boletería cobran con el QR o el link que ya usan, eso sigue igual. El vendedor solo anota el número de operación en el sistema. Esto no necesita ninguna clave.
