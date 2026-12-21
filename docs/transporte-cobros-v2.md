# Adelantos y medios de pago: despliegue compatible

## Estado de esta etapa

- La migracion aditiva esta en `docs/sql/mve_transventa_cobros_v2.sql`. El usuario informa que los tres campos ya fueron agregados en produccion; no se pudo comprobar con la conexion local (autenticacion rechazada).
- El frontend publicado sigue funcionando sin enviar campos nuevos.
- Las respuestas de transporte agregan los tres campos sin quitar los existentes.
- El consolidado de caja conserva su contrato y calculo anterior cuando no recibe `version_cobros=2`.
- La nueva vista local solicita `version_cobros=2` para clasificar efectivo y electronicos; `r_monto_total` conserva su significado de valor total.
- La grabacion de adelantos y cobros electronicos esta bloqueada por defecto. No se crean movimientos manuales de compensacion.

## Habilitar exclusivamente la agencia de prueba 1007

1. Desplegar el backend actualizado con soporte para la lista de agencias (la version anterior solo conoce el bloqueo global).
2. Dejar `TRANSPORTE_COBROS_V2` ausente o en `false`.
3. Crear en Railway `TRANSPORTE_COBROS_V2_AGENCIAS` con este valor JSON, sin comillas externas adicionales:

   ```json
   [{"documento_id":"20539579356","id_punto_venta":"1007"}]
   ```

4. Probar el guardado y consultar el cuadre desde el frontend local, que usa el calculo v2. El frontend publicado conserva su calculo anterior y no interpreta los nuevos cobros de prueba.
5. Para probar la entrega de un saldo con adelanto, la agencia destino tambien debe estar autorizada. Si el destino es otra agencia real no autorizada, el backend impide registrar esa entrega; no se debe ampliar la lista sin confirmar que es un destino de prueba.

La autorizacion se evalua con el RUC y agencia, no con una marca enviada por el navegador. Para las entregas se obtiene el destino de la encomienda almacenada. Para volver a bloquear nuevas pruebas, quitar esta variable; los registros de prueba existentes deben conservarse o anularse por el flujo habitual.

## Desplegar ahora solo el backend

1. Verificar las columnas en produccion con esta consulta de solo lectura:

   ```sql
   SELECT column_name, data_type, numeric_precision, numeric_scale, column_default, is_nullable
   FROM information_schema.columns
   WHERE table_schema = 'public' AND table_name = 'mve_transventa'
     AND column_name IN ('r_monto_adelanto', 'medio_pago_origen', 'medio_pago_destino');
   ```

2. Desplegar este backend por el procedimiento habitual del usuario.
3. Mantener `TRANSPORTE_COBROS_V2` ausente o en `false`.
4. Comprobar el mismo filtro de caja con la URL habitual y con `version_cobros=2`. Para registros anteriores, todos los ingresos siguen siendo efectivo y los totales coinciden.
5. No desplegar el frontend durante la revision local.

## Contrato adicional del detalle de ingresos v2

- `importe_ingreso_caja`: total PAGADO, adelanto en origen o saldo en destino, segun la fila.
- `medio_pago_caja`, `ingreso_efectivo`, `ingreso_electronico`.
- `importe_chofer_caja`: cero para el adelanto en origen de POR_COBRAR; conserva la salida de chofer al entregar.
- Los anulados y pendientes no contabilizan.
- El consolidado v2 agrega `total_ingresos_efectivo` y `total_ingresos_electronicos`; `neto` excluye los electronicos para expresar efectivo esperado.

## Etapa posterior (NO activar ahora)

`TRANSPORTE_COBROS_V2=true` permite escribir importes nuevos. No activarlo hasta coordinar el frontend de produccion, sus tickets y reportes, y la fecha de corte de las salidas manuales de compensacion. Los clientes antiguos no interpretan estos cobros, aunque puedan seguir llamando a los endpoints.

El frontend local envia los nuevos campos y el medio elegido en la entrega; el backend autoriza o rechaza el guardado segun la agencia habilitada. Los cobros ya registrados no pueden modificarse desde la edicion normal. No se han agregado tablas ni cambiado las funciones PostgreSQL existentes.

Para volver a la interfaz anterior basta con usar el frontend publicado. El backend puede volver a su version anterior sin borrar las columnas nuevas, mientras no se hayan activado cobros v2.
