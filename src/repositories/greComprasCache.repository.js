const {createHash} = require('node:crypto');
const contexto = ctx => [ctx.usuario, ctx.empresa];
const publico = `id_carga::text,periodo,ticket,estado,activa,fecha_inicio,fecha_generacion_sunat,
  fecha_fin,fecha_activacion,cantidad_registros,mensaje_error`;
const bloqueo = async (db,ctx,periodo) => db.query(
  'SELECT pg_advisory_xact_lock(hashtextextended($1::text,0))',
  [JSON.stringify([ctx.usuario,ctx.empresa,periodo])]);
function crearRepositorio(pool) {
  async function transaccion(fn) {
    const db = await pool.connect();
    try { await db.query('BEGIN'); const result = await fn(db); await db.query('COMMIT'); return result; }
    catch (e) { await db.query('ROLLBACK'); throw e; }
    finally { db.release(); }
  }
  const obtener = async (ctx,id,db=pool) => (await db.query(`SELECT ${publico}
    FROM public.mve_gre_compra_carga WHERE id_usuario=$1 AND documento_id=$2 AND id_carga=$3::bigint`,[...contexto(ctx),id])).rows[0];
  const crear = (ctx,periodo) => transaccion(async db => {
    await bloqueo(db,ctx,periodo);
    // Evita generar tickets duplicados por doble clic; permite recuperar una carga reciente.
    const reciente = (await db.query(`SELECT ${publico} FROM public.mve_gre_compra_carga
      WHERE id_usuario=$1 AND documento_id=$2 AND periodo=$3 AND estado='CARGANDO'
      AND fecha_inicio>clock_timestamp()-interval '15 minutes' ORDER BY mve_gre_compra_carga.id_carga DESC LIMIT 1`,[...contexto(ctx),periodo])).rows[0];
    if (reciente) return {...reciente,reutilizada:true};
    return (await db.query(`INSERT INTO public.mve_gre_compra_carga
      (id_usuario,documento_id,periodo,usuario_solicitante) VALUES ($1,$2,$3,$4) RETURNING ${publico}`,
    [...contexto(ctx),periodo,ctx.actor])).rows[0];
  });
  const ticket = async (ctx,id,resultado) => (await pool.query(`UPDATE public.mve_gre_compra_carga
    SET ticket=$4,fecha_generacion_sunat=$5 WHERE id_usuario=$1 AND documento_id=$2 AND id_carga=$3::bigint
    AND estado='CARGANDO' RETURNING ${publico}`,[...contexto(ctx),id,resultado.ticket,resultado.fecha_generacion])).rows[0];
  const fallar = async (ctx,id,mensaje) => (await pool.query(`UPDATE public.mve_gre_compra_carga
    SET estado='ERROR',fecha_fin=clock_timestamp(),mensaje_error=$4
    WHERE id_usuario=$1 AND documento_id=$2 AND id_carga=$3::bigint AND estado='CARGANDO'
    RETURNING ${publico}`,[...contexto(ctx),id,mensaje])).rows[0];
  const completar = (ctx,carga,nombre,archivo,filas) => transaccion(async db => {
    await bloqueo(db,ctx,carga.periodo);
    const actual = await obtener(ctx,carga.id_carga,db);
    if (!actual || actual.estado !== 'CARGANDO') return actual;
    // La secuencia expresa el orden de solicitud, no el orden de terminacion.
    const nueva = (await db.query(`SELECT 1 FROM public.mve_gre_compra_carga
      WHERE id_usuario=$1 AND documento_id=$2 AND periodo=$3 AND activa AND id_carga>$4::bigint`,
    [...contexto(ctx),carga.periodo,carga.id_carga])).rows.length;
    const columnas = ['linea','clave_documental','car_sunat','fecha_emision','fecha_vencimiento','tipo_comprobante',
      'serie','numero','ano_dam','tipo_doc_proveedor','documento_proveedor','proveedor','moneda','tipo_cambio','total','datos_originales','raw_linea'];
    // Lotes acotados: evita una consulta por cada comprobante y el limite de parametros PG.
    for (let i=0;i<filas.length;i+=500) {
      const lote=filas.slice(i,i+500), valores=[];
      const grupos=lote.map(fila => {
        const campos=[carga.id_carga,...columnas.map(c => c==='datos_originales'?JSON.stringify(fila[c]):fila[c] ?? null)];
        return '('+campos.map(v => {valores.push(v);return '$'+valores.length;}).join(',')+')';
      });
      await db.query(`INSERT INTO public.mve_gre_compra_cache (id_carga,${columnas.join(',')}) VALUES ${grupos.join(',')}`,valores);
    }
    const cantidad=Number((await db.query('SELECT count(*)::integer AS cantidad FROM public.mve_gre_compra_cache WHERE id_carga=$1',[carga.id_carga])).rows[0].cantidad);
    if(cantidad!==filas.length) throw new Error('No coincide la cantidad de comprobantes importados.');
    if(!nueva) await db.query(`UPDATE public.mve_gre_compra_carga SET activa=false
      WHERE id_usuario=$1 AND documento_id=$2 AND periodo=$3 AND activa`,[...contexto(ctx),carga.periodo]);
    return (await db.query(`UPDATE public.mve_gre_compra_carga SET estado='COMPLETA',activa=$4,
      fecha_fin=clock_timestamp(),fecha_activacion=CASE WHEN $4 THEN clock_timestamp() ELSE NULL END,
      cantidad_registros=$5,nombre_archivo=$6,archivo=$7,huella_sha256=$8
      WHERE id_usuario=$1 AND documento_id=$2 AND id_carga=$3::bigint RETURNING ${publico}`,
    [...contexto(ctx),carga.id_carga,!nueva,filas.length,nombre,archivo,createHash('sha256').update(archivo).digest('hex')])).rows[0];
  });
  async function listar(ctx,filtro) {
    const params=[...contexto(ctx),filtro.periodo,filtro.buscar,filtro.serie,filtro.numero,filtro.tipo];
    const cargas=(await pool.query(`SELECT ${publico} FROM public.mve_gre_compra_carga
      WHERE id_usuario=$1 AND documento_id=$2 AND ($3::text='*' OR periodo=$3) AND activa AND estado='COMPLETA'
      ORDER BY periodo DESC`,params.slice(0,3))).rows;
    const data=(await pool.query(`SELECT h.periodo AS sire_periodo,p.id_cache::text AS cache_id,h.id_carga::text AS cache_carga_id,
      p.documento_proveedor AS prov_doc,p.tipo_comprobante AS doc_cod,p.serie AS doc_serie,p.numero AS doc_numero,
      p.tipo_doc_proveedor AS prov_tipo_doc,p.proveedor AS prov_razon_social,p.fecha_emision::text,p.moneda,p.total,p.car_sunat,
      'SIRE' AS origen_dato,'CACHE_COMERCIAL' AS fuente_compra,count(*) OVER()::integer AS total_coincidencias
      FROM public.mve_gre_compra_cache p JOIN public.mve_gre_compra_carga h USING(id_carga)
      WHERE h.id_usuario=$1 AND h.documento_id=$2 AND ($3::text='*' OR h.periodo=$3)
      AND h.activa AND h.estado='COMPLETA' AND p.tipo_comprobante='01'
      AND (($7='ruc' AND p.documento_proveedor=$4)
        OR ($7='proveedor' AND strpos(lower(p.proveedor),lower($4))>0)
        OR ($7='comprobante' AND upper(btrim(p.serie))=$5 AND ltrim(btrim(p.numero),'0')=ltrim($6,'0'))
        OR ($7='texto' AND ($4='' OR strpos(lower(concat_ws(' ',p.proveedor,p.documento_proveedor,p.serie,p.numero)),lower($4))>0)))
      ORDER BY p.fecha_emision DESC,p.proveedor,p.serie,p.numero,h.periodo LIMIT 100`,params)).rows;
    const total=Number(data[0]?.total_coincidencias || 0);
    return {data:data.map(({total_coincidencias,...r})=>r),meta:{fuente:'CACHE_COMERCIAL',periodo:filtro.periodo,
      total,limite:100,truncado:total>100,cargas,
      diagnostico:data.length?'ENCONTRADAS':!cargas.length?'SIN_COMPRAS_CARGADAS':'SIN_COINCIDENCIAS'}};
  }
  return {crear,obtener,ticket,fallar,completar,listar};
}
module.exports = {crearRepositorio};
