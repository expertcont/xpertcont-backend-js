-- Migracion aditiva. No activa cobros nuevos ni cambia los cuadres existentes.
BEGIN;
ALTER TABLE public.mve_transventa
  ADD COLUMN IF NOT EXISTS r_monto_adelanto numeric(14,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS medio_pago_origen varchar(30) NOT NULL DEFAULT 'EFECTIVO',
  ADD COLUMN IF NOT EXISTS medio_pago_destino varchar(30) NOT NULL DEFAULT 'EFECTIVO';
COMMIT;
