# Usuarios y permisos

Un solo lugar para crear usuarios y decidir qué puede ver o hacer cada persona en **todas** las aplicaciones:
Gestión (`/erp`), el panel de la web (`/admin`), Boletería (`/boleteria`) y A bordo (`/guarda`).

- **Dónde se maneja:** Gestión → Administración → **Usuarios y permisos**.
- **Por dónde entra cada persona:** `/entrar`, con su usuario (sin @) o su email y su contraseña. La pantalla le pregunta a la base a qué aplicaciones puede entrar y la lleva ahí (si puede entrar a una sola, va directo). `/erp` y `/admin` también aceptan usuario o email.
- **Nada está fijo en el código:** el catálogo de permisos, los perfiles y lo que tiene cada persona son datos de la base y se cambian desde la pantalla. La base es la que decide (reglas RLS y funciones); las pantallas solo esconden lo que la persona no puede usar.

## Cómo se arma lo que puede hacer una persona

1. **Perfiles.** Un perfil es un grupo de permisos con nombre (por ejemplo «Reservas» u «Operaciones»). Una persona puede tener varios: se suman. Cambiar un perfil cambia al instante a todas las personas que lo tienen.
2. **Permisos uno por uno.** Para casos especiales, en la ficha de la persona cada permiso tiene tres opciones: *Según el perfil*, *Dar aparte* o *Quitar*.
   - Al **dar** un permiso se suman solos los que necesita (por ejemplo, «Registrar y borrar cobros» trae «Ver cobros» y «Ver reservas»).
   - Al **quitar** un permiso se quitan también los que dependen de él (quitar «Ver reservas» quita editar, borrar, cerrar salidas, registrar cobros y cupos).
   - Quitar gana sobre dar y sobre los perfiles.
3. **Venta.** Aparte de los permisos, se elige si la persona **no vende**, **vende en una boletería** (mostrador, `/boleteria`) o **vende y controla a bordo** (`/guarda`). Para vender, el usuario tiene que ser sin @.
4. **Administrador general.** Las cuentas de la tabla `admins` (las que ya existían) pueden todo, en todas las aplicaciones. Solo otro administrador general puede nombrar o sacar uno.
5. **Bloquear.** Un usuario bloqueado no entra a ninguna aplicación ni vende, aunque tenga perfiles. Sus ventas y registros quedan como están. Se desbloquea con el mismo botón y vuelve a tener lo que tenía.

La pantalla muestra en vivo, mientras se edita, el resultado («Va a poder 7 de 20 cosas», a qué aplicaciones entra y de dónde sale cada permiso). Esa cuenta es la misma que hace la base: una prueba la compara en 300 combinaciones.

## Reglas de seguridad (las aplica la base, no la pantalla)

- Para ver la pantalla hace falta **Ver usuarios y permisos**; para cambiar algo, **Administrar usuarios y permisos**.
- **Nadie da lo que no tiene:** no se puede dar un perfil o un permiso que uno mismo no tiene, ni armar un perfil con permisos propios de otro.
- **Nadie se cambia a sí mismo:** los permisos propios los cambia otra persona.
- **Solo se cambia a quien puede menos:** a alguien que puede hacer cosas que uno no puede (o a un administrador general) solo lo cambia alguien con más permisos.
- Crear usuarios, cambiar contraseñas y bloquear pasan por el servidor (`/api/users`), que usa la clave de servicio y repite estas mismas comprobaciones. Las contraseñas no se guardan ni se registran en ningún lado: se muestran una sola vez al crearlas o cambiarlas.
- Las tablas nuevas (`acc_*`) no se pueden leer ni escribir directo desde el navegador: todo pasa por funciones que comprueban el permiso.
- **Registro de cambios:** cada alta, cambio de perfil o permiso, cambio de venta, contraseña, bloqueo y nombramiento queda en la pestaña *Registro de cambios* con quién, a quién, cuándo y el antes y después. No se puede editar ni borrar desde las aplicaciones.

## Catálogo de permisos

