const test = require('node:test');
const assert = require('node:assert/strict');
const {crearServicio,validarFormulario,filtroCompras,decimal} = require('../src/services/greComercial.service');

const ctx = {usuario:'titular',actor:'invitado',empresa:'20123456789'};
const key = {periodo:'2026-11',cod:'09',serie:'T001',numero:'0000001'};
const factura = {doc_item:1,doc_cod:'01',doc_serie:'F001',doc_numero:'7',prov_doc:'20987654321',
  prov_razon_social:'Proveedor',prov_tipo_doc:'6',fecha_emision:'2026-10-30',moneda:'PEN',total:'10.00',origen_dato:'MANUAL'};
const formulario = () => ({serie:'T001',fecha_traslado:'2026-11-05',guia_motivo_id:'02',
  partida_ubigeo:'150101',partida_direccion:'Almacén origen',llegada_ubigeo:'040101',llegada_direccion:'Almacén destino',
  transp_ruc:'20123456789',transp_razon_social:'Transportista',destinatario_tipo:'6',destinatario_ruc_dni:'20123456789',
  destinatario_razon_social:'Comprador',documentos:[{...factura}],items:[{doc_item:1,descripcion:'Producto',cantidad:'2.50',peso:'0.100',cont_und:'NIU'}]});

function entorno({estado='PENDIENTE',ticket=null,firmado=null,xml=false,ventas=false,disponible=true,denegar=false,fallarItem=false,sire=false,cache=false,snapshotSire=false,version='version1',motivo='02',conDocumentos=true,conEnvio=true}={}) {
  const consultas=[];
  let contador=0, previo=0, inserts=0;
  const db = {release(){ consultas.push({sql:'RELEASE'}); },async query(sql,values=[]) {
    consultas.push({sql,values});
    if(sql==='BEGIN') {previo=contador;return {rows:[]};}
    if(sql==='ROLLBACK') {contador=previo;return {rows:[]};}
    if(sql==='COMMIT') return {rows:[]};
    if(sql.includes('FROM mad_usuariocontabilidad c')) return {rows:denegar ? [] : [{razon_social:'Empresa'}]};
    if(sql.includes('to_regclass')) return {rows:[{disponible}]};
    if(sql.includes('AS fecha') && sql.includes('America/Lima')) return {rows:[{fecha:'2026-11-04',hora:'20:15:00',control:'2026-11-05T01:15:00Z'}]};
    if(sql.includes('fve_correl_siguiente')) {contador++;return {rows:[{numero:String(contador).padStart(7,'0')}]};}
    if(sql.startsWith('INSERT INTO')) {
      if(sql.startsWith('INSERT INTO mve_gredet') && fallarItem) throw new Error('Falla simulada de detalle');
      inserts++;return {rows:[]};
    }
    if(sql.includes('md5(row_to_json')) return {rows:[{...key,id_usuario:ctx.usuario,documento_id:ctx.empresa,
      fecha_emision:'2026-11-04',version,ref_cod:ventas ? '01' : null,guia_motivo_id:motivo,vfirmado:firmado}]};
    if(sql.startsWith('SELECT * FROM mve_gredet')) return {rows:formulario().items};
    if(sql.startsWith('SELECT *,fecha_emision::text FROM mve_gre_doc')) return {rows:conDocumentos ? [{...factura,...(snapshotSire ? {origen_dato:'SIRE'} : {})}] : []};
    if(sql.includes('xml_firmado IS NOT NULL')) return {rows:conEnvio ? [{estado,ticket,tiene_xml:xml}] : []};
    if(sql.includes('FROM mco_sire_propuesta WHERE')) return {rows:sire ? [{...factura,prov_razon_social:'Nombre real del SIRE',total:'99.50'}] : []};
    if(sql.includes('FROM public.mve_gre_compra_cache')) return {rows:cache ? [{...factura,prov_razon_social:'Nombre real de cache',total:'123.45'}] : []};
    if(sql.includes('SELECT DISTINCT d.serie')) return {rows:[]};
    if(sql.includes('SELECT g.cod,g.serie')) return {rows:[]};
    return {rows:[{ok:1}]};
  }};
  return {service:crearServicio({...db,connect:async()=>db}),consultas,contador:()=>contador,inserts:()=>inserts};
}

