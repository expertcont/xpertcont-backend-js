-- SOLO COMERCIAL. Ejecutar antes de desplegar el backend administrativo nuevo.
-- Nuevo parametro 21: p_periodo_original. No modifica la funcion de 20 argumentos.
-- No actualiza notas historicas ni tablas de transporte/encomiendas.
CREATE OR REPLACE FUNCTION public.fve_crear_comprobante_ref (
    p_id_usuario varchar,
    p_documento_id varchar,
    p_periodo varchar,
    p_id_invitado varchar,
    p_fecha date,
    p_r_cod varchar,
    p_r_serie varchar,
    p_r_numero varchar,
    p_r_cod_emitir varchar,
    p_r_id_doc varchar,
    p_r_documento_id varchar,
    p_r_razon_social varchar,
    p_r_direccion varchar,
    p_r_cod_ref varchar,
    p_r_serie_ref varchar,
    p_r_numero_ref varchar,
    p_r_idmotivo_ref varchar,
    p_r_moneda varchar,
    p_r_forma_pago_id varchar,
    p_dias_credito integer,
    p_periodo_original varchar
)
RETURNS TABLE (
    r_cod varchar, r_serie varchar, r_numero varchar,
    elemento integer, r_fecemi date, r_monto_total numeric
)
LANGUAGE plpgsql
VOLATILE
CALLED ON NULL INPUT
SECURITY INVOKER
PARALLEL UNSAFE
AS $body$
DECLARE
    v_r_serie varchar;
    v_r_numero varchar;
    v_exito boolean;
    v_record RECORD;
    v_elemento integer;
    v_fecha_nota date;
    v_fecha_original date;
