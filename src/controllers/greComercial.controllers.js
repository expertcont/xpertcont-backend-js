const { crearServicio } = require('../services/greComercial.service');
const service = crearServicio(require('../db'));
const ejecutar = (accion) => async (req,res) => {
  const ctx = {usuario:req.params.id_anfitrion,actor:req.params.id_invitado,empresa:req.params.documento_id};
  try {
    const trusted = req.user?.email || req.auth?.payload?.email;
    if (trusted && trusted !== ctx.actor) return res.status(403).json({message:'Usuario de sesión inválido.'});
    const key = {periodo:req.params.periodo,cod:req.params.cod,serie:req.params.serie,numero:req.params.numero};
    let data;
    if (accion === 'listado') data = await service.listado(ctx,req.query);
    if (accion === 'detalle') data = await service.detalle(ctx,key);
    if (accion === 'catalogos') data = await service.catalogos(ctx);
    if (accion === 'compras') data = await service.compras(ctx,req.query);
    if (accion === 'comprasCache') data = await service.comprasCache(ctx,req.query);
    if (accion === 'sesionPortalCompras') data = await service.sesionPortalCompras(ctx);
    if (accion === 'generarSesionPortalCompras') data = await service.sesionPortalCompras(ctx,true);
    if (accion === 'xmlCompraCache') data = await service.xmlCompraCache(ctx,req.params.id_cache);
    if (accion === 'xmlCompraCacheTercero') data = await service.xmlCompraCache(ctx,req.params.id_cache,true);
    if (accion === 'actualizarCompras') data = await service.actualizarCompras(ctx,req.body);
    if (accion === 'consultarCargaCompras') data = await service.consultarCargaCompras(ctx,req.params.id_carga);
    if (accion === 'crear') data = await service.guardar(ctx,req.body);
    if (accion === 'editar') data = await service.guardar(ctx,req.body,key);
    if (accion === 'anular') data = await service.anular(ctx,key,req.body.version);
    const pendiente = ['actualizarCompras','consultarCargaCompras'].includes(accion) && data.carga?.estado === 'CARGANDO';
    if (pendiente) res.set('Retry-After','5');
    return res.status(accion === 'crear' ? 201 : pendiente ? 202 : 200).json(data);
  } catch(err) {
    const schema = ['42P01','42703','42883','42P10'].includes(err.code);
    const conflict = ['23505','23503','23514','22001','22003'].includes(err.code);
    const status=err.status || err.statusCode || (schema ? 503 : conflict ? 409 : 500);
    const codigo=err.code || 'GRE_ERROR',etapa=err.etapaGre || accion;
    if(err.code || status>=500)console.error('[GRE comercial]',{
      accion,etapa,codigo,tabla:err.table || err.tablaGre,columna:err.column,
      restriccion:err.constraint,mensaje:String(err.message || '').slice(0,500),
    });
    const diagnostico=`Código ${codigo}; etapa ${etapa}`;
    return res.status(status).json({
      ...(err.carga_id ? {carga_id:err.carga_id} : {}),
      ...(status>=500 ? {codigo,etapa} : {}),
      message:err.status || err.statusCode ? err.mensajePublico || err.message
        : err.code==='23502' ? `La base exige un valor para ${err.table || err.tablaGre || 'la tabla'}.${err.column || 'campo requerido'}. ${diagnostico}.`
          : schema ? `El esquema GRE comercial o sus funciones no están completos. ${diagnostico}.`
            : conflict ? 'No se pudo guardar: revisa los datos, las referencias y el correlativo de la guía.'
              : `No se pudo procesar la guía comercial. ${diagnostico}.`
    });
  }
};
module.exports = {ejecutar};