test('suma pesos con precisión decimal y conserva cantidades de dos decimales',()=>{
  const body=formulario();body.items.push({...body.items[0],peso:'0.200'});
  const result=validarFormulario(body,'2026-11-04');
  assert.equal(result.cabecera.peso_total,'0.300');
  assert.equal(result.items[0].cantidad,'2.50');
  assert.equal(decimal('0.001',3,'Peso').scaled,1n);
});

test('la factura de cache se copia desde el servidor y conserva independencia del SIRE contable',async()=>{
  const e=entorno({cache:true}),body=formulario();
  Object.assign(body.documentos[0],{origen_dato:'SIRE',fuente_compra:'CACHE_COMERCIAL',cache_id:'1',sire_periodo:'2026-11',total:'0.01'});
  await e.service.guardar(ctx,body);
  const insert=e.consultas.find(q=>q.sql.startsWith('INSERT INTO mve_gre_doc'));
  assert.ok(insert.values.includes('123.45'));assert.ok(insert.values.includes('Nombre real de cache'));
  assert.ok(!e.consultas.some(q=>q.sql.includes('FROM mco_sire_propuesta WHERE')));
  const lectura=e.consultas.find(q=>q.sql.includes('FROM public.mve_gre_compra_cache'));
  assert.deepEqual(lectura.values,[ctx.usuario,ctx.empresa,'2026-11','1',factura.prov_doc,factura.doc_serie,factura.doc_numero]);
  assert.ok(lectura.sql.includes('FOR SHARE OF h,p'));
});

test('una factura retirada de la cache requiere seleccion nueva y no consume correlativo',async()=>{
  const e=entorno(),body=formulario();
  Object.assign(body.documentos[0],{origen_dato:'SIRE',cache_id:'1',sire_periodo:'2026-11'});
  await assert.rejects(e.service.guardar(ctx,body),{status:409});assert.equal(e.contador(),0);
});

test('los endpoints de cache verifican acceso antes de consultar tablas o llamar SUNAT',async()=>{
  for(const metodo of ['actualizarCompras','consultarCargaCompras','comprasCache','xmlCompraCache']) {
    const e=entorno({denegar:true});
    await assert.rejects(e.service[metodo](ctx,{periodo:'2026-11'}),{status:403});
    assert.equal(e.consultas.length,1);
  }
});

test('XML comercial solo descarga una factura de la cache activa autorizada',async()=>{
  const llamadas=[];
  const pool={query:async(sql,values)=>{
    llamadas.push({sql,values});
    if(sql.includes('FROM mad_usuariocontabilidad c'))return {rows:[{razon_social:'Empresa'}]};
    return {rows:[factura]};
  }};
  let parametros;
  const tokenPrueba=`e30.${Buffer.from(JSON.stringify({exp:Math.floor(Date.now()/1000)+3600})).toString('base64url')}.prueba`;
  const service=crearServicio(pool,{tokenPortal:async p=>{
    assert.deepEqual(p,{idAnfitrion:ctx.usuario,documentoId:ctx.empresa,soloCache:true});return tokenPrueba;
  },descargarXml:async p=>{parametros=p;return {contenido:Buffer.from('<Invoice/>'),nombre_archivo:'factura.xml'};}});
  const result=await service.xmlCompraCache(ctx,'91');
  assert.equal(result.xml,'<Invoice/>');assert.equal(parametros.ruc,factura.prov_doc);assert.equal(parametros.documentoId,ctx.empresa);
  assert.equal(parametros.tokenAutorizacion,tokenPrueba);assert.equal(parametros.origenToken,'portal_cache');
  assert.ok(!JSON.stringify(result).includes(tokenPrueba));
  assert.deepEqual(llamadas[1].values,[ctx.usuario,ctx.empresa,'91']);
  assert.ok(llamadas[1].sql.includes("h.activa AND h.estado='COMPLETA'"));
});

