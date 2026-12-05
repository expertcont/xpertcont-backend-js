// Flujo comercial independiente. No importa ni invoca la emisión individual de ventas.
const {resolverDocumentoId} = require('../utils/libreria.utils');
const errorHttp = (status, message) => Object.assign(new Error(message), { status });
const texto = (value) => String(value ?? '').trim();
function exigir(condition, message, status = 400) { if (!condition) throw errorHttp(status, message); }
function campo(value, max, label, optional = false) {
  const result = texto(value);
  exigir((optional || result.length > 0) && result.length <= max, `${label}: dato requerido o longitud inválida.`);
  return result;
}
function decimal(value, places, label, positive = true) {
  const str = texto(value);
  exigir(new RegExp(`^\\d{1,${14-places}}(?:\\.\\d{1,${places}})?$`).test(str), `${label}: número inválido (hasta ${places} decimales).`);
  const [whole, fraction = ''] = str.split('.');
  const scaled = BigInt(whole) * (10n ** BigInt(places)) + BigInt(fraction.padEnd(places, '0'));
  exigir(!positive || scaled > 0n, `${label} debe ser mayor que cero.`);
  return { value: `${BigInt(whole)}.${fraction.padEnd(places, '0')}`, scaled };
}
function fecha(value, label) {
  const str = texto(value);
  exigir(/^\d{4}-\d{2}-\d{2}$/.test(str) && !Number.isNaN(Date.parse(`${str}T12:00:00Z`)) && new Date(`${str}T12:00:00Z`).toISOString().slice(0, 10) === str, `${label}: fecha inválida.`);
  return str;
}
const keyWhere = 'id_usuario=$1 AND documento_id=$2 AND periodo=$3 AND cod=$4 AND serie=$5 AND numero=$6';
const keyValues = (ctx, key) => [ctx.usuario, ctx.empresa, key.periodo, key.cod, key.serie, key.numero];
const docIdentity = (d) => JSON.stringify([d.prov_doc, d.doc_cod, d.doc_serie, d.doc_numero]);
function validarClave(key) {
  exigir(key.cod === '09' && /^\d{4}-(0[1-9]|1[0-2])$/.test(key.periodo) && /^[A-Za-z0-9]{1,5}$/.test(key.serie) && /^\d{1,22}$/.test(key.numero), 'Clave de guía remitente inválida.');
}

function filtroCompras(query) {
  const periodo=texto(query.periodo);
  exigir(periodo==='*' || /^\d{4}-(0[1-9]|1[0-2])$/.test(periodo),'Período de compras inválido.');
  let tipo=texto(query.tipo_busqueda) || 'texto';
  let buscar=campo(query.buscar,100,'Búsqueda',true);
  let serie=texto(query.serie).toUpperCase(),numero=texto(query.numero);
  if(tipo==='texto' && /^\d{11}$/.test(buscar)) tipo='ruc';
  const combinado=tipo==='texto' && buscar.match(/^([A-Za-z0-9]{1,20})\s*-\s*(\d{1,30})$/);
  if(combinado){tipo='comprobante';serie=combinado[1].toUpperCase();numero=combinado[2];}
  exigir(['texto','ruc','proveedor','comprobante'].includes(tipo),'Selecciona un tipo de búsqueda válido.');
  if(tipo==='ruc') exigir(/^\d{11}$/.test(buscar),'Ingresa el RUC del proveedor con 11 dígitos, sin espacios ni guiones.');
  if(tipo==='proveedor') exigir(buscar.length>=2,'Escribe al menos dos letras del nombre del proveedor.');
  if(tipo==='comprobante') exigir(/^[A-Z0-9]{1,20}$/.test(serie) && /^\d{1,30}$/.test(numero),'Ingresa la serie y el número por separado; por ejemplo F001 y 123.');
  return {periodo,tipo,buscar,serie,numero};
}

// Misma visibilidad de períodos que SIRE Compras, sin modificar ese módulo.
const periodoCompraVisible = `($3::text='*' OR p.periodo_origen=$3::text OR p.periodo_declaracion=$3::text
  OR (p.estado_contador='PENDIENTE' AND p.periodo_declaracion<=$3::text))`;
const coincidenciaCompra = `(($7::text='ruc' AND btrim(p.r_documento_id)=$4::text)
  OR ($7::text='proveedor' AND strpos(lower(p.proveedor),lower($4::text))>0)
  OR ($7::text='comprobante' AND upper(btrim(p.r_serie))=$5::text AND ltrim(btrim(p.r_numero),'0')=ltrim($6::text,'0'))
  OR ($7::text='texto' AND ($4::text='' OR strpos(lower(concat_ws(' ',p.proveedor,p.r_documento_id,p.r_serie,p.r_numero,p.fecha_emision::text)),lower($4::text))>0)))`;

