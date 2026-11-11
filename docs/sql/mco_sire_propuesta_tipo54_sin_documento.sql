-- Permite la variante SUNAT de propuesta RCE:
-- tipo de comprobante 54 + tipo de documento de proveedor 0 + documento vacío/0.
-- Aplica sobre la tabla padre, por lo que cubre también la partición DEFAULT.
BEGIN;

ALTER TABLE public.mco_sire_propuesta
  DROP CONSTRAINT IF EXISTS mco_sire_propuesta_proveedor_chk;

ALTER TABLE public.mco_sire_propuesta
  ADD CONSTRAINT mco_sire_propuesta_proveedor_chk CHECK (
    length(btrim(tipo_doc_proveedor)) > 0
    AND length(btrim(proveedor)) > 0
    AND (
      (tipo_comprobante = '54' AND tipo_doc_proveedor = '0' AND btrim(documento_proveedor) IN ('', '0'))
      OR (
        length(btrim(documento_proveedor)) > 0
        AND documento_proveedor = r_documento_id
        AND (tipo_doc_proveedor <> '6' OR documento_proveedor ~ '^[0-9]{11}$')
      )
    )
  );

COMMIT;
