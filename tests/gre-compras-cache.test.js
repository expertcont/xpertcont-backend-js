const test = require('node:test');
const assert = require('node:assert/strict');
const {crearServicio} = require('../src/services/greComprasCache.service');
const {crearCliente} = require('../src/services/greComprasSunat.service');
const {crearRepositorio} = require('../src/repositories/greComprasCache.repository');
const ctx={usuario:'titular',actor:'invitado',empresa:'20614126435'};
const cabecera=require('../src/modules/sire/compras/tests/fixtures/cabecera-rce.json').slice(0,33).join('|');
function archivo(cambios={},duplicar=false) {
  const fila=Array(33).fill('');
  Object.assign(fila,{0:ctx.empresa,1:'EMPRESA',2:'202611',3:'CAR1',4:'15/11/2026',6:'01',7:'f001',9:'000123',
    11:'6',12:'20295458551',13:'PROVEEDOR SAC',14:'100.00',15:'18.00',24:'118.00',25:'PEN',26:'1'},cambios);
  return Buffer.from([cabecera,fila.join('|'),...(duplicar?[fila.join('|')]:[])].join('\n'));
}
const registro = cambios => ({numTicket:'TICKET1',perTributario:'202611',codProceso:'10',codLibro:'080000',
  codEstadoProceso:'06',archivoReporte:[{nomArchivoReporte:'compras.zip',codTipoAchivoReporte:'02'}],...cambios});
function entorno({registros=[registro()],buffer=archivo(),reutilizada=false,sinCarga=false,temporal=false,generaError=false,estado='CARGANDO'}={}) {
  let carga={id_carga:'1',periodo:'2026-11',estado,ticket:'TICKET1',activa:false};
  const llamadas={generar:[],completar:[],fallar:[],descargar:[]};
  const repo={
    crear:async()=>({...carga,reutilizada}),obtener:async(c,id)=>!sinCarga && c.empresa===ctx.empresa && id==='1'?{...carga}:undefined,
    ticket:async(c,id,r)=>(carga={...carga,...r}),
    fallar:async(c,id,mensaje)=>{llamadas.fallar.push(mensaje);return carga={...carga,estado:'ERROR',mensaje_error:mensaje};},
    completar:async(...args)=>{llamadas.completar.push(args);return carga={...carga,estado:'COMPLETA',activa:true,cantidad_registros:args[4].length};},
  };
  const sunat={
    generar:async p=>{llamadas.generar.push(p);if(generaError)throw Error('secreto interno');return {ticket:'TICKET1'};},
    consultar:async()=>{if(temporal)throw Error('timeout');return {registros};},
    descargar:async p=>{llamadas.descargar.push(p);return {buffer};},
  };
  return {service:crearServicio({repo,sunat}),llamadas};
}
test('actualizar crea un ticket RCE independiente para la empresa y periodo',async()=>{
  const e=entorno(),r=await e.service.iniciar(ctx,{periodo:'2026-11'});
  assert.equal(r.listo,false);assert.equal(r.reintentar_en_segundos,5);
  assert.deepEqual(e.llamadas.generar,[{idAnfitrion:ctx.usuario,documentoId:ctx.empresa,periodo:'2026-11',idLibro:'080000'}]);
  assert.equal(e.llamadas.completar.length,0);
  await assert.rejects(e.service.iniciar(ctx,{periodo:'*'}),{status:400});
});
test('doble clic recupera la carga sin pedir otro ticket',async()=>{
  const e=entorno({reutilizada:true});await e.service.iniciar(ctx,{periodo:'2026-11'});
  assert.equal(e.llamadas.generar.length,0);
});
test('fallo al generar guarda ERROR y no expone el error interno',async()=>{
  const e=entorno({generaError:true});
  await assert.rejects(e.service.iniciar(ctx,{periodo:'2026-11'}),err=>err.status===502 && err.carga_id==='1' && !err.message.includes('secreto'));
  assert.equal(e.llamadas.fallar.length,1);assert.equal(e.llamadas.completar.length,0);
});
test('valida y normaliza el archivo completo antes de activar la cache',async()=>{
  const e=entorno(),r=await e.service.consultar(ctx,'1');
  assert.equal(r.listo,true);assert.equal(r.carga.cantidad_registros,1);
  const filas=e.llamadas.completar[0][4];
  assert.equal(filas[0].serie,'F001');assert.equal(filas[0].total,'118.00');
  assert.equal(filas[0].datos_originales.serie,'f001');
  assert.equal(filas[0].documento_proveedor,'20295458551');
  assert.equal(e.llamadas.descargar[0].codTipoArchivoReporte,'02');
});
for(const [nombre,cambios] of [['otro RUC',{0:'20999999999'}],['otro periodo',{2:'202610'}],['importe invalido',{24:'abc'}]]) {
  test(`rechaza ${nombre} y conserva la cache previa`,async()=>{
    const e=entorno({buffer:archivo(cambios)});
    await assert.rejects(e.service.consultar(ctx,'1'));
    assert.equal(e.llamadas.fallar.length,1);assert.equal(e.llamadas.completar.length,0);
  });
}
test('rechaza documentos duplicados, incluso antes de insertar',async()=>{
  const e=entorno({buffer:archivo({},true)});
  await assert.rejects(e.service.consultar(ctx,'1'),/repetidos/);
  assert.equal(e.llamadas.completar.length,0);
});
test('propuesta vacia con cabecera valida termina con cero registros',async()=>{
  const e=entorno({buffer:Buffer.from(cabecera+'\n')});
  const r=await e.service.consultar(ctx,'1');assert.equal(r.carga.cantidad_registros,0);
});
for(const cambios of [{numTicket:'OTRO'},{perTributario:'202610'},{codLibro:'140000'},{codProceso:'61'},{codEstadoProceso:'01'}]) {
  test(`no descarga un ticket ajeno o aun pendiente: ${JSON.stringify(cambios)}`,async()=>{
    const e=entorno({registros:[registro(cambios)]}),r=await e.service.consultar(ctx,'1');
    assert.equal(r.listo,false);assert.equal(e.llamadas.descargar.length,0);assert.equal(e.llamadas.fallar.length,0);
  });
}
test('ticket rechazado registra ERROR sin activar otra propuesta',async()=>{
  const e=entorno({registros:[registro({codEstadoProceso:'03'})]}),r=await e.service.consultar(ctx,'1');
  assert.equal(r.carga.estado,'ERROR');assert.equal(e.llamadas.completar.length,0);
});
test('fallo temporal conserva la carga consultable para reintentar',async()=>{
  const e=entorno({temporal:true});await assert.rejects(e.service.consultar(ctx,'1'),{status:502});
  assert.equal(e.llamadas.fallar.length,0);
});
test('consulta no revela cargas de otra empresa ni descarga cargas completas otra vez',async()=>{
  const e=entorno();await assert.rejects(e.service.consultar({...ctx,empresa:'20999999999'},'1'),{status:404});
  await assert.rejects(e.service.consultar(ctx,'1 OR true'),{status:400});
  const completa=entorno({estado:'COMPLETA'});await completa.service.consultar(ctx,'1');assert.equal(completa.llamadas.descargar.length,0);
});
test('adaptador genera ticket por HTTP con timeout sin registrar un ticket contable',async()=>{
  const llamadas=[];
  const cliente=crearCliente({token:async()=> 'TOKEN_SIMULADO',http:async(url,options)=>{
    llamadas.push({url,options});return {ok:true,json:async()=>({numTicket:'GRE123'})};
  },cliente:{generarTicketPropuestaSire(){throw Error('No usar generacion contable');}}});
  const r=await cliente.generar({periodo:'2026-11'});
  assert.equal(r.ticket,'GRE123');assert.ok(llamadas[0].url.includes('/rce/'));
  assert.equal(llamadas[0].options.timeout,30000);
});
test('adaptador rechaza respuestas no JSON o sin ticket',async()=>{
  for(const response of [{ok:false,json:async()=>{throw Error('HTML');}},{ok:true,json:async()=>({})}]) {
    const c=crearCliente({token:async()=> 'test',http:async()=>response});
    await assert.rejects(c.generar({periodo:'2026-11'}),{status:502});
  }
});