test('XML comercial por terceros usa la factura autorizada sin requerir sesión portal',async()=>{
  const pool={query:async(sql,values)=>{
    if(sql.includes('FROM mad_usuariocontabilidad c'))return {rows:[{razon_social:'Empresa'}]};
    assert.deepEqual(values,[ctx.usuario,ctx.empresa,'91']);
    return {rows:[factura]};
  }};
  const service=crearServicio(pool,{tokenPortal:()=>assert.fail('No debe consultar el portal'),descargarXmlTercero:async p=>{
    assert.deepEqual(p,{idAnfitrion:ctx.usuario,documentoId:ctx.empresa,rucEmisor:factura.prov_doc,tipo:factura.doc_cod,serie:factura.doc_serie,numero:factura.doc_numero});
    return {archivo:Buffer.from('<Invoice/>'),nombre_archivo:'tercero.xml'};
  }});
  const resultado=await service.xmlCompraCache(ctx,'91',true);
  assert.equal(resultado.xml,'<Invoice/>');assert.equal(resultado.nombre_archivo,'tercero.xml');
});

test('consulta de sesion informa vigencia sin exponer JWT ni generar login',async()=>{
  const token=`e30.${Buffer.from(JSON.stringify({exp:Math.floor(Date.now()/1000)+3600})).toString('base64url')}.prueba`;
  const service=crearServicio({query:async()=>({rows:[{}]})},{tokenPortal:async args=>{
    assert.equal(args.soloCache,true);args.diagnostico.tokenCache=true;return token;
  }});
  const estado=await service.sesionPortalCompras(ctx);
  assert.equal(estado.disponible,true);assert.equal(estado.estado,'VIGENTE');assert.equal(estado.reutilizado,true);
  assert.ok(estado.segundos_restantes>3500);assert.ok(estado.expira_en);assert.ok(!JSON.stringify(estado).includes(token));
});

test('sesion ausente o vencida se diferencia de la descarga XML',async()=>{
  const pool={query:async()=>({rows:[{}]})};
  const ausente=crearServicio(pool,{tokenPortal:async()=>{throw Object.assign(Error('No disponible'),{statusCode:409});}});
  assert.equal((await ausente.sesionPortalCompras(ctx)).estado,'SIN_TOKEN');
  const vencido=`e30.${Buffer.from(JSON.stringify({exp:1})).toString('base64url')}.prueba`;
  const expirada=crearServicio(pool,{tokenPortal:async()=>vencido});
  assert.equal((await expirada.sesionPortalCompras(ctx)).estado,'VENCIDO');
});

test('renovaciones concurrentes comparten un solo intento portal',async()=>{
  let llamadas=0,liberar;
  const pendiente=new Promise(resolve=>{liberar=resolve;});
  const token=`e30.${Buffer.from(JSON.stringify({exp:Math.floor(Date.now()/1000)+3600})).toString('base64url')}.prueba`;
  const service=crearServicio({query:async()=>({rows:[{}]})},{tokenPortal:async args=>{
    assert.equal(args.soloCache,false);llamadas++;await pendiente;return token;
  }});
  const a=service.sesionPortalCompras(ctx,true),b=service.sesionPortalCompras(ctx,true);
  liberar();await Promise.all([a,b]);assert.equal(llamadas,1);
});