| Permiso | Qué permite | Necesita |
|---|---|---|
| Ver reservas, salidas y pasajeros (`reservas.ver`) | Entra a Reservas, Salidas y Pasajeros y ve los datos de cada pasajero. | — |
| Crear y cambiar reservas (`reservas.editar`) | Crea reservas, las confirma, las cancela, las reabre y escribe notas. | Ver reservas, salidas y pasajeros |
| Borrar reservas (`reservas.borrar`) | Borra reservas de la base. Es definitivo: lo normal es cancelarlas. | Ver reservas, salidas y pasajeros, Crear y cambiar reservas |
| Cerrar y reabrir salidas (`salidas.cerrar`) | Cierra la planilla de una salida y la reabre. | Ver reservas, salidas y pasajeros |
| Ver avisos a pasajeros (`avisos.ver`) | Ve los avisos de demoras, cortes y desvíos, vigentes y resueltos, con quién los publicó. | — |
| Publicar y resolver avisos (`avisos.publicar`) | Publica avisos que ven los pasajeros en /envivo y los da por resueltos. | Ver avisos a pasajeros |
| Ver cobros y pagos online (`cobros.ver`) | Ve señas, saldos, devoluciones, pagos de Mercado Pago y los que no pudieron pagar. | — |
| Registrar y borrar cobros (`cobros.editar`) | Registra señas, saldos y devoluciones, y borra cobros cargados por error. | Ver cobros y pagos online, Ver reservas, salidas y pasajeros |
| Ver gastos (`gastos.ver`) | Ve los gastos con proveedor, categoría y coche. | — |
| Cargar, cambiar y borrar gastos (`gastos.editar`) | Carga gastos nuevos y corrige o borra los existentes. | Ver gastos |
| Ver finanzas y libro de caja (`finanzas.ver`) | Ve los totales por mes, el libro de caja y exporta. Incluye ver cobros y gastos (solo mirar). | — |
| Ver ventas de boletería (`boleteria.ventas`) | Ve el registro de boletos vendidos en mostradores y a bordo: quién, cuándo, importe y anulaciones. | — |
| Asignar y devolver cupos externos (`boleteria.cupos`) | Aparta asientos para plataformas que venden afuera y los devuelve. | Ver reservas, salidas y pasajeros |
| Supervisar boletería (`boleteria.supervisar`) | Vende desde cualquier boletería y anula cualquier boleto (sin los límites del vendedor). | Ver ventas de boletería |
| Ver la flota (`flota.ver`) | Ve el mapa en vivo, viajes, alertas, geocercas, vehículos y reportes. | — |
| Atender alertas de la flota (`flota.alertas`) | Marca las alertas como atendidas. | Ver la flota |
| Configurar la flota (`flota.editar`) | Cambia geocercas, recorridos, vehículos, equipos GPS, documentos y límites. | Ver la flota |
| Ver usuarios y permisos (`usuarios.ver`) | Ve quién tiene acceso, con qué perfil y permisos, y el registro de cambios. | — |
| Administrar usuarios y permisos (`usuarios.administrar`) | Crea usuarios, cambia contraseñas, da y quita perfiles y permisos, y arma perfiles. Solo puede dar permisos que él mismo tiene. | Ver usuarios y permisos |
| Editar la web (`web.editar`) | Entra al panel /admin: textos, horarios, fotos, tarifas, coches y reglas de reservas. | — |

## Matriz: qué trae cada perfil de arranque

La migración crea estos 8 perfiles solo si no existen; después se cambian desde la pantalla (volver a correr la migración no pisa los cambios).

Columnas: **Adm.** = Administración completa, **Cob.** = Cobros y finanzas, **Web** = Editor de la web, **Flota** = Flota, **Oper.** = Operaciones, **Res.** = Reservas, **Lect.** = Solo lectura, **Sup.** = Supervisor de boletería.

