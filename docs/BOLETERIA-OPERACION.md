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
| `supabase/cotejo-2026-12-14-horarios-directos.sql` | Horarios y tarifas 2026 (planilla aprobada por la empresa el 14/12): solo directos, Perico, tarifas por tramo; todo lo demás retirado. Reemplaza a `horarios-directos.sql` (no volver a correr ese). |
| `supabase/actualizar-2026-12-15d-perico-0115.sql` | Corrige el embarque de Perico del viaje de Jujuy 02:15 a 01:15. Aplicar después del cotejo; no crea otro viaje. |
| `supabase/actualizar-2026-12-14b-facturacion-por-ventanilla.sql` | Nombres de ventanillas para Gestión y cobros de caja protegidos. |
| `supabase/verificar-2026-12-14-boleteria.sql` | Verificación después del pase (solo lectura): 21 chequeos, todos tienen que dar `true`. |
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
5. `cotejo-2026-12-14-horarios-directos.sql` (la planilla ya está aprobada). Su paso 1 solo muestra las ventas futuras que quedan fuera
   de la planilla; el 14/12 había una sola reserva futura viva y está dentro de la planilla. Si algo no coincide, el script se cancela solo.
6. `verificar-2026-12-14-boleteria.sql`: todo `true`.
7. Opcional, después: cargar coches (ERP → Coches), prender «Coche obligatorio», preparar equipos para vender sin internet.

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
- **Ventanillas que venden pasajes de todas las localidades (2026-12-15c):** cada ventanilla vende, por regla, los pasajes que suben en
  su boletería. Con la opción «Qué pasajes vende → Los de todas las localidades» (Gestión → Ventanillas, `bol_windows.sells_all`)
  vende también los que suben en cualquier otra parada: arriba de la lista de salidas elige «Sube en» (Perico, Tilcara, La Quiaca…).
  La venta, el boleto, el cobro y la caja quedan en esa ventanilla (su boletería y su facturación); no ve ventas ni cajas de otras.
  Se prendió en las ventanillas de San Salvador de Jujuy (pedido de la empresa). Horarios, directos, tarifas, asientos por coche y
  descuentos siguen iguales. Base: `supabase/actualizar-2026-12-15c-boleterias-venden-todo.sql` (volver atrás:
  `revertir-2026-12-15c-boleterias-venden-todo.sql`; prueba que no deja nada: `prueba-boleterias-venden-todo-2026-12-15c.sql`).
- **Usuario desactivado:** la base rechaza sus operaciones al instante, aunque tenga la sesión abierta; sus registros quedan.
- **Bloqueo de asientos** sin ser administrador: estado propio («bloqueado»), no genera boleto, venta ni movimiento de caja, queda
  registrado. Lo libera quien bloqueó o un supervisor. No vence solo.
- **Descuentos sin tope de pasajes (2026-12-15):** el boletero elige los asientos que quiera (1 o más, hasta el coche entero) y escribe
  el precio por pasaje que quiere cobrar; un administrador (permiso «Autorizar descuentos») lo aprueba tal cual o lo cambia
  (precio por pasaje, monto o porcentaje). Sin autorización, una venta lleva hasta 20 asientos; con el descuento autorizado, los
  que se aprobaron. Base: `supabase/actualizar-2026-12-15-descuentos-libres.sql` (volver atrás: `revertir-2026-12-15-descuentos-libres.sql`;
  prueba que no deja nada: `prueba-descuentos-libres-2026-12-15.sql`).