// Comprueba el comportamiento transaccional del repositorio ante fallos y
// terminacion fuera de orden. Las restricciones/locks reales requieren PostgreSQL.
function entornoRepositorio({nueva=false,fallar=false}={}) {
  const consultas=[];let activa='ANTERIOR',respaldo;
  const db={release(){},async query(sql,values=[]) {
    consultas.push({sql,values});
    if(sql==='BEGIN') respaldo=activa;
    if(sql==='ROLLBACK') activa=respaldo;
    if(sql.includes('FROM public.mve_gre_compra_carga WHERE')) return {rows:[{id_carga:'1',periodo:'2026-11',estado:'CARGANDO'}]};
    if(sql.startsWith('SELECT 1'))return {rows:nueva?[{ok:1}]:[]};
    if(sql.startsWith('INSERT INTO')) {if(fallar)throw Error('error de almacenamiento');}
    if(sql.includes('count(*)')) return {rows:[{cantidad:1}]};
    if(sql.includes('SET activa=false')) activa=null;
    if(sql.includes("SET estado='COMPLETA'")) {if(values[3])activa='1';return {rows:[{estado:'COMPLETA',activa:values[3]}]};}
    return {rows:[]};
  }};
  return {repo:crearRepositorio({connect:async()=>db}),consultas,activa:()=>activa};
}
test('importacion fallida revierte la transaccion y conserva la carga anterior',async()=>{
  const e=entornoRepositorio({fallar:true});
  await assert.rejects(e.repo.completar(ctx,{id_carga:'1',periodo:'2026-11'},'p.txt',archivo(),[{}]));
  assert.equal(e.activa(),'ANTERIOR');assert.ok(e.consultas.some(q=>q.sql==='ROLLBACK'));
  assert.ok(!e.consultas.some(q=>q.sql==='COMMIT'));
});
test('una descarga anterior que termina tarde no reemplaza la carga mas reciente',async()=>{
  const e=entornoRepositorio({nueva:true});
  const r=await e.repo.completar(ctx,{id_carga:'1',periodo:'2026-11'},'p.txt',archivo(),[{}]);
  assert.equal(r.activa,false);assert.equal(e.activa(),'ANTERIOR');
  assert.ok(e.consultas.some(q=>q.sql.includes('pg_advisory_xact_lock')));
});
test('activacion completa se hace en la misma transaccion y calcula hash del archivo',async()=>{
  const e=entornoRepositorio();
  await e.repo.completar(ctx,{id_carga:'1',periodo:'2026-11'},'p.txt',archivo(),[{}]);
  assert.equal(e.activa(),'1');assert.equal(e.consultas.at(-1).sql,'COMMIT');
  const update=e.consultas.find(q=>q.sql.includes("SET estado='COMPLETA'"));
  assert.match(update.values[7],/^[0-9a-f]{64}$/);
  assert.ok(!e.consultas.some(q=>/mco_sire|mct_contabilidadticket/.test(q.sql)));
});