| Permiso | Adm. | Cob. | Web | Flota | Oper. | Res. | Lect. | Sup. |
|---|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|
| Ver reservas, salidas y pasajeros (`reservas.ver`) | ✓ | ✓ |  |  | ✓ | ✓ | ✓ | ✓ |
| Crear y cambiar reservas (`reservas.editar`) | ✓ |  |  |  | ✓ | ✓ |  |  |
| Borrar reservas (`reservas.borrar`) | ✓ |  |  |  |  |  |  |  |
| Cerrar y reabrir salidas (`salidas.cerrar`) | ✓ |  |  |  | ✓ |  |  |  |
| Ver avisos a pasajeros (`avisos.ver`) | ✓ |  |  |  | ✓ | ✓ | ✓ | ✓ |
| Publicar y resolver avisos (`avisos.publicar`) | ✓ |  |  |  | ✓ |  |  | ✓ |
| Ver cobros y pagos online (`cobros.ver`) | ✓ | ✓ |  |  |  |  | ✓ |  |
| Registrar y borrar cobros (`cobros.editar`) | ✓ | ✓ |  |  |  |  |  |  |
| Ver gastos (`gastos.ver`) | ✓ | ✓ |  |  |  |  | ✓ |  |
| Cargar, cambiar y borrar gastos (`gastos.editar`) | ✓ | ✓ |  |  |  |  |  |  |
| Ver finanzas y libro de caja (`finanzas.ver`) | ✓ | ✓ |  |  |  |  | ✓ |  |
| Ver ventas de boletería (`boleteria.ventas`) | ✓ | ✓ |  |  |  |  | ✓ | ✓ |
| Asignar y devolver cupos externos (`boleteria.cupos`) | ✓ |  |  |  | ✓ |  |  |  |
| Supervisar boletería (`boleteria.supervisar`) | ✓ |  |  |  |  |  |  | ✓ |
| Ver la flota (`flota.ver`) | ✓ |  |  | ✓ | ✓ |  | ✓ |  |
| Atender alertas de la flota (`flota.alertas`) | ✓ |  |  | ✓ | ✓ |  |  |  |
| Configurar la flota (`flota.editar`) | ✓ |  |  | ✓ |  |  |  |  |
| Ver usuarios y permisos (`usuarios.ver`) | ✓ |  |  |  |  |  |  |  |
| Administrar usuarios y permisos (`usuarios.administrar`) | ✓ |  |  |  |  |  |  |  |
| Editar la web (`web.editar`) | ✓ |  | ✓ |  |  |  |  |  |

Además, en cada aplicación:

| Aplicación | Quién entra |
|---|---|
| Gestión (`/erp`) | Quien tenga cualquier permiso de Gestión. Ve solo las secciones de sus permisos (el menú, el Inicio y los botones de cada pantalla se adaptan). |
| Panel de la web (`/admin`) | Quien tenga **Editar la web**. |
| Boletería (`/boleteria`) | Quien venda en una boletería, o tenga **Supervisar boletería** (ve y vende en todas). |
| A bordo (`/guarda`) | Quien venda a bordo. |
| Todas | Los administradores generales. |

## Cómo activarlo (una sola vez)

> Antes de correrlo en la base de producción, revisá el archivo. No borra datos: crea tablas nuevas, cambia las reglas de acceso de las tablas existentes para que usen permisos en vez de la lista fija de administradores, y actualiza algunas funciones (venta en boletería, cupos, avisos, flota). Los administradores actuales siguen pudiendo todo.

1. Supabase → SQL Editor → New query: pegá **todo** `supabase/actualizar-2026-12-13-usuarios-y-permisos.sql` y tocá Run. Va después de los otros `actualizar-*` (necesita boletería, pagos y, si existen, guardas/avisos y flota).
2. En Vercel tiene que estar `SUPABASE_SERVICE_ROLE_KEY` (ya hace falta para los vendedores). Con eso funcionan crear usuarios, cambiar contraseñas y bloquear.
3. Desplegá la rama. Entrá a `/erp` con tu cuenta de administrador → Usuarios y permisos.
4. A cada persona de la oficina: **Crear un usuario** (usuario sin @ o su email), elegí perfiles y, si vende, la boletería. Al crearla se muestran los datos para pasarle: dirección `/entrar`, usuario y contraseña.

Los vendedores y guardas que ya existen aparecen en la lista con su venta; no tienen permisos de Gestión hasta que se los des.

**Importante:** si alguna vez se vuelven a pegar archivos viejos (`schema.sql`, `booking.sql`, `erp.sql`, `pagos.sql`, `boleteria.sql`, `flota.sql`, `actualizar-base.sql` o los `actualizar-*` anteriores), esos traen las reglas viejas de «solo administradores». Después de pegarlos, volvé a pegar `actualizar-2026-12-13-usuarios-y-permisos.sql` (se puede correr las veces que haga falta).

Si la base todavía no tiene esta migración, las aplicaciones siguen funcionando como antes (solo los administradores entran a `/erp` y `/admin`), y la pantalla de usuarios avisa que falta correrla.

## Pruebas

- `gps-server/test/permisos.test.mjs`: la migración real contra Postgres (PGlite): permisos de cada perfil, a qué aplicaciones entra cada uno, reglas RLS tabla por tabla, que las tablas y funciones internas estén cerradas, dar y quitar con sus dependencias, que nadie se dé más poder, administradores generales, venta, bloqueo, registro, que se pueda volver a correr, y que la cuenta de la pantalla dé lo mismo que la base.
- `gps-server/test/permisos-api.test.mjs`: `/api/users` y `/api/staff` (crear, contraseña, bloquear y desbloquear, rechazos, y que sigan andando con una base sin migrar).
- `npm run test:gps` corre todas.
