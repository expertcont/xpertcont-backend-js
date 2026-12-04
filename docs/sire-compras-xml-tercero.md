# XML de compras mediante ApiPeru

Respaldo manual independiente en SIRE Compras → Por declarar: icono de nube
`XML (tercero)`, junto a los botones existentes de XML y XML con token portal.
No inicia solicitudes al tercero automáticamente cuando fallan los otros botones.

Ruta nueva: `POST /sire/compras/propuesta/xml-tercero`, con el mismo contexto
`id_anfitrion`, `documento_id`, `periodo` y comprobante `ruc_emisor`,
`tipo_comprobante`, `serie`, `numero` de las descargas existentes.

Usa `APIPERU_TOKEN`, compartido con la consulta RUC/DNI del backend. Recupera las
credenciales SOL de `mad_usuariocontabilidad`: primero la pareja completa
`sire_sol/sire_solpwd`, y en su ausencia `sunat_sol/sunat_solpwd`. Se envían únicamente
desde el backend al endpoint documentado de ApiPeru. No hay token ni claves nuevos
en el frontend, ni reintentos automáticos con otras parejas.

La consulta envía `ruc` de la empresa, `indicador: "2"` y `ruc_emisor` del proveedor.
Decodifica `data.base64` y devuelve el archivo XML (hasta 2 MB), sin actualizar
asientos, propuestas, sesiones portal ni guías.

Documentación: https://docs.apiperu.dev/referencia/cpe-consulta-xml/
Requiere plan Plus y consume 2 consultas por solicitud, según la documentación.

Verificación básica sin consumo de consultas reales:
`node --test tests/apiperu-xml.test.js`.
Los cambios se guardan localmente; el despliegue lo realiza el usuario.
