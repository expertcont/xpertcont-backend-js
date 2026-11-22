-- Aplicar antes de desplegar el administrativo.
-- ADD COLUMN IF NOT EXISTS no amplia columnas existentes varchar(10).
BEGIN;
ALTER TABLE public.mve_transventa
 ALTER COLUMN cdr_codigo TYPE varchar(50),
 ALTER COLUMN cdr_nivel TYPE varchar(20);
COMMIT;
