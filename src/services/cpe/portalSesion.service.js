const fallo = (mensaje, statusCode = 503) => Object.assign(new Error(mensaje), { statusCode });
const expiracion = token => {
  try {
    const exp = Number(JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString()).exp);
    return Number.isFinite(exp) && exp > 0 && exp < 8640000000000 ? exp * 1000 : 0;
  } catch { return 0; }
};

// El login se inyecta para conservar el mecanismo existente y probar sin SUNAT.
module.exports = ({ pool, generar, ahora = Date.now }) => async opciones => {
  const { idAnfitrion, documentoId, soloCache = false, diagnostico } = opciones;
  const identidad = [String(idAnfitrion), String(documentoId)];
  const contexto = JSON.stringify(identidad);
  const leer = async db => {
    const { rows } = await db.query(`SELECT token_cifrado, expira_en FROM public.mct_parametros_portal
      WHERE id_usuario = $1 AND documento_id = $2`, identidad);
    const fila = rows[0];
    if (!fila) return { token: null, expira: null };
    const fecha = new Date(fila.expira_en).getTime();
    if (!Number.isFinite(fecha) || fecha <= ahora()) return { token: null, expira: Number.isFinite(fecha) ? new Date(fecha).toISOString() : null };
    // Nombre conservado por compatibilidad con la tabla ya compilada.
    // Por decisión del usuario, el valor se almacena directamente, sin cifrado.
    const token = fila.token_cifrado;
    if (!expiracion(token)) throw fallo('La sesión portal guardada no contiene un token con vencimiento válido.');
    if (expiracion(token) <= ahora()) return { token: null, expira: new Date(expiracion(token) || fecha).toISOString() };
    return { token };
  };
  const reutilizar = token => {
    if (diagnostico) Object.assign(diagnostico, { viaPortal: true, tokenCache: true });
    return token;
  };
  const guardado = await leer(pool);
  if (guardado.token) return reutilizar(guardado.token);
  if (soloCache) throw Object.assign(fallo('No hay una sesión portal vigente. Genera un nuevo token portal SUNAT.', 409), {
    estadoPortal: guardado.expira ? 'VENCIDO' : 'SIN_TOKEN', expiraEn: guardado.expira,
  });
  const cliente = await pool.connect();
  try {
    await cliente.query('BEGIN');
    // Serializa la renovación de esta empresa incluso con varias instancias Railway.
    await cliente.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', ['portal:' + contexto]);
    const reciente = await leer(cliente);
    if (reciente.token) {
      await cliente.query('COMMIT');
      return reutilizar(reciente.token);
    }
    const token = await generar({ ...opciones, db: cliente });
    const expira = expiracion(token);
    if (expira <= ahora()) throw fallo('SUNAT devolvió un token portal sin vigencia válida.', 502);
    await cliente.query(`INSERT INTO public.mct_parametros_portal
      (id_usuario, documento_id, token_cifrado, expira_en, actualizado_en)
      VALUES ($1, $2, $3, $4, CURRENT_TIMESTAMP)
      ON CONFLICT (id_usuario, documento_id) DO UPDATE SET
      token_cifrado = EXCLUDED.token_cifrado, expira_en = EXCLUDED.expira_en, actualizado_en = CURRENT_TIMESTAMP`,
    [...identidad, token, new Date(expira).toISOString()]);
    await cliente.query('COMMIT');
    return token;
  } catch (error) {
    await cliente.query('ROLLBACK').catch(() => {});
    throw error;
  } finally { cliente.release(); }
};