test('una factura XML ajena o retirada no genera llamadas CPE',async()=>{
  let descargadas=0;
  const service=crearServicio({query:async sql=>({rows:sql.includes('FROM mad_usuariocontabilidad c')?[{}]:[]})},
    {descargarXml:async()=>{descargadas++;}});
  await assert.rejects(service.xmlCompraCache(ctx,'91'),{status:409});
  await assert.rejects(service.xmlCompraCache(ctx,'1 OR true'),{status:400});
  assert.equal(descargadas,0);
});
test('rechaza fechas inválidas, anteriores a emisión y fechas asignadas por el cliente',()=>{
  for(const change of [{fecha_traslado:'2026-02-30'},{fecha_traslado:'2026-11-03'},{fecha_emision:'2026-11-04'},{periodo:'2026-10'}]) {
    assert.throws(()=>validarFormulario({...formulario(),...change},'2026-11-04'));
  }
  assert.doesNotThrow(()=>validarFormulario({...formulario(),fecha_traslado:'2030-01-01'},'2026-11-04'));
});
test('valida pertenencia de ítem a factura, repetidos y precisión sin truncar',()=>{
  const body=formulario();body.items[0].doc_item=2;
  assert.throws(()=>validarFormulario(body,'2026-11-04'),/selecciona su factura/);
  body.items[0].doc_item=1;body.documentos.push({...factura});
  assert.throws(()=>validarFormulario(body,'2026-11-04'),/repetida/);
  for(const change of [{cantidad:'0'},{peso:'0'},{cantidad:'1.001'},{peso:'0.0001'}]) {
    const invalid=formulario();Object.assign(invalid.items[0],change);
    assert.throws(()=>validarFormulario(invalid,'2026-11-04'));
  }
});
test('guarda tres proveedores distintos con período y fecha del servidor Lima',async()=>{
  const env=entorno(),body=formulario();
  body.documentos=[factura,{...factura,prov_doc:'20111111111'},{...factura,prov_doc:'20222222222'}];
  body.items=body.documentos.map((_,i)=>({...body.items[0],doc_item:i+1}));
  await env.service.guardar(ctx,body);
  const insert=env.consultas.find((q)=>q.sql.startsWith('INSERT INTO mve_gre ('));
  assert.ok(insert.values.includes('2026-11-04'));
  assert.ok(insert.values.includes('2026-11'));
  assert.ok(insert.values.includes('20:15:00'));
  assert.equal(env.contador(),1);
  assert.equal(env.consultas.filter((q)=>q.sql.startsWith('INSERT INTO mve_gre_doc')).length,3);
  assert.ok(env.consultas.some((q)=>q.sql==='COMMIT'));
});
test('una falla después de asignar el correlativo revierte toda la transacción',async()=>{
  const env=entorno({fallarItem:true});
  await assert.rejects(env.service.guardar(ctx,formulario()),err=>{
    assert.match(err.message,/Falla simulada/);
    assert.equal(err.etapaGre,'INSERTAR_PRODUCTOS');
    assert.equal(err.tablaGre,'mve_gredet');
    return true;
  });
  assert.equal(env.contador(),0);
  assert.ok(env.consultas.some((q)=>q.sql==='ROLLBACK'));
  assert.ok(!env.consultas.some((q)=>q.sql==='COMMIT'));
  assert.equal(env.consultas.at(-1).sql,'RELEASE');
});
test('rechaza acceso ajeno antes de consultar o modificar guías',async()=>{
  const env=entorno({denegar:true});
  await assert.rejects(env.service.listado(ctx,{periodo:'2026-11'}),{status:403});
  assert.equal(env.consultas.length,1);
});
test('listado parametriza empresa, titular, período y día; admite lectura sin extensiones',async()=>{
  const env=entorno({disponible:false});
  await env.service.listado(ctx,{periodo:'2026-11',dia:'4'});
  const query=env.consultas.find((q)=>q.sql.includes('SELECT g.cod,g.serie'));
  assert.deepEqual(query.values,['titular','20123456789','2026-11','2026-11-04']);
  assert.ok(!query.sql.includes('JOIN mve_gre_envio'));
  assert.ok(query.sql.includes("g.cod='09'"));
});
test('el detalle de venta devuelve ítems y nunca queda editable',async()=>{
  const env=entorno({ventas:true});const guia=await env.service.detalle(ctx,key);
  assert.equal(guia.origen,'VENTAS');assert.equal(guia.editable,false);assert.equal(guia.items.length,1);
  for(const query of env.consultas.filter((q)=>q.sql.includes('FROM mve_gredet') || q.sql.includes('FROM mve_gre_doc'))) {
    assert.deepEqual(query.values,['titular','20123456789','2026-11','09','T001','0000001']);
  }
});
for(const scenario of [{ventas:true},{estado:'ENVIADA'},{estado:'ACEPTADA'},{estado:'ANULADA'},{ticket:'ticket1'},{xml:true},{firmado:'hash'}]) {
  test(`impide edición y anulación: ${JSON.stringify(scenario)}`,async()=>{
    const env=entorno(scenario);
    await assert.rejects(env.service.guardar(ctx,{...formulario(),version:'version1'},key),{status:409});
    await assert.rejects(env.service.anular(ctx,key,'version1'),{status:409});
    assert.equal(env.inserts(),0);
    assert.ok(!env.consultas.some((q)=>/^(UPDATE|DELETE)/.test(q.sql)));
  });
}
test('control de versión evita sobrescribir cambios de otra sesión',async()=>{
  const env=entorno();
  await assert.rejects(env.service.guardar(ctx,{...formulario(),version:'anterior'},key),{status:409});
  assert.ok(!env.consultas.some((q)=>/^(UPDATE|DELETE)/.test(q.sql)));
});
test('la copia SIRE se obtiene en servidor y no confía en importes del cliente',async()=>{
  const env=entorno({sire:true}),body=formulario();
  Object.assign(body.documentos[0],{origen_dato:'SIRE',sire_periodo:'2026-10',total:'0.01',prov_razon_social:'Alterado'});
  await env.service.guardar(ctx,body);
  const insert=env.consultas.find((q)=>q.sql.startsWith('INSERT INTO mve_gre_doc'));
  assert.ok(insert.values.includes('99.50'));assert.ok(insert.values.includes('Nombre real del SIRE'));
  assert.ok(!insert.values.includes('Alterado'));
});
test('editar una guía conserva el snapshot aunque SIRE ya no tenga la factura',async()=>{
  const env=entorno({snapshotSire:true});
  await env.service.guardar(ctx,{...formulario(),version:'version1'},key);
  assert.ok(!env.consultas.some((q)=>q.sql.includes('FROM mco_sire_propuesta')));
  assert.equal(env.contador(),0);
});
test('permite corregir los datos de una factura manual mientras la compra está pendiente',async()=>{
  const env=entorno(),body={...formulario(),version:'version1'};
  body.documentos[0].prov_razon_social='Proveedor corregido';
  await env.service.guardar(ctx,body,key);
  assert.ok(env.consultas.find((q)=>q.sql.startsWith('INSERT INTO mve_gre_doc')).values.includes('Proveedor corregido'));
});
test('anular pendiente conserva el número y nunca borra la guía',async()=>{
  const env=entorno();await env.service.anular(ctx,key,'version1');
  assert.ok(env.consultas.some((q)=>q.sql.includes("SET estado='ANULADA'")));
  assert.ok(!env.consultas.some((q)=>q.sql.startsWith('DELETE')));
  assert.equal(env.contador(),0);
});

