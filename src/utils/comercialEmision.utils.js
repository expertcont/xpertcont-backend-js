// Exclusivo del modulo comercial; no usar para transporte/encomiendas.
const periodoComercialValido = (value) => /^\d{4}-(0[1-9]|1[0-2])$/.test(String(value || ''));

const obtenerFechaEmisionComercial = (venta) => {
  const esNota = ['07', '08'].includes(venta.r_cod_ref);
  const value = esNota ? venta.r_fecemi_ref : venta.r_fecemi;
  const fecha = value instanceof Date ? value.toISOString().slice(0, 10) : String(value || '').slice(0, 10);
  const parsed = new Date(`${fecha}T00:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(fecha) || !Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== fecha) {
    throw new Error(esNota
      ? 'La NC/ND no tiene una fecha de emision valida en r_fecemi_ref. Corrija la fecha antes de enviar.'
      : 'El comprobante no tiene una fecha de emision valida.');
  }
  return fecha;
};

const consultarCpeOriginalComercial = async (db, { periodo_original, id_anfitrion, documento_id, r_cod_ref, r_serie_ref, r_numero_ref }) => {
  if (!periodoComercialValido(periodo_original) || !['01', '03'].includes(r_cod_ref) || !r_serie_ref || !r_numero_ref) {
    const error = new Error('Seleccione el periodo y la referencia completa del CPE original.');
    error.status = 400;
    throw error;
  }
  const result = await db.query(`
    SELECT periodo, r_cod, r_serie, r_numero, elemento,
           TO_CHAR(r_fecemi, 'YYYY-MM-DD') AS fecha_original
    FROM public.mve_venta
    WHERE periodo = $1 AND id_usuario = $2 AND documento_id = $3
      AND r_cod = $4 AND r_serie = $5 AND r_numero = $6 AND elemento = 1
      AND COALESCE(r_cod_ref, '') NOT IN ('07', '08')
  `, [periodo_original, id_anfitrion, documento_id, r_cod_ref, r_serie_ref, r_numero_ref]);
  if (result.rows.length !== 1 || !result.rows[0].fecha_original) {
    const error = new Error('No existe un CPE original con fecha valida en el periodo y empresa seleccionados.');
    error.status = 422;
    throw error;
  }
  return result.rows[0];
};

module.exports = { periodoComercialValido, obtenerFechaEmisionComercial, consultarCpeOriginalComercial };