function validarFormulario(body, hoy) {
  exigir(body && typeof body === 'object', 'Formulario inválido.');
  for (const key of ['fecha_emision', 'hora_emision', 'periodo', 'numero', 'cod', 'estado', 'vfirmado']) {
    exigir(body[key] === undefined, `El servidor asigna ${key}.`);
  }
  const cabecera = {};
  cabecera.serie = campo(body.serie, 5, 'Serie').toUpperCase();
  exigir(/^T[A-Z0-9]{3}$/.test(cabecera.serie), 'Selecciona una serie GRE remitente de cuatro caracteres que empiece por T.');
  cabecera.fecha_traslado = fecha(body.fecha_traslado, 'Fecha de traslado');
  exigir(cabecera.fecha_traslado >= hoy, 'La fecha de traslado debe ser igual o posterior a la emisión.');
  cabecera.guia_motivo_id = campo(body.guia_motivo_id, 2, 'Motivo de traslado');
  exigir(/^\d{2}$/.test(cabecera.guia_motivo_id), 'Motivo inválido.');
  cabecera.guia_modalidad_id = '01';
  for (const prefijo of ['partida', 'llegada']) {
    cabecera[`${prefijo}_ubigeo`] = campo(body[`${prefijo}_ubigeo`], 6, `Ubigeo de ${prefijo}`);
    exigir(/^\d{6}$/.test(cabecera[`${prefijo}_ubigeo`]), `Ubigeo de ${prefijo} inválido.`);
    cabecera[`${prefijo}_direccion`] = campo(body[`${prefijo}_direccion`], 300, `Dirección de ${prefijo}`);
  }
  cabecera.transp_ruc = campo(body.transp_ruc, 11, 'RUC del transportista');
  exigir(/^\d{11}$/.test(cabecera.transp_ruc), 'RUC del transportista inválido.');
  cabecera.transp_razon_social = campo(body.transp_razon_social, 300, 'Razón social del transportista');
  cabecera.transp_mtc = campo(body.transp_mtc, 50, 'Registro MTC', true) || null;
  cabecera.destinatario_tipo = campo(body.destinatario_tipo, 2, 'Tipo de documento del destinatario');
  cabecera.destinatario_ruc_dni = campo(body.destinatario_ruc_dni, 20, 'Documento del destinatario');
  exigir(['1', '6'].includes(cabecera.destinatario_tipo), 'El destinatario debe usar DNI o RUC en esta etapa.');
  exigir(new RegExp(cabecera.destinatario_tipo === '6' ? '^\\d{11}$' : '^\\d{8}$').test(cabecera.destinatario_ruc_dni), 'Documento del destinatario inválido.');
  cabecera.destinatario_razon_social = campo(body.destinatario_razon_social, 300, 'Nombre del destinatario');
  cabecera.glosa = campo(body.glosa, 500, 'Observaciones', true) || null;
  const esCompra = cabecera.guia_motivo_id === '02';
  const documentosEntrada = body.documentos ?? [];
  exigir(Array.isArray(documentosEntrada) && documentosEntrada.length <= 100, 'Se admiten hasta 100 facturas de sustento.');
  exigir(!esCompra || documentosEntrada.length > 0, 'Para el motivo Compra agrega al menos una factura de proveedor.');
  const identities = new Set();
  const documentos = documentosEntrada.map((raw, index) => {
    const doc = { ...raw, doc_item: index + 1 };
    doc.prov_doc = campo(raw.prov_doc, 20, 'RUC del proveedor');
    exigir(/^\d{11}$/.test(doc.prov_doc), 'RUC del proveedor inválido.');
    doc.doc_cod = '01';
    exigir(!raw.doc_cod || raw.doc_cod === '01', 'Solo se admiten facturas de compra.');
    doc.doc_serie = campo(raw.doc_serie, 20, 'Serie de factura');
    doc.doc_numero = campo(raw.doc_numero, 30, 'Número de factura');
    exigir(!identities.has(docIdentity(doc)), 'Una factura está repetida en la guía.');
    identities.add(docIdentity(doc));
    exigir(['SIRE', 'MANUAL'].includes(raw.origen_dato), 'Origen de factura inválido.');
    return doc;
  });
  exigir(Array.isArray(body.items) && body.items.length > 0 && body.items.length <= 1000, 'Agrega entre 1 y 1000 ítems.');
  let pesoTotal = 0n;
  const items = body.items.map((raw, index) => {
    const docItem = raw.doc_item === null || raw.doc_item === undefined || raw.doc_item === '' ? null : Number(raw.doc_item);
    exigir(docItem === null ? !esCompra : Number.isInteger(docItem) && docItem >= 1 && docItem <= documentos.length, `Ítem ${index + 1}: selecciona su factura.`);
    const cantidad = decimal(raw.cantidad, 2, `Cantidad del ítem ${index + 1}`);
    const peso = decimal(raw.peso, 3, `Peso del ítem ${index + 1}`);
    pesoTotal += peso.scaled;
    return {
      item: index + 1, doc_item: docItem, cantidad: cantidad.value, peso: peso.value,
      descripcion: campo(raw.descripcion, 500, 'Descripción del ítem'),
      id_producto: campo(raw.id_producto, 50, 'Producto', true) || null,
      cont_und: campo(raw.cont_und, 10, 'Unidad'),
      cod_proveedor: campo(raw.cod_proveedor, 50, 'Código del proveedor', true) || null,
      origen_item: 'MANUAL',
    };
  });
  exigir(pesoTotal <= 99999999999999n, 'El peso total excede la capacidad permitida.');
  cabecera.peso_total = `${pesoTotal / 1000n}.${String(pesoTotal % 1000n).padStart(3, '0')}`;
  return { cabecera, documentos, items };
}

