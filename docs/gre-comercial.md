# GRE comercial: guías adicionales y consulta de guías

Implementación independiente de `gre.controllers.js`, `gre.routes.js` y del backend API de SUNAT. No se modifica ni se llama a la emisión individual desde estas rutas.

## Endpoints

Base: `/comercial/gre/:id_anfitrion/:id_invitado/:documento_id`.

- `GET /guias?periodo=YYYY-MM&dia=*`: listado GRE-R (09), origen y estado registrado.
- `GET /guias/:periodo/:cod/:serie/:numero`: cabecera, ítems, copias de facturas y estado. No expone XML firmado ni CDR binario.
- `GET /catalogos`: series asignadas, unidades, ubigeos, productos y motivos.
- `GET /compras?periodo=YYYY-MM&tipo_busqueda=ruc&buscar=...&incluir_resumen=1`: hasta 100 facturas SIRE no excluidas, con diagnóstico de disponibilidad y advertencia si están en otra guía no anulada. `periodo=*` consulta todos los períodos cargados de la misma empresa. También admite `tipo_busqueda=proveedor`, o `tipo_busqueda=comprobante&serie=F001&numero=123`; compara el número sin exigir ceros iniciales. Los clientes anteriores sin `incluir_resumen=1` siguen recibiendo un array.
- `POST /compras/actualizar` con `{ "periodo": "2026-11" }`: solicita una propuesta RCE nueva para la caché comercial. Devuelve `carga.id_carga`, ticket y estado. Reutiliza una carga en curso de los últimos 15 minutos para evitar dobles clics; después permite iniciar otra. No reutiliza ni registra tickets contables.
- `GET /compras/cargas/:id_carga`: consulta el ticket de esa carga. Cuando SUNAT termina, descarga, valida e importa toda la propuesta y activa la caché en una transacción. Mientras prepara el archivo responde HTTP 202, `Retry-After: 5`, `listo: false`; repetir esta consulta, no el POST. Al terminar responde HTTP 200 con estado `COMPLETA` o `ERROR`. Revisar `carga.activa`: una carga anterior que termina tarde no sustituye una actualización más reciente. Los errores temporales de consulta/descarga permiten reintentar el mismo ticket.
- `GET /compras/cache?periodo=2026-11&tipo_busqueda=ruc&buscar=20295458551`: busca exclusivamente en la caché comercial activa; devuelve `{data,meta}` con cargas, fechas, conteo y límite de 100 resultados. Admite los mismos filtros del buscador y `periodo=*`, sin arrastre de períodos contables.
- `POST /guias`: creación de guía comercial adicional, con motivo elegido del catálogo activo y fecha/período del servidor en Lima.
- `PUT /guias/:periodo/:cod/:serie/:numero`: edición de guía adicional pendiente. Requiere `version` obtenida al consultar.
- `POST /guias/:periodo/:cod/:serie/:numero/anular`: anulación local de guía adicional pendiente, con `version`. Conserva número y registros.

El formulario es genérico para los motivos de traslado configurados en el catálogo comercial. Para el motivo Compra (`02`) requiere una factura de proveedor y una asociación por ítem. Para otros motivos admite ítems sin factura de proveedor (`doc_item` nulo); también permite incorporar facturas de compra como sustento opcional. Cambiar el motivo conserva las facturas y asociaciones existentes. El transporte público conserva el alcance de esta etapa.

## Flujo para elegir facturas de compra

1. En el módulo existente SIRE Compras, seleccionar la empresa y período, descargar/importar la propuesta y completar la conciliación cuando corresponda. Esa operación alimenta `mco_sire_propuesta`; el formulario GRE no descarga desde SUNAT ni escribe en el SIRE.
2. En la guía elegir el motivo Compra, seleccionar el período y el tipo de búsqueda. RUC recibe solo 11 dígitos; proveedor recibe una parte del nombre; comprobante usa dos campos separados para serie y número.
3. Revisar los resultados por proveedor, comprobante, fecha, importe y período de origen, y agregar las facturas que sustentarán la guía. Sus datos se copian al guardar; los ítems/pesos se completan en el formulario GRE.

La visibilidad de compras usa `periodo_origen`, `periodo_declaracion` y pendientes arrastrados, igual que SIRE Compras. `sire_periodo` conserva la partición física de cada fila para releer la clave exacta al guardar; no se reemplaza por el período elegido en el buscador. El filtro por empresa/titular se mantiene incluso al seleccionar todos los períodos.

El resumen diferencia `SIN_COMPRAS_CARGADAS`, `CONCILIACION_PENDIENTE`, `SIN_FACTURAS_DISPONIBLES`, `OTRO_PERIODO` y `SIN_COINCIDENCIAS`. No encontrar un RUC no implica que la factura no exista en SUNAT: esta consulta solo conoce datos ya cargados en la empresa. La interfaz invalida los resultados y cancela la búsqueda pendiente cuando cambia un filtro. Los errores del servidor se muestran como errores; un backend anterior al buscador estructurado requiere actualizarse antes de usar la nueva interfaz.

Una guía con motivo Venta creada aquí es una guía adicional independiente: no se vincula ni modifica `mve_venta`. Las guías con referencias a ventas existentes conservan origen `VENTAS` y son solo de consulta, incluso si tienen facturas o un registro de estado. Las adicionales sin esas referencias se reconocen por su registro en `mve_gre_envio`: origen `COMPRAS` para motivo `02` y `COMERCIAL` para los demás. Las guías antiguas sin registro de estado no se habilitan para edición.

