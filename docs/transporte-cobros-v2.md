# Adelantos y medios de pago

## Habilitacion

Por instruccion del usuario, todas las agencias pueden registrar adelantos y pagos electronicos, y cobrar saldos en destino. No se requieren listas de agencias ni variables de activacion en Railway. Las antiguas variables `TRANSPORTE_COBROS_V2` y `TRANSPORTE_COBROS_V2_AGENCIAS` ya no se consultan.

## Validaciones que se conservan

- Importes no negativos, con hasta dos decimales; el adelanto no puede superar el total.
- Los medios admitidos son EFECTIVO, YAPE, PLIN, SIP, TARJETA y TRANSFERENCIA.
- PAGADO no lleva adelanto. En POR_COBRAR el medio de destino se confirma al entregar.
- Los cobros registrados no se modifican desde la edicion normal de encomienda.
- La entrega conserva sus claves de empresa, periodo, comprobante y destino, la contrasena y la comprobacion de que no haya sido entregada.
- Los clientes anteriores pueden seguir enviando documentos sin los campos de cobros.

## Datos existentes

Se utilizan `r_monto_adelanto`, `medio_pago_origen` y `medio_pago_destino`, previstos en `docs/sql/mve_transventa_cobros_v2.sql`. Este cambio no agrega columnas ni modifica funciones PostgreSQL.

## Reporte

El frontend envia `version_cobros=2` para recibir importe cobrado, medio, efectivo/electronico, saldo pendiente e importe de chofer. El total de la encomienda conserva su significado. El adelanto en origen no genera pago de chofer; el saldo cobrado en destino mantiene su pago de chofer. Anulados y pendientes no suman al cobrado.

Quitar la restriccion por agencia no modifica el SQL del reporte ni sus filtros por periodo. Los dos renglones de adelanto y saldo pendiente y las siete columnas se presentan en el generador original del frontend.

## Despliegue

Desplegar el backend para retirar el rechazo por agencia y el frontend con los formularios de cobro habilitados. No se requiere ejecutar la migracion nuevamente si los tres campos ya existen. La version efectivamente desplegada y el esquema de produccion deben verificarse por separado; las pruebas locales no acceden a produccion.
