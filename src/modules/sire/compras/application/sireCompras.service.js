const { parsearTextoCompras, compararCompras } = require('../domain/compras');
const { validarCompra } = require('../domain/personalizada');
const { descargarComprobanteCpe } = require('../../../../services/cpe/consultacpe.service');
const { obtenerTokenPortalCpe } = require('../../../../services/cpe/loginPortalSunat.service');
const { resumirToken } = require('../../../../services/cpe/diagnosticoSunat');
const { obtenerTokenSireLegacy } = require('../../../../services/sire/sireLegacyToken.service');
const descargarXmlApiPeru = require('../../../../services/cpe/apiperuXml.service');
// Puertos inyectados: la aplicacion no conoce Express, PostgreSQL ni Comercial.
module.exports = ({ propuestas: repo, comprasSistema, tickets, sunat, leerArchivo, tokenPortal = obtenerTokenPortalCpe }) => {
const fallo = (message, statusCode = 400) => Object.assign(new Error(message), { statusCode });
const validar = (entrada = {}) => {
  const idAnfitrion = String(entrada.id_anfitrion || '').trim();
  const documentoId = String(entrada.documento_id || '').trim();
  const m = String(entrada.periodo || '').trim().match(/^(\d{4})-?(0[1-9]|1[0-2])$/);
  if (!idAnfitrion || idAnfitrion.length > 50 || !/^\d{11}$/.test(documentoId) || !m) throw fallo('Selecciona una empresa con RUC de 11 digitos y un periodo valido.');
  return { idAnfitrion, documentoId, periodo: `${m[1]}-${m[2]}`, idLibro: '080000' };
};
const recuperar = async (entrada) => {
  const p = validar(entrada);
  const ticketGuardado = await tickets.obtenerDatosTicketPropuestaSire(p);
  const resultados = await Promise.allSettled([
    repo.obtenerPropuesta(p, ticketGuardado?.sire_tpropuesta || ''), comprasSistema.obtenerComprasSistema(p),
  ]);
  const ticket = ticketGuardado?.sire_tpropuesta || '';
  const advertencias = [];
  for (const [i, resultado] of resultados.entries()) {
    if (resultado.status !== 'rejected') continue;
    if (i===0 && !ticket) throw resultado.reason;
    if (i===1 && ['42P01','42703'].includes(resultado.reason.code)) continue;
    console.error('Error recuperando SIRE Compras (' + (i === 0 ? 'propuesta' : 'registro') + '):', resultado.reason.message);
    advertencias.push(i === 0
      ? 'El ticket se recupero, pero no se pudo cargar la propuesta guardada. Vuelve a consultar su estado.'
      : 'El registro interno opcional no esta disponible. Puedes trabajar con SUNAT y las compras por declarar.');
  }
  const propuesta = resultados[0].status === 'fulfilled' ? resultados[0].value : null;
  if (propuesta?.conciliacion_pendiente) advertencias.push('La nueva descarga requiere conciliacion; la personalizada mantiene los ajustes anteriores.');
  const sistema = resultados[1].status === 'fulfilled' ? resultados[1].value : [];
  const sistemaDisponible = sistema.length>0;
  return { ticket: ticket || propuesta?.ticket || '', fecha_generacion: ticketGuardado?.sire_tpropuesta_fecha_generacion || null,
    propuesta, sistema, sistema_disponible: sistemaDisponible, registro_interno_opcional:true, modo_trabajo:'CONTADOR', advertencia: advertencias.join(' '),
    comparacion: propuesta && sistemaDisponible ? compararCompras(propuesta.detalle, sistema) : [] };
};
const generarTicket = async (entrada) => {
  const p=validar(entrada);
  const resultado=await sunat.generarTicketPropuestaSire({...p,reutilizarExistente:entrada.reutilizar_existente!==false});
  await repo.registrarDatos(p,resultado.ticket,resultado.fecha_generacion);
  return resultado;
};
const consultar = async (entrada) => {
  const p = validar(entrada);
  const datos = await tickets.obtenerDatosTicketPropuestaSire(p);
  const ticket = datos?.sire_tpropuesta;
  if (!ticket) throw fallo('Primero genera el ticket de la propuesta de compras.');
  if (entrada.ticket !== ticket) throw fallo('El ticket cambio. Recupera el estado del periodo antes de consultar.', 409);
  const respuesta = await sunat.consultarEstadoTicketSire({ ...p, ticket });
  const registro = (respuesta.registros || []).find(r => String(r.numTicket) === String(ticket)
    && String(r.perTributario) === p.periodo.replace('-', '') && Number(r.codProceso) === 10
    && (!r.codLibro || String(r.codLibro) === p.idLibro));
  if (!registro) return { listo: false, message: 'SUNAT aun no devuelve el ticket de compras solicitado.' };
  const lista = valor => Array.isArray(valor) ? valor : valor ? [valor] : [];
  const detalles = lista(registro.detalleTicket).filter(r => !r.numTicket || String(r.numTicket) === String(ticket));
  const codigo = valor => String(valor ?? '').padStart(2, '0');
  if ([registro.codEstadoProceso, ...detalles.map(r => r.codEstadoEnvio)].map(codigo).includes('03')) throw fallo('SUNAT rechazo la descarga de la propuesta de compras.', 422);
  const reportes = lista(registro.archivoReporte);
  const reporte = reportes.find(r => r.nomArchivoReporte) || detalles.find(r => r.nomArchivoReporte);
  const nombreArchivo = reporte?.nomArchivoReporte;
  const estado = codigo(registro.codEstadoProceso ?? detalles[0]?.codEstadoEnvio);
  if (!['04', '06'].includes(estado) || !nombreArchivo) return { listo: false, message: registro.desEstadoProceso || 'La propuesta de compras sigue en proceso.' };
  const tipoArchivo = reporte.codTipoArchivoReporte !== undefined
    ? reporte.codTipoArchivoReporte : reporte.codTipoAchivoReporte;
  const archivo = await sunat.descargarPropuestaSire({ ...p, ticket, nombreArchivo, codTipoArchivoReporte: tipoArchivo });
  const detalle = parsearTextoCompras({ contenido: leerArchivo(archivo.buffer), documentoId: p.documentoId, periodo: p.periodo });
  detalle.forEach(r=>validarCompra(r,p.periodo));
  // No sobrescribir una propuesta si otro usuario genero un ticket nuevo durante la descarga.
  const actual = await tickets.obtenerDatosTicketPropuestaSire(p);
  if (actual?.sire_tpropuesta !== ticket) throw fallo('Se genero otro ticket durante la descarga. Recupera el estado del periodo.', 409);
  const guardado = await repo.guardarPropuesta(p, ticket, nombreArchivo, archivo.buffer, detalle);
  return { listo: true, conciliacion_pendiente: Boolean(guardado?.conciliacion_pendiente), cantidad_registros: detalle.length, message: guardado?.conciliacion_pendiente ? 'Propuesta descargada. Revisa la conciliacion; tus ajustes siguen conservados.' : 'Propuesta SUNAT cargada automaticamente en Compras por declarar.' };
};
const descargar = async (entrada) => {
  const p = validar(entrada);
  const datos = await tickets.obtenerDatosTicketPropuestaSire(p);
  const propuesta = datos?.sire_tpropuesta ? await repo.obtenerArchivo(p, datos.sire_tpropuesta) : null;
  if (!propuesta) throw fallo('Consulta e importa la propuesta antes de descargar su archivo.', 404);
  return propuesta;
};
// Descarga el archivo original de SUNAT sin parsearlo ni guardarlo. Es útil
// para diagnosticar una fila que el importador no puede interpretar.
const descargarArchivoCrudo = async (entrada) => {
  const p = validar(entrada);
  const datos = await tickets.obtenerDatosTicketPropuestaSire(p);
  const ticket = datos?.sire_tpropuesta;
  if (!ticket) throw fallo('Primero genera el ticket de la propuesta de compras.');
  const respuesta = await sunat.consultarEstadoTicketSire({ ...p, ticket });
  const registro = (respuesta.registros || []).find(r => String(r.numTicket) === String(ticket)
    && String(r.perTributario) === p.periodo.replace('-', '') && Number(r.codProceso) === 10
    && (!r.codLibro || String(r.codLibro) === p.idLibro));
  if (!registro) throw fallo('SUNAT aun no devuelve el ticket de compras solicitado.', 404);
  const lista = valor => Array.isArray(valor) ? valor : valor ? [valor] : [];
  const detalles = lista(registro.detalleTicket).filter(r => !r.numTicket || String(r.numTicket) === String(ticket));
  const codigo = valor => String(valor ?? '').padStart(2, '0');
  if ([registro.codEstadoProceso, ...detalles.map(r => r.codEstadoEnvio)].map(codigo).includes('03')) {
    throw fallo('SUNAT rechazo la descarga de la propuesta de compras.', 422);
  }
  const reporte = lista(registro.archivoReporte).find(r => r.nomArchivoReporte)
    || detalles.find(r => r.nomArchivoReporte);
  const nombreArchivo = reporte?.nomArchivoReporte;
  const estado = codigo(registro.codEstadoProceso ?? detalles[0]?.codEstadoEnvio);
  if (!['04', '06'].includes(estado) || !nombreArchivo) {
    throw fallo(registro.desEstadoProceso || 'La propuesta de compras sigue en proceso.', 409);
  }
  const tipoArchivo = reporte.codTipoArchivoReporte !== undefined
    ? reporte.codTipoArchivoReporte : reporte.codTipoAchivoReporte;
  const archivo = await sunat.descargarPropuestaSire({ ...p, ticket, nombreArchivo, codTipoArchivoReporte: tipoArchivo });
  return { nombre_archivo: nombreArchivo, archivo: archivo.buffer };
};
// Solo diagnostico: devuelve el token SUNAT con scope api-cpe para pruebas manuales.
// Este token NO debe persistirse ni mostrarse en produccion.
const SCOPE_CPE = 'https://api-cpe.sunat.gob.pe';
// Vigencia real del token segun su JWT (propiedad exp, epoch en segundos).
// Sirve para el contador de operatividad como el de cpe-go: muestra cuanto
// le queda al token cacheado antes de que la proxima llamada regenere.
const vigenciaToken = (token) => {
  try {
    const jwt = JSON.parse(Buffer.from(String(token).split('.')[1], 'base64').toString('utf8'));
    const exp = Number(jwt.exp) || 0;
    if (!exp) return null;
    const segundosRestantes = Math.max(0, exp - Math.floor(Date.now() / 1000));
    return { expiraSeg: Math.floor(exp * 1000), segundosRestantes, expiraEn: new Date(exp * 1000).toISOString() };
  } catch { return null; }
};
const generarToken = async (entrada) => {
  const p = validar(entrada);
  try {
    const token = await sunat.obtenerTokenSunat({ ...p, scope: SCOPE_CPE, mensajeError: 'SUNAT no devolvio token.' });
    return { token, longitud: token.length, scope: SCOPE_CPE };
  } catch (error) {
    throw Object.assign(error, { statusCode: 502, mensajePublico: `SUNAT rechazo la generacion del token: ${error.message}` });
  }
};

// Diagnostico del token SIRE: genera el token con el password grant de las
// credenciales de la empresa y devuelve SOLO el resumen del JWT (nunca el
// token). Sirve para distinguir el fallo "autenticacion" del API cuando el
// registro de la app no declara los recursos migiegv (alcance Web/Desktop).
// Intento nuevo, sin cache.
const SCOPE_SIRE = 'https://api-sire.sunat.gob.pe';
const generarTokenSire = async (entrada) => {
  const p = validar(entrada);
  const parejaSol = entrada.pareja_sol ?? 'principal';
  if (!['principal', 'secundario'].includes(parejaSol)) throw fallo('Selecciona la pareja SOL primaria o secundaria.');
  try {
    const diagnostico = {};
    const token = await sunat.obtenerTokenSunat({ ...p, scope: SCOPE_SIRE, forzarNuevo: true, parejaSol,
      diagnostico, mensajeError: 'SUNAT no devolvio token SIRE.' });
    const resumen = resumirToken(token, p.documentoId);
    return {
      via: 'sire',
      pareja_sol: parejaSol,
      documento_id: p.documentoId,
      diagnostico,
      scope: SCOPE_SIRE,
      longitud: token.length,
      vigencia: vigenciaToken(token),
      jwtDecodificable: resumen.jwtDecodificable,
      tokenVencido: resumen.tokenVencido,
      migeigvDeclarado: resumen.migeigvDeclarado,
      recursosSire: resumen.recursosSire || [],
      audienciaInterpretable: resumen.audienciaInterpretable,
    };
  } catch (error) {
    throw Object.assign(error, { statusCode: error.statusCode || 502, mensajePublico: `SUNAT rechazo la generacion del token SIRE: ${error.message}` });
  }
};

const generarTokenLegacy = async (entrada) => {
  const p = validar(entrada);
  try {
    const { token, diagnostico } = await obtenerTokenSireLegacy({ idAnfitrion: p.idAnfitrion, documentoId: p.documentoId });
    const resumen = resumirToken(token, p.documentoId);
    return { via: 'sire', modo: 'legacy', pareja_sol: 'secundario', documento_id: p.documentoId,
      diagnostico, scope: SCOPE_SIRE, longitud: token.length, vigencia: vigenciaToken(token),
      jwtDecodificable: resumen.jwtDecodificable, tokenVencido: resumen.tokenVencido,
      migeigvDeclarado: resumen.migeigvDeclarado, recursosSire: resumen.recursosSire || [],
      audienciaInterpretable: resumen.audienciaInterpretable };
  } catch (error) {
    throw Object.assign(error, { statusCode: error.statusCode || 502,
      mensajePublico: `SUNAT rechazo la generacion del token legacy: ${error.message}` });
  }
};

// Solo diagnostico: token via LOGIN PORTAL (Playwright o HTTP), util para
// verificar el fallback con el recurso faltante sin pasar por una descarga.
const generarTokenPortal = async (entrada) => {
  const p = validar(entrada);
  try {
    const diagnostico = {};
    const token = await obtenerTokenPortalCpe({ idAnfitrion: p.idAnfitrion, documentoId: p.documentoId, db: p.db, diagnostico });
    // vigencia: contador de operatividad del token (estilo cpe-go: la UI
    // puede mostrar los segundosRestantes que le quedan antes de expirar).
    return { token, longitud: token.length, via: 'portal', diagnostico, vigencia: vigenciaToken(token) };
  } catch (error) {
    throw Object.assign(error, { statusCode: error.statusCode || 502, mensajePublico: `SUNAT no entrego el token por el login portal: ${error.message}` });
  }
};

// Estado de la sesion existente, sin login y sin exponer el JWT.
const consultarSesionPortal = async entrada => {
  const p=validar(entrada);
  try {
    const token=await tokenPortal({idAnfitrion:p.idAnfitrion,documentoId:p.documentoId,soloCache:true});
    const vigencia=vigenciaToken(token),segundos=vigencia?.segundosRestantes || 0;
    return {disponible:segundos>0,estado:segundos>0?'VIGENTE':vigencia?'VENCIDO':'SIN_VIGENCIA',
      documento_id:p.documentoId,expira_en:vigencia?.expiraEn || null,segundos_restantes:segundos,reutilizado:true};
  }catch(e){
    if(e.statusCode===409)return {disponible:false,estado:e.estadoPortal || 'SIN_TOKEN',documento_id:p.documentoId,expira_en:e.expiraEn || null,segundos_restantes:0};
    throw e;
  }
};

// Descarga XML individual via consultacpe: el token se obtiene dentro del
// backend (scope api-cpe) con las credenciales de la BD y nunca viaja al navegador.
// La API consultacpe exige el RUC del EMISOR (proveedor) y que sea distinto
// del RUC logueado: SUNAT responde codError 104 cuando se envia el RUC del
// receptor en la llave (ej. 20539579356-01-F31P-24575-2).
const descargarXmlComprobante = async (entrada) => {
  const p = validar(entrada);
  const rucEmisor = String(entrada.ruc_emisor || '').replace(/\D/g, '');
  if (rucEmisor.length !== 11 || rucEmisor === p.documentoId) {
    throw fallo('La compra no tiene registrado un RUC de emisor distinto al RUC de la empresa. Revisa el registro en Compras por declarar.', 400);
  }
  try {
    const resultado = await descargarComprobanteCpe({
      ruc: rucEmisor,
      tipo: entrada.tipo_comprobante,
      serie: entrada.serie,
      numero: entrada.numero,
      formato: 'xml',
      idAnfitrion: p.idAnfitrion,
      documentoId: p.documentoId,
    });
    return { nombre_archivo: resultado.nombre_archivo, archivo: resultado.contenido };
  } catch (error) {
    throw Object.assign(error, { statusCode: error.statusCode || 502, mensajePublico: error.mensajePublico || `SUNAT no devolvio el XML del comprobante: ${error.message}` });
  }
};
// Descarga manual usando EXCLUSIVAMENTE el token portal que ya esta en cache.
// No recibe el JWT del navegador, no inicia Playwright y no genera otro token.
const descargarXmlComprobantePortal = async (entrada) => {
  const p = validar(entrada);
  const rucEmisor = String(entrada.ruc_emisor || '').replace(/\D/g, '');
  if (rucEmisor.length !== 11 || rucEmisor === p.documentoId) {
    throw fallo('La compra no tiene registrado un RUC de emisor distinto al RUC de la empresa. Revisa el registro en Compras por declarar.', 400);
  }
  try {
    const diagnostico = {};
    const tokenPortal = await obtenerTokenPortalCpe({
      idAnfitrion: p.idAnfitrion,
      documentoId: p.documentoId,
      db: p.db,
      diagnostico,
      soloCache: true,
    });
    const resumen = resumirToken(tokenPortal, p.documentoId);
    if (resumen.consultacpeDeclarado === false) {
      throw fallo('El token portal vigente no declara consultacpe; genera uno nuevo para diagnosticarlo.', 403);
    }
    const resultado = await descargarComprobanteCpe({
      ruc: rucEmisor,
      tipo: entrada.tipo_comprobante,
      serie: entrada.serie,
      numero: entrada.numero,
      formato: 'xml',
      idAnfitrion: p.idAnfitrion,
      documentoId: p.documentoId,
      tokenAutorizacion: tokenPortal,
      origenToken: 'portal_cache',
    });
    return { nombre_archivo: resultado.nombre_archivo, archivo: resultado.contenido };
  } catch (error) {
    throw Object.assign(error, { statusCode: error.statusCode || 502, mensajePublico: error.mensajePublico || `SUNAT no devolvio el XML con el token portal: ${error.message}` });
  }
};
const descargarXmlComprobanteTercero = async entrada => {
  const p = validar(entrada);
  return descargarXmlApiPeru({idAnfitrion:p.idAnfitrion, documentoId:p.documentoId,
    rucEmisor:String(entrada.ruc_emisor || '').trim(), tipo:String(entrada.tipo_comprobante || ''),
    serie:entrada.serie, numero:entrada.numero});
};
return { recuperar, generarTicket, consultar, descargar, descargarArchivoCrudo, generarToken, generarTokenSire, generarTokenLegacy, generarTokenPortal, consultarSesionPortal, descargarXmlComprobante, descargarXmlComprobantePortal, descargarXmlComprobanteTercero, validar };
};