const formularioAdicional = (motivo='04') => {
  const body=formulario();
  return {...body,guia_motivo_id:motivo,documentos:[],items:[{...body.items[0],doc_item:null}]};
};
test('otros motivos comerciales admiten ítems sin factura de proveedor',()=>{
  for (const motivo of ['01','04']) {
    const result=validarFormulario(formularioAdicional(motivo),'2026-11-04');
    assert.equal(result.cabecera.guia_motivo_id,motivo);
    assert.deepEqual(result.documentos,[]);
    assert.equal(result.items[0].doc_item,null);
  }
});
test('Compra conserva la exigencia de facturas y de la asociación de cada ítem',()=>{
  assert.throws(()=>validarFormulario(formularioAdicional('02'),'2026-11-04'),/motivo Compra/);
  const body=formulario();body.items[0].doc_item=null;
  assert.throws(()=>validarFormulario(body,'2026-11-04'),/selecciona su factura/);
});
test('una factura es opcional en otros motivos pero cualquier referencia informada debe existir',()=>{
  const body=formularioAdicional();
  body.items[0].doc_item=1;
  assert.throws(()=>validarFormulario(body,'2026-11-04'),/selecciona su factura/);
  body.documentos=[factura];
  assert.equal(validarFormulario(body,'2026-11-04').documentos.length,1);
  body.items[0].doc_item=null;
  assert.equal(validarFormulario(body,'2026-11-04').items[0].doc_item,null);
});
test('crea una guía comercial con motivo Venta sin enlazar ni modificar ventas',async()=>{
  const env=entorno({motivo:'01',conDocumentos:false});
  const result=await env.service.guardar(ctx,formularioAdicional('01'));
  assert.equal(result.origen,'COMERCIAL');
  assert.equal(result.editable,true);
  assert.ok(env.consultas.some((q)=>q.sql.startsWith('INSERT INTO mve_gre_envio')));
  assert.ok(!env.consultas.some((q)=>q.sql.startsWith('INSERT INTO mve_gre_doc')));
  assert.ok(!env.consultas.some((q)=>/\bmve_venta\b/.test(q.sql)));
  assert.equal(env.contador(),1);
});
test('edita y anula una guía adicional pendiente sin documentos de compra',async()=>{
  const env=entorno({motivo:'04',conDocumentos:false});
  const result=await env.service.guardar(ctx,{...formularioAdicional(),version:'version1'},key);
  assert.equal(result.origen,'COMERCIAL');
  assert.equal(result.editable,true);
  await env.service.anular(ctx,key,'version1');
  assert.ok(env.consultas.some((q)=>q.sql.includes("SET estado='ANULADA'")));
  assert.equal(env.contador(),0);
});
test('una guía antigua sin estado del control comercial permanece de consulta',async()=>{
  const env=entorno({motivo:'04',conDocumentos:false,conEnvio:false});
  assert.equal((await env.service.detalle(ctx,key)).editable,false);
  await assert.rejects(env.service.guardar(ctx,{...formularioAdicional(),version:'version1'},key),{status:409});
  await assert.rejects(env.service.anular(ctx,key,'version1'),{status:409});
  assert.ok(!env.consultas.some((q)=>/^(UPDATE|DELETE)/.test(q.sql)));
});
test('una guía vinculada a venta sigue protegida aunque tenga facturas y estado pendiente',async()=>{
  const env=entorno({ventas:true,motivo:'01',conDocumentos:true});
  const result=await env.service.detalle(ctx,key);
  assert.equal(result.origen,'VENTAS');
  assert.equal(result.editable,false);
  await assert.rejects(env.service.guardar(ctx,{...formularioAdicional('01'),version:'version1'},key),{status:409});
  assert.ok(!env.consultas.some((q)=>/^(UPDATE|DELETE)/.test(q.sql)));
});

