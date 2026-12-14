# Boletería: operación diaria, impresión, descuentos, coches y venta sin internet

Implementa el documento «Panamericano · Implementación con Claude Code» (14/12/2026), en el orden que pide su sección 0.
Todo lo decide la base (funciones con permisos); las pantallas solo muestran y piden. Nada de horarios, coches, cupos ni tarifas
queda escrito en el código: sale del contenido de la web (Panel) y de las tablas nuevas.

**Estado:** en la rama `claude/project-thread-ftdr7n`. **No está aplicado en producción** ni publicado en la web.

## Archivos

| Archivo | Qué es |
|---|---|
| `supabase/respaldar-2026-12-14-antes-de-boleteria.sql` | Respaldo dentro de la base (esquema `respaldo_20261214`). Va **antes** de todo. |
| `supabase/actualizar-2026-12-14-boleteria-operacion.sql` | La actualización. Solo agrega; no borra datos. Se puede correr dos veces. |
| `supabase/cotejo-2026-12-14-horarios-directos.sql` | Horarios: solo directos, Perico, retiradas. **Lo aprueba la empresa** antes de correrlo. |
| `supabase/revertir-2026-12-14-boleteria-operacion.sql` | Volver atrás (usa el respaldo). |
| `src/boleteria/*`, `public/sw-boleteria.js` | Pantalla de boletería. |
| `src/erp/views-operacion.js` | ERP: Ventanillas, Cajas, Descuentos, Coches y diagramación, Venta sin internet. |
| `gps-server/test/operacion.test.mjs`, `cotejo.test.mjs` | Pruebas de aceptación (tabla del documento). |
| `tools/concurrencia/probar.sh`, `tools/revertir/probar.sh` | Pruebas en un PostgreSQL 16 real (dos sesiones a la vez; volver atrás). |
| `evidencia/2026-12-14-boleteria/` | Salidas reales de las pruebas. |

## Cómo se activa (cuando Diego dé el OK)

1. Supabase > SQL Editor: `respaldar-2026-12-14-antes-de-boleteria.sql`. Muestra cuántas funciones, reglas y filas guardó.
2. `actualizar-2026-12-14-boleteria-operacion.sql`.
3. **En el mismo momento**, publicar la web de esta rama (merge a `main`). La venta de boletería cambió de forma (ahora pide caja abierta y
   ventanilla): la pantalla vieja de `/boleteria` deja de poder vender con la base nueva, y la nueva no funciona con la base vieja.
   La reserva por la web pública no cambia.
4. ERP → Ventanillas: crear las ventanillas de cada boletería y asignar los usuarios. ERP → Usuarios y permisos: dar los permisos
   nuevos (el perfil «Administración» ya los trae).
5. Con la aprobación de la empresa: `cotejo-2026-12-14-horarios-directos.sql` (primero el paso 1, que solo muestra qué ventas futuras
   quedan en salidas retiradas).
6. Opcional, después: cargar coches (ERP → Coches), prender «Coche obligatorio», preparar equipos para vender sin internet.

Las tres reglas que cambian la oferta arrancan **apagadas** y se prenden en Panel → Reservas: *Solo directos* (`booking.directOnly`),
*Coche obligatorio* (`booking.requireCoach`) y *Venta sin internet* (`booking.offlineEnabled`).

## Qué cambia, por bloque del documento

### 1. Venta e impresión
- Vender y imprimir son dos pasos. `bol_sell` emite y cobra en una transacción; la impresión se registra aparte (`ticket_prints`:
  pedido / salió / no salió). Si se cancela la impresión o se desconecta la impresora, el boleto ya existe una sola vez.
- Reimprimir (`bol_reprint`) imprime **el mismo boleto, mismo número y mismo código**, queda registrado con quién y cuándo, y solo
  desde la propia ventanilla (o un supervisor).
- El precio lo pone la base: el boletero no puede cambiarlo ni descontar sin autorización.
- Papel 80 mm, 58 mm o A4, configurable por equipo (Equipo → Impresora), con impresión de prueba.

### 2. Operación diaria
- **Ventanillas** (`bol_windows`) con sus usuarios. Cada usuario abre **su caja** en una ventanilla asignada, con fondo inicial.
  Sin caja abierta no se vende. El cierre muestra esperado, contado y diferencia, y no deja cerrar con QR pendientes o ventas sin
  internet sin conciliar. Dos turnos superpuestos no se mezclan; el turno nuevo no arrastra nada.
- **Alcance por ventanilla en el servidor:** la ventanilla B no ve ni opera ventas, cajas ni reportes de la A, aunque tenga el número.
- **Usuario desactivado:** la base rechaza sus operaciones al instante, aunque tenga la sesión abierta; sus registros quedan.
- **Bloqueo de asientos** sin ser administrador: estado propio («bloqueado»), no genera boleto, venta ni movimiento de caja, queda
  registrado. Lo libera quien bloqueó o un supervisor. No vence solo.
- **Descuentos de 2 a 5 pasajes:** el boletero pide, un administrador (permiso «Autorizar descuentos») aprueba monto o porcentaje.
  El código es de 16 caracteres (`XXXX-XXXX-XXXX-XXXX`, alfabeto de 32 símbolos, 80 bits de azar criptográfico); la base guarda solo
  la huella, nunca el código en claro, y una huella no se repite nunca. Se muestra **una sola vez** al que aprueba. Queda atado al
  pedido, la ventanilla, la caja, el viaje y los asientos; vence (60 minutos por defecto); 5 intentos fallidos en 15 minutos bloquean;
  se consume dentro de la misma transacción de la venta (dos ventas a la vez con el mismo código: como máximo una); historial completo;
  revocar y reemitir; al anular la venta, el descuento queda revertido en el historial.

