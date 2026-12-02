-- Aplicación manual. No altera parámetros contables existentes.
CREATE TABLE IF NOT EXISTS public.mct_parametros_portal (
    id_usuario VARCHAR(50) NOT NULL,
    documento_id VARCHAR(20) NOT NULL,
    token_cifrado TEXT NOT NULL,
    expira_en TIMESTAMPTZ NOT NULL,
    actualizado_en TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT mct_parametros_portal_pkey PRIMARY KEY (id_usuario, documento_id)
);
COMMENT ON TABLE public.mct_parametros_portal IS
    'Sesión del portal SUNAT compartida por SIRE Compras y guías comerciales.';
COMMENT ON COLUMN public.mct_parametros_portal.token_cifrado IS
    'Token portal como texto simple; nombre de columna conservado por compatibilidad.';
COMMENT ON COLUMN public.mct_parametros_portal.expira_en IS
    'Fecha y hora de vencimiento del token del portal SUNAT.';