function crearServicio(pool,opciones = {}) {
  const sesionesPortalPendientes=new Map();
  let cacheCompras;
  function cacheComercial() {
    if (!cacheCompras) cacheCompras = require('./greComprasCache.service').crearServicio({
      repo:require('../repositories/greComprasCache.repository').crearRepositorio(pool),
      sunat:require('./greComprasSunat.service').crearCliente(),
    });
    return cacheCompras;
  }
  async function actualizarCompras(ctx,entrada) {
    await acceso(ctx);
    return cacheComercial().iniciar(ctx,entrada);
  }
  async function consultarCargaCompras(ctx,id) {
    await acceso(ctx);
    return cacheComercial().consultar(ctx,id);
  }
  async function comprasCache(ctx,query) {
    await acceso(ctx);
    return cacheComercial().listar(ctx,filtroCompras(query));
  }
  function estadoTokenPortal(token) {
    let exp;
    try {exp=Number(JSON.parse(Buffer.from(token.split('.')[1],'base64url').toString('utf8')).exp);}
    catch {exp=NaN;}
    if(!Number.isFinite(exp) || exp<=0 || exp>8640000000000)exp=NaN;
    const segundos=Number.isFinite(exp)?Math.max(0,Math.floor(exp-Date.now()/1000)):0;
    return {disponible:segundos>0,estado:segundos>0?'VIGENTE':Number.isFinite(exp)?'VENCIDO':'SIN_VIGENCIA',
      expira_en:Number.isFinite(exp)?new Date(exp*1000).toISOString():null,segundos_restantes:segundos};
  }
  async function sesionPortalCompras(ctx,generar=false) {
    await acceso(ctx);
    const obtenerPortal=opciones.tokenPortal || require('./cpe/loginPortalSunat.service').obtenerTokenPortalCpe;
    const diagnostico={};
    try {
      const args={idAnfitrion:ctx.usuario,documentoId:ctx.empresa,soloCache:!generar,diagnostico};
      let token;
      if(generar){
        // Cancelar/reintentar en el navegador no debe iniciar varios logins.
        const clave=JSON.stringify([ctx.usuario,ctx.empresa]);
        let pendiente=sesionesPortalPendientes.get(clave);
        if(!pendiente){
          pendiente=Promise.resolve().then(async()=>({token:await obtenerPortal(args),diagnostico}));
          sesionesPortalPendientes.set(clave,pendiente);
          pendiente.finally(()=>sesionesPortalPendientes.delete(clave)).catch(()=>{});
        }
        const resultado=await pendiente;token=resultado.token;Object.assign(diagnostico,resultado.diagnostico);
      }else token=await obtenerPortal(args);
      return {...estadoTokenPortal(token),documento_id:ctx.empresa,reutilizado:Boolean(diagnostico.tokenCache)};
    } catch(e) {
      if(!generar && (e.statusCode===409 || e.status===409)) return {disponible:false,estado:e.estadoPortal || 'SIN_TOKEN',documento_id:ctx.empresa,expira_en:e.expiraEn || null,segundos_restantes:0};
      throw e;
    }
  }
  async function xmlCompraCache(ctx,id,tercero=false) {
    await acceso(ctx);
    exigir(/^[1-9]\d{0,18}$/.test(String(id)), 'Selecciona una factura válida.');
    const {rows}=await pool.query(`SELECT h.periodo AS sire_periodo,p.id_cache::text AS cache_id,
      p.documento_proveedor AS prov_doc,p.tipo_comprobante AS doc_cod,p.serie AS doc_serie,p.numero AS doc_numero,
      p.tipo_doc_proveedor AS prov_tipo_doc,p.proveedor AS prov_razon_social,p.fecha_emision::text,p.moneda,p.total,
      p.car_sunat,'SIRE' AS origen_dato,'CACHE_COMERCIAL' AS fuente_compra
      FROM public.mve_gre_compra_cache p JOIN public.mve_gre_compra_carga h USING(id_carga)
      WHERE h.id_usuario=$1 AND h.documento_id=$2 AND p.id_cache=$3::bigint
      AND h.activa AND h.estado='COMPLETA' AND p.tipo_comprobante='01'`,[ctx.usuario,ctx.empresa,id]);
    exigir(rows.length===1,'La factura ya no está en la caché activa de esta empresa. Busca nuevamente.',409);
    const documento=rows[0];
    let resultado;
    if(tercero){
      const descargarTercero=opciones.descargarXmlTercero || require('./cpe/apiperuXml.service');
      const data=await descargarTercero({idAnfitrion:ctx.usuario,documentoId:ctx.empresa,
        rucEmisor:documento.prov_doc,tipo:documento.doc_cod,serie:documento.doc_serie,numero:documento.doc_numero});
      resultado={nombre_archivo:data.nombre_archivo,contenido:data.archivo};
    }else{
    // Reusa la sesion portal compartida con SIRE Compras. El servicio existente
    // reutiliza la sesión guardada por titular/empresa, sin iniciar otro login.
    // El JWT no se devuelve al navegador comercial.
    const obtenerPortal=opciones.tokenPortal || require('./cpe/loginPortalSunat.service').obtenerTokenPortalCpe;
    const tokenPortal=await obtenerPortal({idAnfitrion:ctx.usuario,documentoId:ctx.empresa,soloCache:true});
    exigir(estadoTokenPortal(tokenPortal).disponible,'El token portal venció o no tiene vigencia válida. Verifica la sesión y vuelve a intentar.',409);
    const descargarXml=opciones.descargarXml || require('./cpe/consultacpe.service').descargarComprobanteCpe;
    resultado=await descargarXml({
      ruc:documento.prov_doc,tipo:documento.doc_cod,serie:documento.doc_serie,numero:documento.doc_numero,
      formato:'xml',idAnfitrion:ctx.usuario,documentoId:ctx.empresa,
      tokenAutorizacion:tokenPortal,origenToken:'portal_cache',
    });
    }
    exigir(Buffer.isBuffer(resultado.contenido) && resultado.contenido.length<=2*1024*1024,'El XML supera el límite de 2 MB o no es válido.',422);
    let xml;
    try {xml=new TextDecoder('utf-8',{fatal:true}).decode(resultado.contenido);}
    catch {throw errorHttp(422,'El XML no está codificado en UTF-8. Carga el archivo original del proveedor.');}
    return {documento,nombre_archivo:resultado.nombre_archivo,xml};
  }
  async function acceso(ctx, db = pool) {
    exigir(ctx.usuario && ctx.actor && /^\d{11}$/.test(ctx.empresa), 'Empresa o usuario inválidos.');
    const { rows } = await db.query(`SELECT c.razon_social FROM mad_usuariocontabilidad c
      WHERE c.id_usuario=$1 AND c.documento_id=$2 AND c.tipo='ADMIN'
      AND ($1=$3 OR EXISTS (SELECT 1 FROM mad_seguridad_contabilidad s
        WHERE s.id_usuario=$1 AND s.documento_id=$2 AND s.id_invitado=$3)
        OR EXISTS (SELECT 1 FROM mad_usuario u WHERE u.id_usuario=$3 AND u.super='1'))`, [ctx.usuario, ctx.empresa, ctx.actor]);
    exigir(rows.length, 'No tienes acceso a esta empresa.', 403);
    return rows[0];
  }
  async function extensiones(db = pool) {
    const { rows } = await db.query("SELECT to_regclass('public.mve_gre_doc') IS NOT NULL AND to_regclass('public.mve_gre_envio') IS NOT NULL AS disponible");
    return rows[0].disponible;
  }
  async function listado(ctx, filtro) {
    await acceso(ctx);
    exigir(/^\d{4}-(0[1-9]|1[0-2])$/.test(filtro.periodo), 'Período inválido.');
    const dia = texto(filtro.dia || '*');
    exigir(dia === '*' || /^\d{1,2}$/.test(dia), 'Día inválido.');
    const fechaFiltro = dia === '*' ? null : fecha(`${filtro.periodo}-${dia.padStart(2, '0')}`, 'Día');
    const extended = await extensiones();
    const { rows } = await pool.query(`SELECT g.cod,g.serie,g.numero,g.periodo,
      concat_ws('-',g.cod,g.serie,g.numero) AS gre,
      g.fecha_emision::text,g.fecha_traslado::text,g.destinatario_ruc_dni,g.destinatario_razon_social,
      g.glosa,g.vfirmado,concat_ws('-',g.ref_cod,g.ref_serie,g.ref_numero) AS ref_venta,
      g.guia_motivo_id,
      CASE WHEN NULLIF(btrim(concat_ws('',g.ref_cod,g.ref_serie,g.ref_numero)),'') IS NOT NULL THEN 'VENTAS'
        ${extended ? "WHEN e.estado IS NOT NULL THEN CASE WHEN g.guia_motivo_id='02' THEN 'COMPRAS' ELSE 'COMERCIAL' END" : ''}
        ELSE 'OTRAS' END AS origen,
      ${extended ? 'e.estado' : 'NULL::text'} AS estado
      FROM mve_gre g ${extended ? `LEFT JOIN mve_gre_envio e ON
      (e.id_usuario,e.documento_id,e.periodo,e.cod,e.serie,e.numero)=(g.id_usuario,g.documento_id,g.periodo,g.cod,g.serie,g.numero)` : ''}
      WHERE g.id_usuario=$1 AND g.documento_id=$2 AND g.periodo=$3 AND g.cod='09'
      AND ($4::date IS NULL OR g.fecha_emision=$4::date)
      ORDER BY g.fecha_emision DESC,g.serie,g.numero DESC`, [ctx.usuario, ctx.empresa, filtro.periodo, fechaFiltro]);
    return rows;
  }
  async function detalle(ctx, key, db = pool, verificar = true) {
    validarClave(key);
    if (verificar) await acceso(ctx, db);
    const values = keyValues(ctx, key);
    const { rows } = await db.query(`SELECT g.*,g.fecha_emision::text,g.hora_emision::text,g.fecha_traslado::text,
      md5(row_to_json(g)::text) AS version,concat_ws('-',g.ref_cod,g.ref_serie,g.ref_numero) AS ref_venta
      FROM mve_gre g WHERE ${keyWhere}`, values);
    exigir(rows.length, 'Guía no encontrada.', 404);
    const guia = rows[0];
    guia.items = (await db.query(`SELECT * FROM mve_gredet WHERE ${keyWhere} ORDER BY item`, values)).rows;
    guia.documentos = [];
    guia.envio = null;
    if (await extensiones(db)) {
      guia.documentos = (await db.query(`SELECT *,fecha_emision::text FROM mve_gre_doc WHERE ${keyWhere} ORDER BY doc_item`, values)).rows;
      guia.envio = (await db.query(`SELECT estado,ticket,codigo_respuesta,mensaje_respuesta,enviado_en,respondido_en,
        xml_firmado IS NOT NULL AS tiene_xml FROM mve_gre_envio WHERE ${keyWhere}`, values)).rows[0] || null;
    }
    const vinculadaVenta = Boolean(texto(guia.ref_cod) || texto(guia.ref_serie) || texto(guia.ref_numero));
    guia.origen = vinculadaVenta ? 'VENTAS' : guia.envio ? (guia.guia_motivo_id === '02' ? 'COMPRAS' : 'COMERCIAL') : 'OTRAS';
    guia.estado = guia.envio?.estado || null;
    guia.editable = !vinculadaVenta && Boolean(guia.envio) && guia.estado === 'PENDIENTE' && !guia.vfirmado && !guia.envio?.ticket && !guia.envio?.tiene_xml;
    return guia;
  }
  async function catalogos(ctx) {
    await acceso(ctx);
    const unidades = (await pool.query('SELECT id_unidad AS codigo,nombre AS descripcion FROM mct_unidad ORDER BY nombre')).rows;
    const ubigeos = (await pool.query('SELECT id_catalogo AS codigo,nombre AS descripcion FROM mct_ubigeo ORDER BY nombre')).rows;
    const existe = (await pool.query("SELECT to_regclass('public.mve_gre_catalogo') IS NOT NULL AS disponible")).rows[0].disponible;
    const motivos = existe ? (await pool.query("SELECT codigo,descripcion FROM mve_gre_catalogo WHERE catalogo='20' AND activo ORDER BY codigo")).rows : [];
    const series = (await pool.query(`SELECT DISTINCT r_serie AS codigo FROM mad_seguridad_serie
      WHERE id_usuario=$1 AND documento_id=$2 AND id_invitado=$3 AND r_cod='09' ORDER BY r_serie`, [ctx.usuario,ctx.empresa,ctx.actor])).rows;
    const productoDocumento = await resolverDocumentoId(pool,ctx.usuario,ctx.empresa);
    const productos = (await pool.query(`SELECT id_producto,nombre,descripcion,cont_und FROM mst_producto
      WHERE id_usuario=$1 AND documento_id=$2 ORDER BY nombre`, [ctx.usuario,productoDocumento])).rows;
    const fecha = (await pool.query("SELECT (now() AT TIME ZONE 'America/Lima')::date::text AS fecha")).rows[0].fecha;
    const guiasDisponibles = await extensiones();
    return { unidades, ubigeos, motivos, series, productos, fecha, guias_disponibles: guiasDisponibles, compras_disponibles: guiasDisponibles,
      aviso: motivos.length ? null : 'Falta configurar el catálogo de motivos GRE en la base de datos.' };
  }
  async function compras(ctx, query) {
    await acceso(ctx);
    const filtro=filtroCompras(query);
    const values=[ctx.usuario,ctx.empresa,filtro.periodo,filtro.buscar,filtro.serie,filtro.numero,filtro.tipo];
    const extended = await extensiones();
    const filas=(await pool.query(`SELECT p.periodo AS sire_periodo,p.periodo_origen,p.periodo_declaracion,
      p.r_documento_id AS prov_doc,p.r_cod AS doc_cod,
      p.r_serie AS doc_serie,p.r_numero AS doc_numero,p.tipo_doc_proveedor AS prov_tipo_doc,p.proveedor AS prov_razon_social,
      p.fecha_emision::text,p.moneda,p.total,p.car_sunat,'SIRE' AS origen_dato,
      count(*) OVER()::integer AS total_coincidencias,
      ${extended ? `(SELECT string_agg(DISTINCT d.serie||'-'||d.numero, ', ') FROM mve_gre_doc d JOIN mve_gre_envio e
      USING(id_usuario,documento_id,periodo,cod,serie,numero) WHERE d.id_usuario=p.id_usuario AND d.documento_id=p.documento_id
      AND d.prov_doc=p.r_documento_id AND d.doc_cod=p.r_cod AND d.doc_serie=p.r_serie AND d.doc_numero=p.r_numero
      AND e.estado<>'ANULADA')` : 'NULL::text'} AS otras_guias
      FROM mco_sire_propuesta p WHERE p.id_usuario=$1 AND p.documento_id=$2 AND ${periodoCompraVisible}
      AND p.r_cod='01' AND p.estado_contador<>'EXCLUIDO'
      AND ${coincidenciaCompra}
      ORDER BY p.fecha_emision DESC,p.proveedor,p.r_serie,p.r_numero,p.periodo LIMIT 100`,values)).rows;
    const data=filas.map(({total_coincidencias,...doc})=>doc);
    if(String(query.incluir_resumen)!=='1') return data; // Compatibilidad con el primer panel.
    const resumen=(await pool.query(`SELECT
      count(*) FILTER(WHERE ${periodoCompraVisible})::integer AS comprobantes_cargados,
      count(*) FILTER(WHERE ${periodoCompraVisible} AND p.r_cod='01' AND p.estado_contador<>'EXCLUIDO')::integer AS facturas_disponibles,
      count(*) FILTER(WHERE ${periodoCompraVisible} AND p.r_cod='01' AND p.estado_contador='EXCLUIDO')::integer AS facturas_excluidas,
      COALESCE(array_agg(DISTINCT p.periodo_origen) FILTER(WHERE NOT COALESCE(${periodoCompraVisible},false)
        AND p.r_cod='01' AND p.estado_contador<>'EXCLUIDO' AND ${coincidenciaCompra}),ARRAY[]::varchar[]) AS periodos_con_coincidencias
      FROM mco_sire_propuesta p WHERE p.id_usuario=$1 AND p.documento_id=$2`,values)).rows[0];
    let pendientes=0;
    const propuestaDisponible=(await pool.query("SELECT to_regclass('public.mco_sire_propuesta_datos') IS NOT NULL AS disponible")).rows[0].disponible;
    if(propuestaDisponible) pendientes=Number((await pool.query(`SELECT count(*)::integer AS cantidad FROM mco_sire_propuesta_datos
      WHERE id_usuario=$1 AND documento_id=$2 AND ($3::text='*' OR periodo=$3::text)
      AND estado_normalizacion='PENDIENTE_CONCILIACION' AND cantidad_registros>0`,values.slice(0,3))).rows[0].cantidad);
    const total=Number(filas[0]?.total_coincidencias || data.length);
    const diagnostico=data.length ? 'ENCONTRADAS' : pendientes ? 'CONCILIACION_PENDIENTE'
      : resumen.periodos_con_coincidencias.length ? 'OTRO_PERIODO' : !Number(resumen.comprobantes_cargados) ? 'SIN_COMPRAS_CARGADAS'
      : !Number(resumen.facturas_disponibles) ? 'SIN_FACTURAS_DISPONIBLES' : 'SIN_COINCIDENCIAS';
    return {data,meta:{...resumen,periodo:filtro.periodo,tipo_busqueda:filtro.tipo,total,limite:100,truncado:total>100,
      cargas_pendientes_conciliacion:pendientes,diagnostico}};
  }
  async function snapshot(db, ctx, documentos, anteriores = []) {
    const result = [];
    for (const doc of documentos) {
      const previo = anteriores.find((d) => docIdentity(d) === docIdentity(doc));
      if (previo?.origen_dato === 'SIRE') { result.push({ ...previo, doc_item: doc.doc_item }); continue; }
      if (doc.origen_dato === 'SIRE') {
        exigir(/^\d{4}-(0[1-9]|1[0-2])$/.test(doc.sire_periodo), 'Selecciona la factura desde SIRE nuevamente.');
        if (doc.fuente_compra === 'CACHE_COMERCIAL' || doc.cache_id !== undefined) {
          exigir(/^[1-9]\d{0,18}$/.test(String(doc.cache_id)), 'Selecciona la factura desde la cache nuevamente.');
          const {rows} = await db.query(`SELECT p.documento_proveedor AS prov_doc,p.tipo_comprobante AS doc_cod,
            p.serie AS doc_serie,p.numero AS doc_numero,p.tipo_doc_proveedor AS prov_tipo_doc,
            p.proveedor AS prov_razon_social,p.fecha_emision::text,p.moneda,p.total,p.car_sunat
            FROM public.mve_gre_compra_cache p JOIN public.mve_gre_compra_carga h USING(id_carga)
            WHERE h.id_usuario=$1 AND h.documento_id=$2 AND h.periodo=$3 AND p.id_cache=$4::bigint
            AND h.activa AND h.estado='COMPLETA' AND p.tipo_comprobante='01'
            AND p.documento_proveedor=$5 AND p.serie=$6 AND p.numero=$7 FOR SHARE OF h,p`,
          [ctx.usuario,ctx.empresa,doc.sire_periodo,doc.cache_id,doc.prov_doc,doc.doc_serie,doc.doc_numero]);
          exigir(rows.length===1,'La cache de compras cambio. Busca y selecciona la factura nuevamente.',409);
          result.push({...rows[0],doc_item:doc.doc_item,origen_dato:'SIRE'});
          continue;
        }
        const { rows } = await db.query(`SELECT r_documento_id AS prov_doc,r_cod AS doc_cod,r_serie AS doc_serie,r_numero AS doc_numero,
          tipo_doc_proveedor AS prov_tipo_doc,proveedor AS prov_razon_social,fecha_emision::text,moneda,total,car_sunat
          FROM mco_sire_propuesta WHERE id_usuario=$1 AND documento_id=$2 AND periodo=$3 AND r_documento_id=$4
          AND r_cod='01' AND r_serie=$5 AND r_numero=$6 AND estado_contador<>'EXCLUIDO'`,
        [ctx.usuario,ctx.empresa,doc.sire_periodo,doc.prov_doc,doc.doc_serie,doc.doc_numero]);
        exigir(rows.length === 1, 'La factura seleccionada ya no está disponible en SIRE.');
        result.push({ ...rows[0], doc_item: doc.doc_item, origen_dato: 'SIRE' });
      } else {
        result.push({ ...doc, prov_tipo_doc: '6', prov_razon_social: campo(doc.prov_razon_social,300,'Proveedor'),
          fecha_emision: fecha(doc.fecha_emision,'Emisión de factura'), moneda: campo(doc.moneda,3,'Moneda').toUpperCase(),
          total: decimal(doc.total,2,'Total de factura',false).value, car_sunat: null, origen_dato:'MANUAL' });
        exigir(/^[A-Z]{3}$/.test(result[result.length-1].moneda), 'Moneda inválida.');
      }
    }
    return result;
  }
  async function insertar(db, table, data) {
    // Nombres proceden solo de objetos construidos en este servicio, nunca de req.body.
    const columns = Object.keys(data);
    try {
      await db.query(`INSERT INTO ${table} (${columns.join(',')}) VALUES (${columns.map((_,i)=>`$${i+1}`).join(',')})`, Object.values(data));
    } catch(err) {err.tablaGre=table;throw err;}
  }
  async function guardar(ctx, body, key = null) {
    const db = await pool.connect();
    let etapa='INICIO';
    try {
      await db.query('BEGIN');
      etapa='ACCESO_Y_ESQUEMA';
      await acceso(ctx, db);
      exigir(await extensiones(db), 'Falta aplicar el esquema GRE comercial.', 503);
      const reloj = (await db.query("SELECT (now() AT TIME ZONE 'America/Lima')::date::text AS fecha,(now() AT TIME ZONE 'America/Lima')::time::text AS hora,now()::text AS control")).rows[0];
      let anterior;
      if (key) {
        validarClave(key);
        await db.query(`SELECT numero FROM mve_gre WHERE ${keyWhere} FOR UPDATE`, keyValues(ctx,key));
        await db.query(`SELECT estado FROM mve_gre_envio WHERE ${keyWhere} FOR UPDATE`, keyValues(ctx,key));
        anterior = await detalle(ctx,key,db,false);
        exigir(anterior.editable, 'Solo se pueden editar guías comerciales adicionales pendientes sin envío.', 409);
        exigir(body.version === anterior.version, 'La guía cambió. Cierra y vuelve a abrirla antes de guardar.', 409);
      }
      etapa='VALIDACION';
      const form = validarFormulario(body, anterior?.fecha_emision || reloj.fecha);
      if (anterior) exigir(form.cabecera.serie === anterior.serie, 'La serie no puede modificarse.');
      etapa='CATALOGOS';
      const motivos = await db.query("SELECT 1 FROM mve_gre_catalogo WHERE catalogo='20' AND codigo=$1 AND activo", [form.cabecera.guia_motivo_id]);
      exigir(motivos.rows.length, 'Selecciona un motivo del catálogo.');
      for (const ubigeo of [form.cabecera.partida_ubigeo,form.cabecera.llegada_ubigeo]) {
        exigir((await db.query('SELECT 1 FROM mct_ubigeo WHERE id_catalogo=$1',[ubigeo])).rows.length,'Ubigeo no encontrado en el catálogo.');
      }
      for (const unidad of new Set(form.items.map((i)=>i.cont_und))) {
        exigir((await db.query('SELECT 1 FROM mct_unidad WHERE id_unidad=$1',[unidad])).rows.length,'Unidad no encontrada en el catálogo.');
      }
      const productos = [...new Set(form.items.map((i)=>i.id_producto).filter(Boolean))];
      if (productos.length) {
        const productoDocumento = await resolverDocumentoId(db,ctx.usuario,ctx.empresa);
        const encontrados = await db.query(`SELECT id_producto FROM mst_producto WHERE id_usuario=$1 AND documento_id=$2 AND id_producto=ANY($3::varchar[])`,[ctx.usuario,productoDocumento,productos]);
        exigir(encontrados.rows.length===productos.length,'Uno de los productos no pertenece al catálogo de esta empresa.');
      }
      etapa='SERIE';
      exigir((await db.query(`SELECT 1 FROM mad_seguridad_serie WHERE id_usuario=$1 AND documento_id=$2
        AND id_invitado=$3 AND r_cod='09' AND r_serie=$4`, [ctx.usuario,ctx.empresa,ctx.actor,form.cabecera.serie])).rows.length, 'No tienes asignada esta serie GRE.',403);
      etapa='FACTURAS_ORIGEN';
      const documentos = await snapshot(db,ctx,form.documentos,anterior?.documentos);
      let identidad;
      if (key) {
        etapa='ACTUALIZAR_CABECERA';
        identidad = {id_usuario:ctx.usuario,documento_id:ctx.empresa,...key};
        const update = {...form.cabecera,ctrl_mod_us:ctx.actor};
        const columns = Object.keys(update);
        await db.query(`UPDATE mve_gre SET ${columns.map((c,i)=>`${c}=$${i+7}`).join(',')},ctrl_mod=now() WHERE ${keyWhere}`, [...keyValues(ctx,key),...Object.values(update)]);
        await db.query(`DELETE FROM mve_gredet WHERE ${keyWhere}`,keyValues(ctx,key));
        await db.query(`DELETE FROM mve_gre_doc WHERE ${keyWhere}`,keyValues(ctx,key));
      } else {
        etapa='CORRELATIVO';
        const numero = (await db.query("SELECT fve_correl_siguiente($1,$2,'09',$3) AS numero",[ctx.usuario,ctx.empresa,form.cabecera.serie])).rows[0].numero;
        exigir(/^\d{7}$/.test(numero),'El correlativo GRE no tiene el formato esperado.',409);
        identidad = {id_usuario:ctx.usuario,documento_id:ctx.empresa,periodo:reloj.fecha.slice(0,7),cod:'09',serie:form.cabecera.serie,numero};
        etapa='INSERTAR_CABECERA';
        await insertar(db,'mve_gre',{...identidad,...form.cabecera,fecha_emision:reloj.fecha,hora_emision:reloj.hora,ctrl_crea:reloj.control,ctrl_crea_us:ctx.actor});
        etapa='INSERTAR_ESTADO';
        await insertar(db,'mve_gre_envio',{...identidad,estado:'PENDIENTE'});
      }
      etapa='INSERTAR_FACTURAS';
      for (const doc of documentos) {
        const {doc_item,doc_cod,doc_serie,doc_numero,prov_tipo_doc,prov_doc,prov_razon_social,fecha_emision,moneda,total,car_sunat,origen_dato} = doc;
        await insertar(db,'mve_gre_doc',{...identidad,doc_item,doc_cod,doc_serie,doc_numero,prov_tipo_doc,prov_doc,prov_razon_social,fecha_emision,moneda,total,car_sunat,origen_dato});
      }
      etapa='INSERTAR_PRODUCTOS';
      for (const item of form.items) await insertar(db,'mve_gredet',{...identidad,...item,ctrl_crea:reloj.control,ctrl_crea_us:ctx.actor});
      etapa='LEER_GUIA_GUARDADA';
      const result = await detalle(ctx,identidad,db,false);
      etapa='COMPROBAR_REFERENCIAS';
      result.advertencias = [];
      for (const doc of documentos) {
        const repetidas = await db.query(`SELECT DISTINCT d.serie,d.numero FROM mve_gre_doc d JOIN mve_gre_envio e
          USING(id_usuario,documento_id,periodo,cod,serie,numero) WHERE d.id_usuario=$1 AND d.documento_id=$2
          AND d.prov_doc=$3 AND d.doc_cod=$4 AND d.doc_serie=$5 AND d.doc_numero=$6 AND e.estado<>'ANULADA'
          AND (d.periodo,d.cod,d.serie,d.numero)<>($7,$8,$9,$10)`,
        [ctx.usuario,ctx.empresa,doc.prov_doc,doc.doc_cod,doc.doc_serie,doc.doc_numero,identidad.periodo,identidad.cod,identidad.serie,identidad.numero]);
        if (repetidas.rows.length) result.advertencias.push(`La factura ${doc.doc_serie}-${doc.doc_numero} del proveedor ${doc.prov_doc} también figura en ${repetidas.rows.map((r)=>`${r.serie}-${r.numero}`).join(', ')}.`);
      }
      etapa='CONFIRMAR';
      await db.query('COMMIT');
      return result;
    } catch (err) {
      await db.query('ROLLBACK').catch(()=>{});
      err.etapaGre=etapa;
      throw err;
    }
    finally { db.release(); }
  }
  async function anular(ctx,key,version) {
    validarClave(key);
    const db = await pool.connect();
    try {
      await db.query('BEGIN');
      await acceso(ctx,db);
      await db.query(`SELECT numero FROM mve_gre WHERE ${keyWhere} FOR UPDATE`,keyValues(ctx,key));
      await db.query(`SELECT estado FROM mve_gre_envio WHERE ${keyWhere} FOR UPDATE`,keyValues(ctx,key));
      const guia = await detalle(ctx,key,db,false);
      exigir(guia.editable,'Solo se pueden anular localmente guías comerciales adicionales pendientes sin envío.',409);
      exigir(version === guia.version,'La guía cambió. Vuelve a consultarla.',409);
      await db.query(`UPDATE mve_gre_envio SET estado='ANULADA' WHERE ${keyWhere}`,keyValues(ctx,key));
      await db.query(`UPDATE mve_gre SET ctrl_mod=now(),ctrl_mod_us=$7 WHERE ${keyWhere}`,[...keyValues(ctx,key),ctx.actor]);
      await db.query('COMMIT');
      return {estado:'ANULADA'};
    } catch(err) { await db.query('ROLLBACK'); throw err; }
    finally { db.release(); }
  }
  return {listado,detalle,catalogos,compras,comprasCache,sesionPortalCompras,xmlCompraCache,actualizarCompras,consultarCargaCompras,guardar,anular};
}
module.exports = {crearServicio,validarFormulario,filtroCompras,decimal,errorHttp};
