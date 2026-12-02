# Sesión compartida del portal SUNAT

Aplicar manualmente `sql/mct_parametros_portal.sql` en la base del backend Railway.
No se ejecutan migraciones desde la aplicación.

Por indicación del usuario, el token se guarda como texto simple, sin clave ni
variable de cifrado adicional. Se conserva el nombre `token_cifrado` de la columna
ya compilada, aunque su contenido no está cifrado. El JWT no se incorpora al
repositorio, a registros de diagnóstico nuevos ni al panel de vigencia.

El backend consulta por `(id_usuario, documento_id)`. Un token vigente se reutiliza
sin login; uno ausente/vencido se obtiene mediante el mecanismo portal existente y
se actualiza con `INSERT ... ON CONFLICT`. No se usa `mct_parametros` ni se cambia la
emisión individual de GRE por venta ni el servicio backend-api.

La renovación usa una transacción y bloqueo asesor PostgreSQL por identidad. Dos
instancias que soliciten renovar simultáneamente vuelven a leer tras el bloqueo,
por lo que la segunda reutiliza la sesión creada por la primera. El login externo
no es transaccional: si SUNAT entrega el token pero falla el guardado, la solicitud
falla y no se informa una sesión persistida. No hay fallback silencioso a RAM.

Las consultas de estado nunca generan login ni devuelven JWT. Devuelven
`disponible`, `estado` (`VIGENTE`, `VENCIDO`, `SIN_TOKEN`), `expira_en` y
`segundos_restantes`. Los endpoints de generación existentes conservan su contrato;
el diagnóstico antiguo de SIRE sigue siendo independiente del nuevo panel.

- SIRE: `GET /sire/compras/propuesta/sesion-portal/:periodo/:id_anfitrion/:documento_id`.
- GRE: `GET`/`POST /comercial/gre/:id_anfitrion/:id_invitado/:documento_id/compras/portal/sesion`.

El panel compartido muestra vencimiento en Lima, contador, aviso durante los
últimos cinco minutos y botón de generación al vencer. Se refresca cada 30 segundos
y al volver a la ventana. Un fallo de consulta se muestra como error, nunca como
confirmación de que no hay token. La vigencia se calcula con el vencimiento del
JWT: no garantiza que SUNAT no haya revocado la sesión antes.

Prueba de nube después de desplegar: generar desde SIRE, verificar la
fila sin revelar el token, abrir una guía por compra de la misma empresa y comprobar
el mismo vencimiento; reiniciar el backend y repetir la lectura sin generar otra
sesión. Las sesiones antiguas de RAM no sobreviven al despliegue: la primera sesión
posterior se genera y persiste con este mecanismo.

Pruebas sin SUNAT ni base real:

```sh
node --test tests/portal-sesion.test.js tests/sire-portal-sesion.test.js tests/gre-comercial.test.js src/modules/sire/compras/tests/sireCompras.test.js
```
