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

## Emision comercial: periodo original y fechas separadas (2027-01-01)

- La clonacion conserva el periodo del CPE original en el parametro de URL
  `periodo_original`. El formulario lo precarga en el modal Emitir y permite
  seleccionarlo manualmente si se reabre un pedido sin ese contexto.
- El campo solo aparece para NC/ND. Antes de emitir se verifica el original
  por periodo exacto, empresa, tipo, serie, numero y elemento 1. El backend
  repite la verificacion; la funcion PostgreSQL tambien valida el original.
- `periodo` sigue siendo el periodo del pedido/nota; nunca se sustituye por
  el periodo del CPE original. No se usa `periodo <= ...` para buscar su fecha.
- Script: `docs/sql/fve_crear_comprobante_ref_periodo_original.sql`.
  Agrega una sobrecarga de 21 argumentos con `p_periodo_original varchar`
  al final, sin eliminar la firma anterior de 20 argumentos.
- La funcion guarda la fecha persistida del pedido clonado en `r_fecemi_ref`
  y obtiene `r_fecemi` del original usando su PK completa y periodo exacto.
  Los detalles conservan el periodo de la nota y comparten la fecha original
  con la cabecera. `p_fecha` se mantiene por compatibilidad, sin usarse.
- Se conserva el helper existente `fve_genera_venta_elem` para asignar elementos
  multiples; su implementacion interna no se modifica en este cambio.
- El JSON de envio/reimpresion usa `r_fecemi_ref` para `r_cod_ref IN ('07','08')`
  y `r_fecemi` para los CPE normales. Una nota sin fecha bloquea la generacion
  del JSON; no usa la fecha del original como sustituto.
- No requiere cambios en el backend API SUNAT: ya escribe la `fecha_emision`
  recibida en el XML. No modifica transporte/encomiendas.
- Instalacion coordinada: ejecutar primero el script SQL, desplegar backend
  administrativo y luego frontend. Los clientes antiguos sin periodo original
  no podran emitir notas con el backend nuevo hasta actualizar el frontend.
- No se ejecuta una regularizacion historica automaticamente. Las notas
  anteriores con fecha nula deben completarse por separado segun lo acordado.
- Pruebas: `tests/comercial-emision-periodo.test.js` y
  `tests/comercial-emision-periodo.pg.test.js` (PostgreSQL temporal/PGlite).