### 3. Servicios y coches
- **Solo directos, de terminal a terminal**, cotejando por recorrido y sentido, nunca por hora suelta. Ida Jujuy → La Quiaca: 00:15,
  02:15, 09:30, 13:15, 15:00, 20:10. Retiradas de la ida: 10:45, 11:00, 14:15, 17:00, 18:00, 19:00, 23:00 (siguen en la lista para no
  perder el historial). Vuelta: 03:00, 09:20, 13:15, 14:15, 16:00 (la 14:15 de la vuelta sigue).
- **Perico** como parada anterior al origen: 23:15 del día anterior (coche de las 00:15) y 01:15 (coche de las 02:15). Es el mismo
  viaje y el mismo inventario que la salida de Jujuy. Se vende desde boletería, no desde la web.
- **Catálogo de coches** (pisos, numeración, ventanilla/pasillo) y **diagramación** por salida (coche, chofer, guarda). Un coche
  sin validar queda «pendiente». Cambiar de coche con pasajes vendidos o bloqueados **no libera nada**: marca conflicto para revisar.

### 4. Contingencia (venta sin internet)
- Cupos exclusivos por equipo, apartados de antemano (no se venden por otro lado). La venta sin internet se guarda en el equipo
  (IndexedDB, almacenamiento persistente) **antes** de imprimir, con número local. Solo efectivo, sin descuentos ni bloqueos.
- Al volver internet se sincroniza: idempotente (una venta mandada dos veces queda una sola), lo que no concilia queda «en revisión»
  y nunca se mueve un asiento solo. Los cupos no usados no se liberan automáticamente.
- Apagada en el servidor hasta prender `booking.offlineEnabled`.

## Pruebas (comandos y resultados reales, 14/12)

- `node --test gps-server/test/<archivo>` uno por uno: **153 pruebas en 17 archivos, 0 fallas** (detalle en `evidencia/2026-12-14-boleteria/todas-las-pruebas.txt`;
  `server.e2e.test.mjs` no corre en este entorno porque abre puertos de red y se cuelga: no tiene que ver con estos cambios).
- `operacion.test.mjs`: 16/16, sobre una réplica de producción del 13/12 + usuarios y permisos + auditoría + esta actualización.
- Concurrencia en PostgreSQL 16 real, dos sesiones a la vez: venta y bloqueo del mismo asiento → una sola operación viva;
  dos ventas con el mismo código → una sola, el código queda «usada» y no aparece en claro en la base.
- Cotejo: aplicado dos veces sobre una copia de lo publicado hoy en producción → mismo resultado, 00:15 y 02:15 una sola vez;
  la boletería y la web ofrecen exactamente los directos (`cotejo.test.mjs` 5/5).
- Volver atrás en PostgreSQL 16 real: respaldo → actualización → datos ficticios → revertir: funciones y permisos **idénticos** a
  antes, mismas tablas, lo cargado queda copiado en `respaldo_20261214`, el bloqueo se libera y la venta sigue.
- `npm run build`: compila.

## Lo que no se pudo probar acá

- **Impresoras reales** y la pantalla en un navegador: en este entorno no hay navegador. La lógica está probada en el servidor;
  falta probar en la PC de la boletería: cancelar la impresión, desenchufar la impresora, reimprimir.
- **Venta sin internet en una PC real** (cortar la red, reiniciar la PC, sincronizar, ver que no duplique). El documento pide esta
  prueba antes de prender `booking.offlineEnabled` en producción.

## Decisiones tomadas (defaults seguros, se pueden cambiar)

- Bloqueo: lo libera quien bloqueó o un supervisor (`boleteria.supervisar`); no vence solo.
- Código de descuento: lo ve una vez el administrador que aprueba y él se lo pasa al boletero (el canal está «a definir»). Vence a los
  60 minutos (`booking.discountMinutes`, entre 5 y 1440). Tope opcional `booking.discountMaxPct`. Sin tarifa publicada no hay descuento.
- Sin internet: solo efectivo (`booking.offlineMethods`), paquete válido 12 horas (`booking.offlineHours`).
- Sin diagramación cargada se usa el plano provisorio del servicio, salvo que se prenda «Coche obligatorio».
- La app del guarda (a bordo) sigue como estaba.
- Con «Solo directos» prendido dejan de ofrecerse también Iruya, Yrigoyen, El Aguilar y las salidas desde Tilcara (no son directos).

## A definir con la empresa

- La vuelta lq-jj de las 13:15: el PDF dice 13:20 y la web 13:15. Queda 13:15.
- Página 2 del PDF (20:10, 21:30, 22:30, 23:30, 00:45): sin confirmar; la 20:10 sigue como directo con las horas ya cargadas.
- Tarifa Perico → La Quiaca (sin ella, el boletero escribe el precio y la venta sin internet desde Perico no es posible).
- Vuelta hasta Perico (18:30, 19:30, 21:30 en la pág. 1): no se habilitó en esta etapa.
- Planilla real de coches (pisos y numeración) y diagramación: no se inventa; se carga en ERP → Coches cuando la pasen.
- Cómo le llega el código de descuento al boletero.
- Qué hacer con las ventas futuras en salidas retiradas (el paso 1 del cotejo las lista; no se cancelan solas).
