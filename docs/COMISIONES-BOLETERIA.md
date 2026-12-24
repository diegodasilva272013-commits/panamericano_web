# Panamericano · Comisiones por boletería (solicitud 24/12/2026)

**Estado:** implementación de reglas por boleto físico, historial, rendición y comisiones por caja, probada en réplica SQL aislada. No se inicializa ninguna tasa ni se alteran importes de ventas existentes. La puesta en producción requiere verificar y aplicar la migración en la base real.

- Gestión tendrá un apartado de Comisiones accesible solamente por administración autorizada.
- Cada boletería tendrá su propia comisión por pasaje. El administrador podrá consultar y modificar la regla; las ventanillas obtendrán el valor vigente desde la base, sin publicar nuevamente la web.
- La comisión aplicable debe quedar registrada en cada boleto/venta al emitir. Cambiar una regla no debe recalcular boletos históricos.
- El cierre de caja deberá listar la comisión aplicada por boleto, sus anulaciones/reversiones, el total de comisiones de la boletería y el importe neto a rendir.
- Una anulación debe revertir la comisión correspondiente; una reimpresión no genera otra comisión.
- Registrar responsable, fecha de vigencia, valor anterior/nuevo y motivo de modificación. No dar a ventanillas permiso de modificar la regla.
- Pendiente de confirmar reglas comerciales: porcentaje o importe fijo, base de cálculo (tarifa de lista o neta de descuento), cuándo se liquida y si varía por tramo o tipo de pasaje. No inventar tasas ni aplicar reglas retroactivas.
- Ventas sin conexión: conservar versión aplicable, conciliar contra base sin cambiar retrospectivamente la comisión elegida.

## Aceptación
1. Dos boleterías con comisiones diferentes, mismo pasaje, valores persistidos y visibles.
2. Un cambio autorizado actualiza únicamente ventas posteriores en las ventanillas correspondientes.
3. Dos asientos generan dos comisiones, reimpresión cero nuevas comisiones, anulación reversión exacta.
4. Cierre impreso, detalle y totales coinciden con registros reales. Solo datos de la propia caja para boletero; administración autorizada ve acumulados.
5. Pruebas de permisos, concurrencia, descuentos, vigencias y venta offline antes de producción.

## Reglas implementadas y control financiero

- Administración, con permiso `boleteria.comisiones`, configura por localidad de la caja: importe fijo por boleto, porcentaje sobre tarifa de lista o precio efectivamente cobrado, o desactivación explícita. Cada cambio exige motivo, usuario y control de versión. No hay tasas precargadas.
- El importe registrado no se recalcula al cambiar reglas. La venta usa la caja física y una misma versión durante todo su lote; el cierre espera una venta en curso y una venta posterior a cierre se rechaza sin cobro. La reimpresión no crea otra comisión.
- Una anulación conserva la comisión original y registra reversión, caja que anula y boletería original. El informe de gestión por fecha y sucursal incluye las anulaciones sin caja para conciliación; los cierres anteriores mantienen su fotografía.
- El saldo de comisiones se informa por separado; **no se descuenta automáticamente del efectivo esperado, ni se modifica un cobro**. La liquidación o transferencia efectiva requiere la política comercial de administración. Los boletos históricos sin regla, los casos offline no verificables y las diferencias de atribución quedan identificados para revisión; no se asigna una tasa por inferencia. El modo offline se mantiene con sus controles anteriores y sin una liquidación inventada.
- Ruta Gestión #/comisiones, reglas/vigencia/historial y rendición filtrada. Boletería consulta la regla vigente y el informe de Caja lista importes, reversiones y pendientes; el resumen impreso preserva el efectivo esperado y todos los registros.
- Pruebas locales: réplica del SQL del proyecto en PGlite, ventas y descuentos de fixture con dos boleterías; cambios de tarifa sin recálculo, reversión, roles y cierres independientes. PostgreSQL nativo aislado con tres carreras (lote vs cambio de regla, venta vs cierre, cierre vs venta) aprobadas. Interfaz en 320/390/1366 px con RPC de prueba; cuatro orientaciones de PDF con 93 boletos, 47 movimientos. No constituye comprobación de cuenta, impresora ni ventas reales.
