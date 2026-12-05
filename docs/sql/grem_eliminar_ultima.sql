-- Apply before deploying the GREM deletion feature.
ALTER TABLE public.mve_transgrem
  ADD COLUMN IF NOT EXISTS sunat_envio_iniciado_at timestamptz;

CREATE TABLE IF NOT EXISTS public.mve_transgrem_archivo_invalidado (
  documento_id varchar(20) NOT NULL,
  serie varchar(5) NOT NULL,
  numero numeric NOT NULL,
  eliminado_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (documento_id, serie, numero)
);