BEGIN
    IF p_r_cod_emitir IS NULL OR p_r_cod_emitir NOT IN ('07', '08') THEN
        RAISE EXCEPTION 'Solo se permite emitir NC (07) o ND (08)';
    END IF;
    IF p_periodo IS NULL OR p_periodo !~ '^[0-9]{4}-(0[1-9]|1[0-2])$'
       OR p_periodo_original IS NULL
       OR p_periodo_original !~ '^[0-9]{4}-(0[1-9]|1[0-2])$' THEN
        RAISE EXCEPTION 'Indique el periodo del pedido y el periodo del CPE original (AAAA-MM)';
    END IF;
    IF p_r_cod IS DISTINCT FROM 'NP' THEN
        RAISE EXCEPTION 'La emision de notas requiere un pedido NP en proceso';
    END IF;
    IF p_r_cod_ref IS NULL OR p_r_cod_ref NOT IN ('01', '03') THEN
        RAISE EXCEPTION 'El CPE original debe ser una factura o boleta';
    END IF;

    -- Una sola particion, por PK completa. El bloqueo del original serializa
    -- las emisiones asociadas a ese mismo CPE durante esta transaccion.
    BEGIN
        SELECT original.r_fecemi
        INTO STRICT v_fecha_original
        FROM public.mve_venta AS original
        WHERE original.periodo = p_periodo_original
          AND original.id_usuario = p_id_usuario
          AND original.documento_id = p_documento_id
          AND original.r_cod = p_r_cod_ref
          AND original.r_serie = p_r_serie_ref
          AND original.r_numero = p_r_numero_ref
          AND original.elemento = 1
          AND COALESCE(original.r_cod_ref, '') NOT IN ('07', '08')
        FOR UPDATE;
    EXCEPTION WHEN NO_DATA_FOUND THEN
        RAISE EXCEPTION 'No existe el CPE original en el periodo y empresa indicados';
    END;

    -- Se conserva la fecha elegida al clonar/editar, no p_fecha ni CURRENT_DATE.
    BEGIN
        SELECT pedido.r_fecemi
        INTO STRICT v_fecha_nota
        FROM public.mve_venta AS pedido
        WHERE pedido.periodo = p_periodo
          AND pedido.id_usuario = p_id_usuario
          AND pedido.documento_id = p_documento_id
          AND pedido.r_cod = p_r_cod
          AND pedido.r_serie = p_r_serie
          AND pedido.r_numero = p_r_numero
          AND pedido.elemento = 1
        FOR UPDATE;
    EXCEPTION WHEN NO_DATA_FOUND THEN
        RAISE EXCEPTION 'No existe el pedido clonado en el periodo indicado';
    END;

    IF v_fecha_original IS NULL OR v_fecha_nota IS NULL THEN
        RAISE EXCEPTION 'El CPE original y el pedido clonado deben tener fecha';
    END IF;
    IF v_fecha_nota < v_fecha_original THEN
        RAISE EXCEPTION 'La fecha de la nota no puede ser anterior a la del CPE original';
    END IF;
    IF TO_CHAR(v_fecha_nota, 'YYYY-MM') <> p_periodo THEN
        RAISE EXCEPTION 'La fecha del pedido clonado no pertenece al periodo de la nota';
    END IF;

    -- Mantener la seleccion de serie autorizada del flujo comercial.
    SELECT ss.r_serie
    INTO v_r_serie
    FROM public.mad_seguridad_serie AS ss
    WHERE ss.id_usuario = p_id_usuario
      AND ss.documento_id = p_documento_id
      AND ss.id_invitado = p_id_invitado
      AND ss.r_cod = p_r_cod_emitir
      AND (p_r_cod_emitir <> '07' OR ss.r_serie LIKE LEFT(p_r_serie_ref, 1) || '%')
    ORDER BY ss.r_serie
    LIMIT 1;

    IF NOT FOUND OR v_r_serie IS NULL THEN
        RAISE EXCEPTION 'No existe serie autorizada para emitir la nota';
    END IF;

    v_r_numero := public.fve_genera01_correl(
        p_id_usuario, p_documento_id, p_r_cod_emitir, v_r_serie
    );
    -- Conservar el mecanismo existente de elementos multiples del CPE.
    v_elemento := public.fve_genera_venta_elem(
        p_id_usuario, p_documento_id, p_r_cod_ref, p_r_serie_ref, p_r_numero_ref
    );
    IF v_r_numero IS NULL OR v_elemento IS NULL OR v_elemento <= 1 THEN
        RAISE EXCEPTION 'No se pudo obtener el correlativo o elemento de la nota';
    END IF;

    UPDATE public.mve_ventadet AS mv
    SET r_cod = p_r_cod_ref,
        r_serie = p_r_serie_ref,
        r_numero = p_r_numero_ref,
        elemento = v_elemento,
        r_fecemi = v_fecha_original
    WHERE mv.periodo = p_periodo
      AND mv.id_usuario = p_id_usuario
      AND mv.documento_id = p_documento_id
      AND mv.r_cod = p_r_cod
      AND mv.r_serie = p_r_serie
      AND mv.r_numero = p_r_numero
      AND mv.elemento = 1;

    UPDATE public.mve_venta AS mv
    SET r_cod = p_r_cod_ref,
        r_serie = p_r_serie_ref,
        r_numero = p_r_numero_ref,
        elemento = v_elemento,
        r_cod_ref = p_r_cod_emitir,
        r_serie_ref = v_r_serie,
        r_numero_ref = v_r_numero,
        r_fecemi_ref = v_fecha_nota,
        r_fecemi = v_fecha_original,
        r_idmotivo_ref = p_r_idmotivo_ref,
        r_moneda = p_r_moneda,
        r_forma_pago_id = p_r_forma_pago_id,
        dias_credito = p_dias_credito,
        r_id_doc = p_r_id_doc,
        r_documento_id = p_r_documento_id,
        r_razon_social = p_r_razon_social,
        r_direccion = p_r_direccion
    WHERE mv.periodo = p_periodo
      AND mv.id_usuario = p_id_usuario
      AND mv.documento_id = p_documento_id
      AND mv.r_cod = p_r_cod
      AND mv.r_serie = p_r_serie
      AND mv.r_numero = p_r_numero
      AND mv.elemento = 1
    RETURNING mv.r_cod, mv.r_serie, mv.r_numero, mv.elemento,
              mv.r_fecemi, mv.r_monto_total INTO STRICT v_record;

    v_exito := public.fve_genera02_correl(
        p_id_usuario, p_documento_id, p_r_cod_emitir, v_r_serie
    );
    IF v_exito IS DISTINCT FROM TRUE THEN
        RAISE EXCEPTION 'No se pudo confirmar el correlativo de la nota';
    END IF;

    RETURN QUERY SELECT v_record.r_cod, v_record.r_serie, v_record.r_numero,
                        v_record.elemento, v_record.r_fecemi, v_record.r_monto_total;
END;
$body$;
