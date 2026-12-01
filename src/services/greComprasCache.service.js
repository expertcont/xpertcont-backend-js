const {parsearTextoCompras} = require('../modules/sire/compras/domain/parserRce');
const {validarCompra,clave} = require('../modules/sire/compras/domain/personalizada');
const {leerArchivoPropuesta} = require('../modules/sire/compras/infrastructure/archivoPropuesta');
const fallo = (message,status=400) => Object.assign(new Error(message),{status});
const lista = v => Array.isArray(v)?v:v?[v]:[];
const codigo = v => String(v ?? '').padStart(2,'0');
function crearServicio({repo,sunat}) {
  function periodoValido(periodo) {
    if(!/^\d{4}-(0[1-9]|1[0-2])$/.test(String(periodo || ''))) throw fallo('Selecciona el periodo de compras en formato YYYY-MM.');
    return periodo;
  }
  const parametros = (ctx,periodo) => ({idAnfitrion:ctx.usuario,documentoId:ctx.empresa,periodo,idLibro:'080000'});
  const respuesta = carga => ({carga,listo:carga.estado==='COMPLETA',
    message:carga.estado==='ERROR'?'La actualizacion fallo. Se conserva la cache anterior.':carga.estado==='COMPLETA'
      ? carga.activa?'Compras actualizadas en la cache comercial.':'Carga completa; ya existe una actualizacion mas reciente.'
      :'SUNAT esta preparando la propuesta. Consulta nuevamente el estado.',
    reintentar_en_segundos:carga.estado==='CARGANDO'?5:null});
  async function iniciar(ctx,entrada={}) {
    const periodo=periodoValido(entrada.periodo);
    let carga=await repo.crear(ctx,periodo);
    if(carga.reutilizada) return respuesta(carga);
    try {
      const resultado=await sunat.generar(parametros(ctx,periodo));
      carga=await repo.ticket(ctx,carga.id_carga,resultado);
      return respuesta(carga);
    } catch(e) {
      await repo.fallar(ctx,carga.id_carga,'No se pudo obtener el ticket SUNAT. Inicia una nueva actualizacion.');
      throw Object.assign(fallo(e.mensajePublico || 'No se pudo solicitar la propuesta a SUNAT. Revisa credenciales SIRE y disponibilidad.',e.status || e.statusCode || 502),{carga_id:carga.id_carga});
    }
  }
  async function consultar(ctx,id) {
    if(!/^[1-9]\d{0,18}$/.test(String(id))) throw fallo('Identificador de carga invalido.');
    const carga=await repo.obtener(ctx,id);
    if(!carga) throw fallo('Carga de compras no encontrada para esta empresa.',404);
    if(carga.estado!=='CARGANDO') return respuesta(carga);
    if(!carga.ticket) return respuesta(carga);
    const p={...parametros(ctx,carga.periodo),ticket:carga.ticket};
    let estado;
    try { estado=await sunat.consultar(p); }
    catch(e) { throw fallo(e.mensajePublico || 'No se pudo consultar SUNAT. Reintenta con la misma carga; se conserva la cache anterior.',e.status || e.statusCode || 502); }
    const registro=lista(estado.registros).find(r=>String(r.numTicket)===carga.ticket
      && String(r.perTributario)===carga.periodo.replace('-','') && Number(r.codProceso)===10
      && (!r.codLibro || String(r.codLibro)==='080000'));
    if(!registro) return respuesta(carga);
    const detalles=lista(registro.detalleTicket).filter(r=>!r.numTicket || String(r.numTicket)===carga.ticket);
    if([registro.codEstadoProceso,...detalles.map(r=>r.codEstadoEnvio)].map(codigo).includes('03')) {
      return respuesta(await repo.fallar(ctx,id,'SUNAT rechazo la descarga de la propuesta de compras.'));
    }
    const reporte=lista(registro.archivoReporte).find(r=>r.nomArchivoReporte) || detalles.find(r=>r.nomArchivoReporte);
    if(!['04','06'].includes(codigo(registro.codEstadoProceso ?? detalles[0]?.codEstadoEnvio)) || !reporte?.nomArchivoReporte) return respuesta(carga);
    // Un error temporal de red permite volver a consultar el mismo ticket.
    let archivo;
    try { archivo=await sunat.descargar({...p,nombreArchivo:reporte.nomArchivoReporte,
      codTipoArchivoReporte:reporte.codTipoArchivoReporte ?? reporte.codTipoAchivoReporte ?? '01'}); }
    catch(e) { throw fallo(e.mensajePublico || 'No se pudo descargar SUNAT. Reintenta con la misma carga; se conserva la cache anterior.',e.status || e.statusCode || 502); }
    try {
      const detalle=parsearTextoCompras({contenido:leerArchivoPropuesta(archivo.buffer),documentoId:ctx.empresa,periodo:carga.periodo});
      const claves=new Set();
      const filas=detalle.map(original=>{
        const normal=validarCompra(original,carga.periodo),identidad=clave(normal);
        if(claves.has(identidad)) throw fallo('La propuesta contiene comprobantes repetidos. No se activo la carga.',422);
        claves.add(identidad);
        return {...normal,linea:original.linea,clave_documental:identidad,datos_originales:original,raw_linea:original.raw_linea,
          fecha_vencimiento:normal.fecha_vencimiento || null};
      });
      return respuesta(await repo.completar(ctx,carga,reporte.nomArchivoReporte,archivo.buffer,filas));
    } catch(e) {
      // No exponer SQL, credenciales o datos internos en el mensaje persistido.
      await repo.fallar(ctx,id,e.status || e.statusCode?e.message:'No se pudo validar o guardar la propuesta. Se conserva la cache anterior.');
      throw e;
    }
  }
  return {iniciar,consultar,listar:repo.listar};
}
module.exports = {crearServicio};