function entornoBusqueda({filas=[],resumen={},pendientes=0}={}) {
  const consultas=[];
  const pool={async query(sql,values=[]){
    consultas.push({sql,values});
    if(sql.includes('FROM mad_usuariocontabilidad c'))return {rows:[{razon_social:'Empresa'}]};
    if(sql.includes('to_regclass'))return {rows:[{disponible:sql.includes('mco_sire_propuesta_datos')}]};
    if(sql.includes('AS total_coincidencias'))return {rows:filas};
    if(sql.includes('AS comprobantes_cargados'))return {rows:[{comprobantes_cargados:0,facturas_disponibles:0,facturas_excluidas:0,periodos_con_coincidencias:[],...resumen}]};
    if(sql.includes('AS cantidad FROM mco_sire_propuesta_datos'))return {rows:[{cantidad:pendientes}]};
    throw new Error('Consulta no prevista en la prueba');
  }};
  return {service:crearServicio(pool),consultas};
}
const contextoBusqueda={...ctx,empresa:'20614126435'};
const consultaRuc={periodo:'2026-11',tipo_busqueda:'ruc',buscar:'20295458551',incluir_resumen:'1'};
test('búsqueda por RUC conserva el ámbito empresa/período y usa la visibilidad actual de SIRE Compras',async()=>{
  const facturaEncontrada={...factura,prov_doc:'20295458551',sire_periodo:'2026-10',periodo_origen:'2026-10',periodo_declaracion:'2026-11',total_coincidencias:1};
  const env=entornoBusqueda({filas:[facturaEncontrada],resumen:{comprobantes_cargados:1,facturas_disponibles:1}});
  const result=await env.service.compras(contextoBusqueda,consultaRuc);
  assert.equal(result.data[0].sire_periodo,'2026-10'); // Clave física para copiar luego, no el período visible.
  assert.equal(result.meta.diagnostico,'ENCONTRADAS');
  const q=env.consultas.find((c)=>c.sql.includes('AS total_coincidencias'));
  assert.deepEqual(q.values,['titular','20614126435','2026-11','20295458551','','','ruc']);
  assert.ok(q.sql.includes('p.periodo_origen=$3::text'));
  assert.ok(q.sql.includes('p.periodo_declaracion=$3::text'));
  assert.ok(q.sql.includes("p.estado_contador<>'EXCLUIDO'"));
  assert.ok(!q.sql.includes('20295458551'));
  assert.ok(!env.consultas.some((c)=>/^(INSERT|UPDATE|DELETE)/.test(c.sql)));
});
test('acepta RUC tradicional y serie-número sin formato ambiguo',()=>{
  assert.equal(filtroCompras({periodo:'2026-11',buscar:'20295458551'}).tipo,'ruc');
  const filtro=filtroCompras({periodo:'2026-11',buscar:'f001-00000123'});
  assert.equal(filtro.tipo,'comprobante');assert.equal(filtro.serie,'F001');assert.equal(filtro.numero,'00000123');
  assert.throws(()=>filtroCompras({...consultaRuc,buscar:'2029-5458551'}),{status:400});
  assert.throws(()=>filtroCompras({...consultaRuc,tipo_busqueda:'comprobante',serie:'F001',numero:''}),{status:400});
});
test('todos los períodos cargados sigue aislado por empresa y compara el número sin ceros iniciales',async()=>{
  const env=entornoBusqueda();
  await env.service.compras(contextoBusqueda,{periodo:'*',tipo_busqueda:'comprobante',serie:'f001',numero:'123'});
  const q=env.consultas.find((c)=>c.sql.includes('AS total_coincidencias'));
  assert.deepEqual(q.values,['titular','20614126435','*','','F001','123','comprobante']);
  assert.ok(q.sql.includes("ltrim(btrim(p.r_numero),'0')=ltrim($6::text,'0')"));
  assert.ok(q.sql.includes('p.id_usuario=$1 AND p.documento_id=$2'));
});
for(const [diagnostico,config] of [
  ['SIN_COMPRAS_CARGADAS',{}],
  ['CONCILIACION_PENDIENTE',{pendientes:1}],
  ['OTRO_PERIODO',{resumen:{periodos_con_coincidencias:['2026-10']}}],
  ['SIN_FACTURAS_DISPONIBLES',{resumen:{comprobantes_cargados:2,facturas_excluidas:2}}],
  ['SIN_COINCIDENCIAS',{resumen:{comprobantes_cargados:5,facturas_disponibles:5}}],
]){
  test(`búsqueda vacía explica su causa: ${diagnostico}`,async()=>{
    const result=await entornoBusqueda(config).service.compras(contextoBusqueda,consultaRuc);
    assert.equal(result.meta.diagnostico,diagnostico);assert.deepEqual(result.data,[]);
  });
}
test('mantiene el formato de lista para clientes anteriores y avisa si hay más de 100 coincidencias',async()=>{
  const env=entornoBusqueda({filas:[{...factura,total_coincidencias:150}]});
  const legacy=await env.service.compras(contextoBusqueda,{periodo:'2026-11',buscar:'20295458551'});
  assert.ok(Array.isArray(legacy));assert.equal(legacy[0].total_coincidencias,undefined);
  const result=await env.service.compras(contextoBusqueda,consultaRuc);
  assert.equal(result.meta.truncado,true);assert.equal(result.meta.total,150);
});