- **Aprobación sin pasar códigos (2026-12-15b):** el administrador aprueba en Gestión → Descuentos (le llega un aviso y la insignia del
  menú con los pedidos esperando) y la autorización queda habilitada directamente en la caja de la ventanilla que la pidió. A la
  ventanilla le llega el aviso «descuento aprobado» en su pantalla y el descuento se aplica solo a esa venta. No se ve ni se copia
  ningún código: sigue siendo de un solo uso, atado a esa ventanilla, caja, salida, tramo y asientos, con vencimiento y auditoría.
  Lo de abajo sobre el código de 16 caracteres quedó como secreto interno (solo su huella en la base). Base:
  `supabase/actualizar-2026-12-15b-descuentos-sin-codigo.sql` (volver atrás: `revertir-2026-12-15b-descuentos-sin-codigo.sql`;
  prueba: `prueba-descuentos-sin-codigo-2026-12-15b.sql`).
  El código es de 16 caracteres (`XXXX-XXXX-XXXX-XXXX`, alfabeto de 32 símbolos, 80 bits de azar criptográfico); la base guarda solo
  la huella, nunca el código en claro, y una huella no se repite nunca. Se muestra **una sola vez** al que aprueba. Queda atado al
  pedido, la ventanilla, la caja, el viaje y los asientos; vence (60 minutos por defecto); 5 intentos fallidos en 15 minutos bloquean;
  se consume dentro de la misma transacción de la venta (dos ventas a la vez con el mismo código: como máximo una); historial completo;
  revocar y reemitir; al anular la venta, el descuento queda revertido en el historial.

### 3. Servicios y coches
- **Horarios y tarifas 2026** (planilla «horarios y tarifas 2026.XLS» de la empresa, con sus tres imágenes; coinciden):
  - Ida Jujuy → La Quiaca: 00:15, 02:15, 09:30, 13:15, 15:00 y 20:10, con paradas en Tilcara, Humahuaca y Abra Pampa.
    Purmamarca y Maimará no figuran: los directos no entran.
  - **Edición desde la web:** Panel → Horarios de salida → servicio → Datos del servicio. En «Paradas, en orden de viaje» se agrega o mueve una localidad, y en «Horario de paso por salida» se completan las horas de cada coche. Para los coches que continúan desde La Quiaca, la hora en Perico hace que el cuadro muestre Perico de destino; con «no» finalizan en San Salvador de Jujuy. Panel → Textos → Horarios → «Nombre visible de San Salvador de Jujuy» cambia el rótulo sin renombrar la localidad en las reservas. Al terminar, «Guardar y publicar».
  - **Perico** (parada anterior al origen): sube a las 23:15 del día anterior (coche de las 00:15) y a las **01:15** (coche de las 02:15, corrección posterior al cotejo).
    Es el mismo viaje y el mismo inventario que la salida de Jujuy. Las otras salidas no pasan por Perico.
  - Vuelta La Quiaca → Jujuy: 03:00 (no entra en Tilcara), 09:20, **13:20** (la planilla manda; la 13:15 de la web queda retirada),
    14:15 y 16:00. La 13:20, la 14:15 y la 16:00 siguen hasta Perico (18:30, 19:30, 21:30).
  - **Tarifas por tramo** (`route.pairFares`), las 14 de la planilla. La planilla aclara que el importe es el mismo sin importar en
    cuál de las localidades se inicie el viaje: la vuelta lleva el mismo importe para el mismo par (La Quiaca → Jujuy $ 27.000,
    La Quiaca → Perico $ 30.000). Jujuy ↔ Perico no tiene tarifa: no se vende.
  - Con «Solo directos», se venden **solo esas salidas y solo los tramos con tarifa**. Se editan en Panel → Horarios → el servicio →
    «Tarifas por tramo (planilla de la empresa)». Un servicio sin tarifas por tramo vende solo de terminal a terminal.
  - Todo lo demás (otras salidas de Jujuy ↔ La Quiaca, Iruya, Hipólito Yrigoyen, Mina El Aguilar, salidas desde Tilcara, Perico por
    Palpalá) queda retirado: sigue en la lista de salidas, así el historial, las ventas hechas y los reportes no cambian.
  - Cambio respecto del documento de implementación: el documento pedía no vender tramos intermedios; la planilla de la empresa,
    que es posterior y manda, tiene tarifa para cada tramo entre terminales (por ejemplo Tilcara → Humahuaca $ 4.500), y esos se venden.
