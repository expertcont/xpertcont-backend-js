const test = require('node:test');
const assert = require('node:assert/strict');
const {crearServicio,validarFormulario,decimal} = require('../src/services/greComercial.service');

const ctx = {usuario:'titular',actor:'invitado',empresa:'20123456789'};
const key = {periodo:'2026-11',cod:'09',serie:'T001',numero:'0000001'};
const factura = {doc_item:1,doc_cod:'01',doc_serie:'F001',doc_numero:'7',prov_doc:'20987654321',
  prov_razon_social:'Proveedor',prov_tipo_doc:'6',fecha_emision:'2026-10-30',moneda:'PEN',total:'10.00',origen_dato:'MANUAL'};
const formulario = () => ({serie:'T001',fecha_traslado:'2026-11-05',guia_motivo_id:'02',
  partida_ubigeo:'150101',partida_direccion:'Almacén origen',llegada_ubigeo:'040101',llegada_direccion:'Almacén destino',
  transp_ruc:'20123456789',transp_razon_social:'Transportista',destinatario_tipo:'6',destinatario_ruc_dni:'20123456789',
  destinatario_razon_social:'Comprador',documentos:[{...factura}],items:[{doc_item:1,descripcion:'Producto',cantidad:'2.50',peso:'0.100',cont_und:'NIU'}]});

function entorno({estado='PENDIENTE',ticket=null,firmado=null,xml=false,ventas=false,disponible=true,denegar=false,fallarItem=false,sire=false,snapshotSire=false,version='version1'}={}) {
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
      fecha_emision:'2026-11-04',version,ref_cod:ventas ? '01' : null,vfirmado:firmado}]};
    if(sql.startsWith('SELECT * FROM mve_gredet')) return {rows:formulario().items};
    if(sql.startsWith('SELECT *,fecha_emision::text FROM mve_gre_doc')) return {rows:ventas ? [] : [{...factura,...(snapshotSire ? {origen_dato:'SIRE'} : {})}]};
    if(sql.includes('xml_firmado IS NOT NULL')) return {rows:[{estado,ticket,tiene_xml:xml}]};
    if(sql.includes('FROM mco_sire_propuesta WHERE')) return {rows:sire ? [{...factura,prov_razon_social:'Nombre real del SIRE',total:'99.50'}] : []};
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
  await assert.rejects(env.service.guardar(ctx,formulario()),/Falla simulada/);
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
