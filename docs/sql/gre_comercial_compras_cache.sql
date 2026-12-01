-- Cache de propuestas SIRE para elaborar GRE comerciales adicionales.
-- Aplicacion manual en PostgreSQL. No descarga datos ni cambia el backend.
-- No modifica mco_sire_*, Transporte ni la emision individual de ventas.
-- Ejecutar el archivo completo. Puede repetirse sobre este mismo esquema.
-- IF NOT EXISTS no actualiza una tabla preexistente con otra estructura.
BEGIN;

CREATE TABLE IF NOT EXISTS public.mve_gre_compra_carga (
  id_carga BIGSERIAL PRIMARY KEY,
  id_usuario VARCHAR(60) NOT NULL,
  documento_id VARCHAR(11) NOT NULL,
  periodo VARCHAR(7) NOT NULL,
  ticket VARCHAR(100),
  estado VARCHAR(15) NOT NULL DEFAULT 'CARGANDO',
  activa BOOLEAN NOT NULL DEFAULT false,
  fecha_inicio TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  fecha_generacion_sunat TIMESTAMPTZ,
  fecha_fin TIMESTAMPTZ,
  fecha_activacion TIMESTAMPTZ,
  cantidad_registros INTEGER,
  nombre_archivo VARCHAR(300),
  archivo BYTEA,
  huella_sha256 VARCHAR(64),
  mensaje_error TEXT,
  usuario_solicitante VARCHAR(60),
  CONSTRAINT mve_gre_compra_carga_usuario_chk CHECK (length(btrim(id_usuario)) > 0),
  CONSTRAINT mve_gre_compra_carga_empresa_chk CHECK (documento_id ~ '^[0-9]{11}$'),
  CONSTRAINT mve_gre_compra_carga_periodo_chk CHECK (periodo ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  CONSTRAINT mve_gre_compra_carga_estado_chk CHECK (estado IN ('CARGANDO', 'COMPLETA', 'ERROR')),
  CONSTRAINT mve_gre_compra_carga_cantidad_chk CHECK (cantidad_registros >= 0),
  CONSTRAINT mve_gre_compra_carga_hash_chk CHECK (huella_sha256 ~ '^[0-9a-f]{64}$'),
  CONSTRAINT mve_gre_compra_carga_fin_chk CHECK (
    (estado = 'CARGANDO' AND fecha_fin IS NULL)
    OR (estado IN ('COMPLETA', 'ERROR') AND fecha_fin IS NOT NULL AND fecha_fin >= fecha_inicio)
  ),
  CONSTRAINT mve_gre_compra_carga_completa_chk CHECK (
    estado <> 'COMPLETA' OR (cantidad_registros IS NOT NULL AND huella_sha256 IS NOT NULL)
  ),
  CONSTRAINT mve_gre_compra_carga_activa_chk CHECK (
    NOT activa OR (estado = 'COMPLETA' AND fecha_activacion IS NOT NULL)
  )
);

-- Solo una propuesta visible por titular, empresa y periodo.
CREATE UNIQUE INDEX IF NOT EXISTS ux_mve_gre_compra_carga_activa
  ON public.mve_gre_compra_carga (id_usuario, documento_id, periodo)
  WHERE activa;

CREATE INDEX IF NOT EXISTS ix_mve_gre_compra_carga_historial
  ON public.mve_gre_compra_carga (id_usuario, documento_id, periodo, fecha_inicio DESC);

CREATE TABLE IF NOT EXISTS public.mve_gre_compra_cache (
  id_cache BIGSERIAL PRIMARY KEY,
  id_carga BIGINT NOT NULL
    REFERENCES public.mve_gre_compra_carga(id_carga) ON DELETE CASCADE,
  linea INTEGER NOT NULL,
  -- Usar la misma clave documental normalizada del importador SIRE.
  clave_documental TEXT NOT NULL,
  car_sunat VARCHAR(100),
  fecha_emision DATE NOT NULL,
  fecha_vencimiento DATE,
  tipo_comprobante VARCHAR(2) NOT NULL,
  serie VARCHAR(20) NOT NULL DEFAULT '',
  numero VARCHAR(30) NOT NULL,
  ano_dam VARCHAR(4),
  tipo_doc_proveedor VARCHAR(2) NOT NULL DEFAULT '6',
  documento_proveedor VARCHAR(20) NOT NULL,
  proveedor VARCHAR(300) NOT NULL,
  moneda VARCHAR(3) NOT NULL,
  tipo_cambio NUMERIC(14,6),
  total NUMERIC(18,2) NOT NULL,
  -- Datos completos de la fila SIRE, incluidos impuestos y referencias.
  -- No son productos de factura: esos se obtendran del XML posteriormente.
  datos_originales JSONB NOT NULL,
  raw_linea TEXT,
  CONSTRAINT mve_gre_compra_cache_linea_chk CHECK (linea > 0),
  CONSTRAINT mve_gre_compra_cache_clave_chk CHECK (length(btrim(clave_documental)) > 0),
  CONSTRAINT mve_gre_compra_cache_tipo_chk CHECK (tipo_comprobante ~ '^[0-9]{2}$'),
  CONSTRAINT mve_gre_compra_cache_numero_chk CHECK (length(btrim(numero)) > 0),
  CONSTRAINT mve_gre_compra_cache_proveedor_chk CHECK (
    length(btrim(proveedor)) > 0
    AND (
      (tipo_comprobante = '54' AND tipo_doc_proveedor = '0' AND btrim(documento_proveedor) IN ('', '0'))
      OR (
        length(btrim(documento_proveedor)) > 0
        AND length(btrim(tipo_doc_proveedor)) > 0
        AND (tipo_doc_proveedor <> '6' OR documento_proveedor ~ '^[0-9]{11}$')
      )
    )
  ),
  CONSTRAINT mve_gre_compra_cache_moneda_chk CHECK (moneda ~ '^[A-Z]{3}$'),
  CONSTRAINT mve_gre_compra_cache_tc_chk CHECK (tipo_cambio >= 0),
  CONSTRAINT mve_gre_compra_cache_original_chk CHECK (jsonb_typeof(datos_originales) = 'object'),
  CONSTRAINT ux_mve_gre_compra_cache_linea UNIQUE (id_carga, linea),
  CONSTRAINT ux_mve_gre_compra_cache_clave UNIQUE (id_carga, clave_documental)
);

CREATE INDEX IF NOT EXISTS ix_mve_gre_compra_cache_proveedor
  ON public.mve_gre_compra_cache (id_carga, documento_proveedor, tipo_comprobante, fecha_emision DESC);

-- Serie y numero: guardar serie en mayusculas y comparar numero sin ceros iniciales.
CREATE INDEX IF NOT EXISTS ix_mve_gre_compra_cache_comprobante
  ON public.mve_gre_compra_cache (id_carga, tipo_comprobante, upper(btrim(serie)), ltrim(btrim(numero), '0'));

COMMENT ON TABLE public.mve_gre_compra_carga IS
  'Descargas independientes para GRE Comercial. La carga activa es la ultima propuesta validada de la empresa y periodo.';
COMMENT ON TABLE public.mve_gre_compra_cache IS
  'Comprobantes reemplazables por carga. No contiene conciliacion contable ni productos XML. No referenciar desde guias mediante FK.';
COMMENT ON COLUMN public.mve_gre_compra_carga.id_usuario IS
  'Titular/anfitrion del contexto comercial; no es el usuario invitado que solicita la descarga.';
COMMENT ON COLUMN public.mve_gre_compra_carga.archivo IS
  'Archivo original de la propuesta SIRE; no es el XML de los comprobantes.';

COMMIT;

-- Contrato para la futura implementacion del backend:
-- 1. Crear una carga CARGANDO, activa=false, para el contexto autorizado.
-- 2. Descargar fuera de la transaccion de activacion. Validar y guardar sus filas.
-- 3. Marcar COMPLETA solo despues de validar el archivo completo, duplicados,
--    huella SHA-256 y cantidad_registros = COUNT(*) de esa carga.
--    Cero filas es valido unicamente si SUNAT confirmo una propuesta vacia.
-- 4. Activar en UNA transaccion, serializando por titular/empresa/periodo.
--    Puede usarse pg_advisory_xact_lock(hashtextextended(
--      json_build_array(id_usuario, documento_id, periodo)::text, 0)).
--    Bajo el bloqueo, impedir que una solicitud anterior sustituya una carga
--    mas reciente ya activada; desactivar la anterior y activar la nueva.
-- 5. Si falla la descarga, registrar ERROR; conservar la carga activa anterior.
-- 6. Leer siempre por contexto completo, carga activa y estado COMPLETA.
--    Filtrar tipo_comprobante='01' para seleccionar facturas en la GRE.
-- 7. Copiar los datos de sustento a mve_gre_doc al guardar la guia.
--    No guardar id_cache como unico sustento: cambia con cada actualizacion.
--    Conservar futuros XML/productos fuera de estas tablas reemplazables.
-- 8. Purgar cargas antiguas inactivas segun retencion definida; nunca TRUNCATE.
--    ON DELETE CASCADE elimina solo las filas de la carga que se depura.