- **Catálogo de coches** (pisos, numeración, ventanilla/pasillo) y **diagramación** por salida (coche, chofer, guarda). Un coche
  sin validar queda «pendiente». Cambiar de coche con pasajes vendidos o bloqueados **no libera nada**: marca conflicto para revisar.

### Facturación por ventanilla (actualizar-2026-12-14b-facturacion-por-ventanilla.sql)
- Cada boletero ve solo su ventanilla: su historial, su caja del día y sus cajas. La administración (o quien tenga «Ver ventas de
  boletería») ve todas. Lo decide la base, no la pantalla.
- Cada venta deja su cobro en la facturación general con boletería, ventanilla y caja. En Gestión:
  - **Cobros:** filtros «Dónde» (web, cada boletería, a bordo, registrado en Gestión) y «Ventanilla», columna «Dónde» y en el Excel.
  - **Finanzas:** tabla «Cobrado por canal y ventanilla» del mes, con cada forma de pago; la suma da el total cobrado.
  - **Ventas de boletería:** filtro y columna de ventanilla, descuento por boleto, y en el Excel.
  - **Libro de caja:** cada cobro dice dónde entró.
- Los cobros de una caja de boletería no se borran ni se cambian desde Cobros o la ficha de la reserva (cambiarían la caja del
  turno). Se devuelve anulando el boleto, y la devolución queda en la caja de quien anula.

### 4. Contingencia (venta sin internet)
- Cupos exclusivos por equipo, apartados de antemano (no se venden por otro lado). La venta sin internet se guarda en el equipo
  (IndexedDB, almacenamiento persistente) **antes** de imprimir, con número local. Solo efectivo, sin descuentos ni bloqueos.
- Al volver internet se sincroniza: idempotente (una venta mandada dos veces queda una sola), lo que no concilia queda «en revisión»
  y nunca se mueve un asiento solo. Los cupos no usados no se liberan automáticamente.
- Apagada en el servidor hasta prender `booking.offlineEnabled`.

## Pruebas (comandos y resultados reales, 14/12)

- `node --test gps-server/test/<archivo>` uno por uno: **158 pruebas en 18 archivos, 0 fallas** (detalle en `evidencia/2026-12-14-boleteria/todas-las-pruebas.txt`;
  `server.e2e.test.mjs` no corre en este entorno porque abre puertos de red y se cuelga: no tiene que ver con estos cambios).
- `operacion.test.mjs`: 16/16, sobre una réplica de producción del 13/12 + usuarios y permisos + auditoría + esta actualización.
- Concurrencia en PostgreSQL 16 real, dos sesiones a la vez: venta y bloqueo del mismo asiento → una sola operación viva;
  dos ventas con el mismo código → una sola, el código queda «usada» y no aparece en claro en la base.
- Horarios y tarifas 2026: el script corrido dos veces sobre una copia de lo publicado hoy en producción da lo mismo. `cotejo.test.mjs`
  (7/7) compara salida por salida y tramo por tramo con la planilla, en la boletería, en la web y en la base (cobra $ 9.000, $ 4.500,
  $ 27.000, $ 30.000; rechaza Purmamarca, la 13:15 de vuelta, las retiradas y los otros servicios).
- Ensayo completo del pase (`tools/revertir/probar-pase.sh`, PostgreSQL 16 real): respaldo → actualización → planilla →
  verificación con los 21 chequeos en `true` (`evidencia/2026-12-14-boleteria/ensayo-pase-a-produccion.txt`).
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

- La web vende desde Jujuy y desde La Quiaca (los orígenes de cada servicio). Subir en Perico, Tilcara, Humahuaca o Abra Pampa se vende
  en la boletería de ese lugar (para Perico hace falta crear su ventanilla) o un administrador.
- Planilla real de coches (pisos y numeración) y diagramación: no se inventa; se carga en ERP → Coches cuando la pasen.
- Cómo le llega el código de descuento al boletero.
