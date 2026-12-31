# Comercial: contexto de ventas, NC y totales

Regla confirmada por el usuario el 2026-12-31.

## Alcance exclusivo

Este cambio aplica SOLO al modulo comercial: `src/controllers/venta.controllers.js`
y sus calculos de total de ventas, recaudacion y RECORDS.
NO aplicar esta convencion ni modificar encomiendas, transporte u otros modulos.
No extrapolar convenciones de otros modulos a este modelo.

## Identidad del comprobante

- PK: `(id_usuario, documento_id, periodo, r_cod, r_serie, r_numero, elemento)`.
- `r_cod`, `r_serie` y `r_numero` conservan la identidad del CPE original.
- En este flujo `r_cod` contiene `01`, `03` o `NP`; no se graba `07` ni `08`
  en `r_cod` para representar las notas asociadas.
- `elemento = 1` corresponde al original. Los elementos posteriores representan
  documentos asociados; puede haber multiples NC y ND.
- La NC se identifica por `r_cod_ref = '07'`, y la ND por `r_cod_ref = '08'`.
  `elemento > 1` por si solo no identifica una NC.
- `r_fecemi_ref` contiene la fecha de la nota asociada, NO la fecha del CPE
  original. En una NC debe existir: NULL es un dato mal grabado y se excluye
  del calculo; no se reemplaza con la fecha del elemento 1.

## Regla del total informativo

1. Seleccionar cabeceras por usuario, empresa y `periodo = $1`, respetando la
   particion mensual. Excluir `r_cod = 'NP'`.
2. Si se consulta un dia, filtrar ademas `r_fecemi = $4::date`.
3. Para `r_cod_ref = '07'`, exigir que `r_fecemi_ref` pertenezca al mismo dia
   consultado o al mes completo seleccionado con `*`.
4. Excluir las NC cuya fecha sea nula o quede fuera del intervalo.
5. Las NC incluidas aportan `-ABS(r_monto_total)`; las demas filas conservan
   `r_monto_total`. El filtro de fecha de NC no se aplica a las ND.

No consultar detalles, recuperar fechas del original, ni agregar reglas de
estado/registrado a este total sin un requerimiento adicional.
Los endpoints actuales aceptan un dia o el mes completo; no un rango arbitrario.

## Tres resultados con el mismo filtro

- `obtenerTotalVentas`: suma de `monto_venta`.
- `obtenerTotalRecaudacion`: distribucion por medio de pago. La NC no aporta
  pagos propios; descuenta del efectivo segun el comportamiento existente.
- `obtenerTotalVentasUsuario` (RECORDS): suma agrupada por `ctrl_crea_us`.

Los tres usan `ventasNetasFiltradasSQL`; deben conservar el mismo criterio de
inclusion de NC y montos consistentes entre total y desgloses.

## Motivo de retirar el LATERAL

La version anterior interpretaba `r_fecemi_ref` como fecha del original y
buscaba esa fecha cuando estaba vacia mediante `LEFT JOIN LATERAL`.
El usuario corrigio esa interpretacion: no reintroducir ese fallback.

El plan aportado por el usuario reporto 28,325.835 ms de ejecucion, de los cuales
28,284.168 ms correspondian a JIT (1,932 funciones). Incluia 144 particiones
para las referencias, aunque esas busquedas no se ejecutaron.
Con el filtro simple, el plan mensual consulto una sola particion, selecciono
995 filas y ejecuto en 0.747 ms sin JIT. Son medidas de esa prueba concreta.

Pruebas: `tests/comercial-ventas-notas-credito.pg.test.js`. Cubren dia/mes,
limites del mes, fechas nulas, multiples notas, ND y consistencia entre ventas,
recaudacion y RECORDS.