El POST/PUT recibe datos del traslado, `documentos` e `items`. No admite fecha/hora de emisión, período, número, tipo de guía ni estado enviados por el cliente. Los importes de facturas SIRE se vuelven a leer en servidor antes del primer guardado; una edición conserva las copias SIRE previas sin depender de futuras sincronizaciones. Las facturas ingresadas manualmente se pueden corregir mientras la compra siga pendiente. Peso de cada ítem en kg (3 decimales); cantidad de 2 decimales; total calculado en servidor sin suma de punto flotante.

## Requisitos de base de datos (aplicación manual)

### Caché comercial de compras

El script `sql/gre_comercial_compras_cache.sql` crea `mve_gre_compra_carga` y `mve_gre_compra_cache`, independientes del SIRE contable. Aplicarlo completo manualmente. Los endpoints nuevos ya usan esas tablas. El frontend y el endpoint anterior `/compras` conservan su comportamiento: conectar los botones a las nuevas rutas queda pendiente.

Cada actualización carga una propuesta nueva y reemplaza la visible solo al completarse y validarse. Hay una carga activa por titular, empresa y período; un error conserva la anterior. La activación debe ser atómica y serializada por ese contexto, evitando que una descarga antigua sustituya una actualización más reciente. El script incluye índices por contexto, proveedor y comprobante, y documenta el contrato de activación y depuración. Las guías conservarán sus copias de sustento; los futuros XML y productos no se guardarán en esta caché reemplazable.

La implementación usa el token SIRE existente (pareja `sire_sol/sire_solpwd`) y solo lee las credenciales configuradas de la empresa. El adaptador comercial solicita su propio ticket; no llama a `generarTicketPropuestaSire`, porque esa función registra tickets contables. Reutiliza las consultas/descargas de red y los parsers puros existentes sin modificar esos módulos. Valida RUC, período, filas, importes y duplicados antes de activar. Guarda filas en lotes de 500, conserva el archivo original y su SHA-256; la transacción compara la cantidad importada antes de activar. No purga automáticamente cargas históricas.

Para incorporar un resultado de `/compras/cache` al POST/PUT de una guía, enviar el objeto seleccionado conservando `origen_dato: "SIRE"`, `fuente_compra: "CACHE_COMERCIAL"`, `cache_id` y `sire_periodo`, junto con su identidad de factura. El servidor vuelve a leer proveedor, fecha, moneda e importe desde la carga activa, bloquea esa lectura durante el guardado y copia el sustento a `mve_gre_doc`. Si la caché cambió, devuelve 409 para seleccionar de nuevo. Una edición posterior conserva la copia de la guía sin depender de la caché.

Prueba manual: `gre-comercial-compras.http` contiene las tres solicitudes para la empresa `20614126435`, noviembre de 2026, proveedor `20295458551`. Completar el anfitrión/invitado con usuarios autorizados y sustituir el identificador devuelto por el POST. No se descarga XML ni se emite GRE en este proceso.

Usa las tablas y `fve_correl_siguiente` del punto 1 de la especificación. No se ejecutan migraciones desde la aplicación. El complemento `sql/gre_comercial_catalogos.sql` define el catálogo de motivos utilizado por estas rutas si aún no existe. La serie debe estar asignada al usuario en `mad_seguridad_serie`, con `r_cod='09'`. Productos usa el catálogo existente y su resolución de matriz multiempresa.

La lectura de ventas funciona sin `mve_gre_doc`/`mve_gre_envio`; el guardado comercial requiere ambas tablas y los campos nuevos de `mve_gredet`, con `doc_item` nullable. La actualización comercial requiere además las dos tablas de caché indicadas. No modifica funciones existentes. Una base sin el esquema requerido devuelve 503 y no se presenta como un listado vacío. Su comprobación contra PostgreSQL queda pendiente de disponer de una conexión válida.

## Aislamiento y alcance

Todas las consultas usan parámetros y el titular/RUC completo. Se verifica empresa ADMIN y asignación del invitado (o propietario/superusuario), siguiendo el contexto de identidad existente del backend. Si el servidor incorpora `req.user`/`req.auth`, se contrasta su email con el invitado. El `app.js` actual no instala verificación de tokens: este control de contexto no reemplaza autenticación de identidad y debe ejecutarse detrás de la capa autenticada del sistema antes de exponerlo públicamente.

Las guías adicionales solo son editables cuando están PENDIENTES, sin firma, XML preparado ni ticket. Las escrituras bloquean cabecera y estado y verifican versión para impedir sobrescrituras concurrentes. No se editan guías vinculadas a ventas. Las llamadas nuevas a SUNAT solo solicitan/consultan/descargan propuestas RCE para la caché comercial; no aceptan ni reemplazan el registro contable. No hay descarga de XML ni emisión GRE desde estas rutas. Tampoco se implementa aún el aprendizaje de códigos proveedor/producto ni mantenimiento de direcciones de recojo.

## Verificación local

`node --test tests/gre-comercial.test.js` prueba validaciones, precisión, aislamiento, snapshots, permisos de mutación y rollback con una base simulada. La prueba real de concurrencia entre el contador nuevo y la guía individual requiere una base de desarrollo con el esquema definitivo; no se ha ejecutado sobre producción.

`node --test tests/gre-compras-cache.test.js tests/gre-comercial.test.js src/modules/sire/compras/tests/sireCompras.test.js`: pruebas de caché y regresión de GRE/SIRE Compras con servicios y base simulados. No comprueba credenciales reales ni restricciones/locks de PostgreSQL. La comprobación de conexión de esta sesión sigue devolviendo `28P01` (autenticación rechazada); no se realizó una descarga real de SUNAT.
