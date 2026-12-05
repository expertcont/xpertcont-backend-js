const pool = require('../../db');
const fallo = (message, statusCode = 409) => Object.assign(new Error(message), { statusCode });

// Caller must hold the same series advisory lock used by GREM creation.
const eliminarUltimaGrem = async ({ idUsuario, documentoId, periodo, serie, numero, ctrlModUs }) => {
  if (![idUsuario, documentoId, periodo, serie, numero].every(Boolean) ||
      !/^V\d{3}$/.test(serie) || !/^\d{1,8}$/.test(numero)) {
    throw fallo('Identificacion GREM incompleta o invalida.', 400);
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))',
      [JSON.stringify([idUsuario, documentoId]), `31:${serie}`]);
    const key = [idUsuario, documentoId, periodo, serie, numero];
    const { rows } = await client.query(`SELECT vfirmado, glosa, sunat_envio_iniciado_at
      FROM public.mve_transgrem WHERE id_usuario = $1 AND documento_id = $2
        AND periodo = $3 AND cod = '31' AND serie = $4 AND numero = $5 FOR UPDATE`, key);
    const guia = rows[0];
    if (!guia) throw fallo('La GREM ya no existe.', 404);
    if (guia.vfirmado || guia.sunat_envio_iniciado_at || /pendiente de envio a sunat/i.test(guia.glosa || '')) {
      throw fallo('No se puede eliminar una GREM enviada o con un intento de envio a SUNAT. Verifique su estado.');
    }
    await client.query(`SELECT r_numero FROM public.mve_ventaseriectrl
      WHERE id_usuario = $1 AND documento_id = $2 AND r_cod = '31' AND r_serie = $3 FOR UPDATE`,
    [idUsuario, documentoId, serie]);
    const estado = await client.query(`SELECT
      (SELECT MAX(numero::numeric) FROM public.mve_transgrem WHERE id_usuario = $1
        AND documento_id = $2 AND cod = '31' AND serie = $3 AND numero ~ '^[0-9]+$') AS ultimo,
      (SELECT MAX(r_numero::numeric) FROM public.mve_ventaseriectrl WHERE id_usuario = $1
        AND documento_id = $2 AND r_cod = '31' AND r_serie = $3 AND r_numero ~ '^[0-9]+$') AS control,
      (SELECT count(*) FROM public.mve_transgrem WHERE id_usuario = $1 AND documento_id = $2
        AND cod = '31' AND serie = $3 AND numero ~ '^[0-9]+$' AND numero::numeric = $4::numeric) AS coincidencias`,
    [idUsuario, documentoId, serie, numero]);
    const actual = estado.rows[0];
    if (Number(actual.ultimo) !== Number(numero) || Number(actual.control) !== Number(numero) || Number(actual.coincidencias) !== 1) {
      throw fallo('Solo se puede eliminar la ultima GREM de la serie, sin duplicados y con el control de correlativo coincidente.');
    }
    const firmadas = await client.query(`SELECT 1 FROM public.mve_transventa tv
      JOIN public.mve_transgremdet d ON tv.id_usuario = d.id_usuario AND tv.documento_id = d.documento_id
        AND tv.periodo = d.r_periodo AND tv.r_cod = d.r_cod AND tv.r_serie = d.r_serie AND tv.r_numero = d.r_numero
      WHERE d.id_usuario = $1 AND d.documento_id = $2 AND d.periodo = $3 AND d.cod = '31'
        AND d.serie = $4 AND d.numero = $5 AND COALESCE(tv.grem_vfirmado, '') <> '' LIMIT 1`, key);
    if (firmadas.rowCount) throw fallo('Una encomienda vinculada registra envio a SUNAT. No se puede eliminar.');
    await client.query(`UPDATE public.mve_transventa tv SET grem_cod = NULL, grem_serie = NULL,
      grem_numero = NULL, grem_vfirmado = NULL, grem_cdr_descripcion = NULL,
      ctrl_mod = CURRENT_TIMESTAMP, ctrl_mod_us = COALESCE($6::varchar, tv.ctrl_mod_us)
      FROM public.mve_transgremdet d WHERE d.id_usuario = $1 AND d.documento_id = $2 AND d.periodo = $3
        AND d.cod = '31' AND d.serie = $4 AND d.numero = $5
        AND tv.id_usuario = d.id_usuario AND tv.documento_id = d.documento_id AND tv.periodo = d.r_periodo
        AND tv.r_cod = d.r_cod AND tv.r_serie = d.r_serie AND tv.r_numero = d.r_numero AND tv.elemento = 1
        AND tv.grem_cod = '31' AND tv.grem_serie = $4 AND tv.grem_numero = $5`, [...key, ctrlModUs || null]);
    await client.query(`INSERT INTO public.mve_transgrem_archivo_invalidado (documento_id, serie, numero)
      VALUES ($1::varchar, $2::varchar, $3::numeric) ON CONFLICT (documento_id, serie, numero)
      DO UPDATE SET eliminado_at = CURRENT_TIMESTAMP`, [documentoId, serie, numero]);
    for (const tabla of ['mve_transgremdet', 'mve_transgrem']) {
      await client.query(`DELETE FROM public.${tabla} WHERE id_usuario = $1 AND documento_id = $2
        AND periodo = $3 AND cod = '31' AND serie = $4 AND numero = $5`, key);
    }
    await client.query(`UPDATE public.mve_ventaseriectrl SET r_numero = LPAD(($4::numeric - 1)::text, 8, '0')
      WHERE id_usuario = $1 AND documento_id = $2 AND r_cod = '31' AND r_serie = $3`,
    [idUsuario, documentoId, serie, numero]);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally { client.release(); }
};
module.exports = { eliminarUltimaGrem };
