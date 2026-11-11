# GRE comercial: compras y consulta de guías

Implementación independiente de `gre.controllers.js`, `gre.routes.js` y del backend API de SUNAT. No se modifica ni se llama a la emisión individual desde estas rutas.

## Endpoints

Base: `/comercial/gre/:id_anfitrion/:id_invitado/:documento_id`.

- `GET /guias?periodo=YYYY-MM&dia=*`: listado GRE-R (09), origen y estado registrado.
- `GET /guias/:periodo/:cod/:serie/:numero`: cabecera, ítems, copias de facturas y estado. No expone XML firmado ni CDR binario.
- `GET /catalogos`: series asignadas, unidades, ubigeos, productos y motivos.
- `GET /compras?periodo=YYYY-MM&buscar=...`: hasta 100 facturas SIRE no excluidas, con advertencia si están en otra guía no anulada.
- `POST /guias`: creación de compra con fecha y período del servidor en Lima.
- `PUT /guias/:periodo/:cod/:serie/:numero`: edición de compra pendiente. Requiere `version` obtenida al consultar.
- `POST /guias/:periodo/:cod/:serie/:numero/anular`: anulación local de compra pendiente, con `version`. Conserva número y registros.

El POST/PUT recibe datos del traslado, `documentos` e `items`. No admite fecha/hora de emisión, período, número, tipo de guía ni estado enviados por el cliente. Los importes de facturas SIRE se vuelven a leer en servidor antes del primer guardado; una edición conserva las copias SIRE previas sin depender de futuras sincronizaciones. Las facturas ingresadas manualmente se pueden corregir mientras la compra siga pendiente. Peso de cada ítem en kg (3 decimales); cantidad de 2 decimales; total calculado en servidor sin suma de punto flotante.

## Requisitos de base de datos (aplicación manual)

Usa las tablas y `fve_correl_siguiente` del punto 1 de la especificación. No se ejecutan migraciones desde la aplicación. El complemento `sql/gre_comercial_catalogos.sql` define el catálogo de motivos utilizado por estas rutas si aún no existe. La serie debe estar asignada al usuario en `mad_seguridad_serie`, con `r_cod='09'`. Productos usa el catálogo existente y su resolución de matriz multiempresa.

La lectura de ventas funciona sin `mve_gre_doc`/`mve_gre_envio`; compras requiere ambas tablas y los campos nuevos de `mve_gredet`. Una base sin el esquema requerido devuelve 503 y no se presenta como un listado vacío. Esta implementación supone las claves y tipos descritos en la especificación; su comprobación contra PostgreSQL queda pendiente de disponer de una conexión válida.

## Aislamiento y alcance

Todas las consultas usan parámetros y el titular/RUC completo. Se verifica empresa ADMIN y asignación del invitado (o propietario/superusuario), siguiendo el contexto de identidad existente del backend. Si el servidor incorpora `req.user`/`req.auth`, se contrasta su email con el invitado. El `app.js` actual no instala verificación de tokens: este control de contexto no reemplaza autenticación de identidad y debe ejecutarse detrás de la capa autenticada del sistema antes de exponerlo públicamente.

Las compras solo son editables cuando están PENDIENTES, sin firma, XML preparado ni ticket. Las escrituras bloquean cabecera y estado y verifican versión para impedir sobrescrituras concurrentes. No se editan ventas. No hay llamadas a SUNAT, descarga de XML ni emisión desde este módulo en esta etapa. Tampoco se implementa aún el aprendizaje de códigos proveedor/producto ni mantenimiento de direcciones de recojo.

## Verificación local

`node --test tests/gre-comercial.test.js` prueba validaciones, precisión, aislamiento, snapshots, permisos de mutación y rollback con una base simulada. La prueba real de concurrencia entre el contador nuevo y la guía individual requiere una base de desarrollo con el esquema definitivo; no se ha ejecutado sobre producción.
