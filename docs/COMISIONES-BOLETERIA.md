# Panamericano · Comisiones por boletería (solicitud 24/12/2026)

**Estado:** requisito funcional anotado; todavía no implementado. No se alteran importes de ventas existentes.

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
