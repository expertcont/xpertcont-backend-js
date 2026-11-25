const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
function cargar(file,mocks){const module={exports:{}};vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../src',file),'utf8'),{module,exports:module.exports,require:n=>{if(n in mocks)return mocks[n];throw Error('Dependencia inesperada '+n);},console});return module.exports;}
function preparar(response,ventaExtra={}){
 const actualizaciones=[];const payloads=[];const urls=[];
 const normalizar=cargar('utils/sunat.js',{});
 const venta={tipo_operacion:'E',r_cod:'01',r_serie:'F021',r_numero:'0000100',fecha_emision_cpe:'2026-11-21',r_monto_total:100,r_exonerado:100,...ventaExtra};
 const repository={obtenerDatosContabilidad:async()=>({documento_id:'20539579356',modo:'1'}),obtenerEncomiendaParaCpe:async()=>venta,
 actualizarFirmaSunat:async d=>actualizaciones.push(d),actualizarCdrDescripcionSunat:async d=>actualizaciones.push(d)};
 const service=cargar('services/transporte/cpe.service.js',{'node-fetch':async(url,req)=>{urls.push(url);payloads.push(JSON.parse(req.body));return {ok:response.status<400,status:response.status,text:async()=>JSON.stringify(response.body)};},
 '../../utils/formato':{toIsoTime:()=> '12:00:00',toNumber:(n,d=0)=>Number(n)||d},'../../utils/sunat':normalizar,
 '../../utils/texto':{normalizarTexto:n=>String(n||'').trim()},'../../repositories/transporte/cpe.repository':repository});
 return {service,payloads,actualizaciones,urls};
}
const entrada={periodo:'2026',idUsuario:'1',documentoId:'20539579356',rCod:'01',rSerie:'F021',rNumero:'0000100',elemento:1};
test('pendiente permite consultar pese a firma antigua y no guarda hash como aceptacion',async()=>{
 const {service,payloads,actualizaciones}=preparar({status:200,body:{estado:true,nivel:'PENDIENTE',codigo:'0133',cdr_pendiente:'1',codigo_hash:'firma-no-confirmada'}},{r_vfirmado:'firma-antigua',cdr_pendiente:'1'});
 const result=await service.generarCPEexpertcontTransporte({...entrada,accionCdr:'CONSULTAR'});
 assert.equal('accion_cdr' in payloads[0].venta,false);assert.equal(payloads[0].empresa.rubro,'TRANSPORTE');assert.equal(actualizaciones[0].codigoHash,null);assert.equal(result.body.codigo_hash,null);
});
test('0127 atraviesa administrativo sin perder permiso de reenvio',async()=>{
 const {service,actualizaciones}=preparar({status:400,body:{estado:false,nivel:'PENDIENTE',codigo:'0127',cdr_pendiente:'1',puede_reenviar:true,pendiente_detectado:true}});
 const result=await service.generarCPEexpertcontTransporte(entrada);assert.equal(result.body.codigo,'0127');assert.equal(result.body.puede_reenviar,true);assert.equal(actualizaciones[0].cdrCodigo,'0127');
});
test('aceptacion recuperada guarda hash y nivel definitivo',async()=>{
 const {service,actualizaciones}=preparar({status:200,body:{estado:true,nivel:'ACEPTADO',codigo:'0',cdr_pendiente:'0',codigo_hash:'hash-confirmado'}});
 const result=await service.generarCPEexpertcontTransporte({...entrada,accionCdr:'CONSULTAR'});assert.equal(actualizaciones[0].codigoHash,'hash-confirmado');assert.equal(result.body.nivel,'ACEPTADO');
});
test('comprobante con rechazo definitivo no vuelve a enviarse',async()=>{
 const {service,payloads}=preparar({status:200,body:{}},{cdr_nivel:'RECHAZADO',cdr_pendiente:'0'});const result=await service.generarCPEexpertcontTransporte(entrada);assert.equal(result.status,409);assert.equal(payloads.length,0);
});

test('error API con HTTP 200 conserva detalle y no modifica la encomienda',async()=>{
 const {service,actualizaciones}=preparar({status:200,body:{message:'column estado does not exist'}});
 const result=await service.generarCPEexpertcontTransporte(entrada);
 assert.equal(result.status,502);assert.match(result.body.detalle_tecnico,/column estado/);assert.equal(actualizaciones.length,0);
});
test('respuesta vacia de API no se presenta como resultado SUNAT',async()=>{
 const {service,actualizaciones}=preparar({status:200,body:{}});
 const result=await service.generarCPEexpertcontTransporte(entrada);
 assert.equal(result.status,502);assert.match(result.body.detalle_tecnico,/sin resultado SUNAT/);assert.equal(actualizaciones.length,0);
});
test('error SOAP conserva codigo completo en pantalla y codigo numerico en varchar heredado',async()=>{
 const {service,actualizaciones}=preparar({status:400,body:{estado:false,nivel:'PENDIENTE',codigo:'soap-env:Client.0133',cdr_pendiente:'1',respuesta_sunat_descripcion:'Temporal'}});
 const result=await service.generarCPEexpertcontTransporte(entrada);
 assert.equal(actualizaciones[0].cdrCodigo,'0133');assert.equal(result.body.codigo,'soap-env:Client.0133');
});

test('factura de encomienda usa /cpesunat original con payload de transporte',async()=>{
 const {service,urls,payloads}=preparar({status:200,body:{estado:true,nivel:'ACEPTADO',codigo:'0',cdr_pendiente:'0',codigo_hash:'hash'}});
 const result=await service.generarCPEexpertcontTransporte(entrada);
 assert.equal(result.status,200);assert.equal(urls[0],'https://expertcont-api-sunat.up.railway.app/cpesunat');
 assert.equal(payloads[0].empresa.rubro,'TRANSPORTE');assert.equal(payloads[0].venta.codigo,'01');
 assert.equal(payloads[0].venta.serie,'F021');assert.equal(payloads[0].venta.numero,'0000100');
 assert.equal(payloads[0].items.length,1);assert.equal(payloads[0].items[0].cantidad,1);
 assert.equal(payloads[0].items[0].precio_neto,100);assert.equal('accion_cdr' in payloads[0].venta,false);
});
test('CDR recuperado con contrato original sin nivel no genera 502 ni borra firma',async()=>{
 const {service,actualizaciones}=preparar({status:200,body:{estado:true,cdr_pendiente:'0',status_code:'0',respuesta_sunat_descripcion:'Aceptado',mensaje:'CDR Recuperado de Produccion'}});
 const result=await service.generarCPEexpertcontTransporte({...entrada,accionCdr:'CONSULTAR'});
 assert.equal(result.status,200);assert.equal(result.body.nivel,'ACEPTADO');assert.equal(result.body.success,true);
 assert.equal(actualizaciones[0].codigoHash,null);assert.equal(actualizaciones[0].cdrPendiente,'0');
});
test('consulta original sin CDR mantiene pendiente sin registrar firma',async()=>{
 const {service,actualizaciones}=preparar({status:200,body:{estado:true,cdr_pendiente:'1',status_code:'0',respuesta_sunat_descripcion:'Sin CDR disponible'}});
 const result=await service.generarCPEexpertcontTransporte({...entrada,accionCdr:'CONSULTAR'});
 assert.equal(result.status,200);assert.equal(result.body.nivel,'PENDIENTE');assert.equal(result.body.puede_reenviar,false);
 assert.equal(actualizaciones[0].codigoHash,null);assert.equal(actualizaciones[0].cdrPendiente,'1');
});
test('error de consulta original conserva detalle y pendiente',async()=>{
 const {service,actualizaciones}=preparar({status:400,body:{estado:false,cdr_pendiente:'1',respuesta_sunat_descripcion:'Error SUNAT: El ticket no existe'}});
 const result=await service.generarCPEexpertcontTransporte({...entrada,accionCdr:'CONSULTAR'});
 assert.equal(result.status,400);assert.equal(result.body.nivel,'PENDIENTE');assert.match(result.body.detalle_tecnico,/ticket no existe/);
 assert.equal(result.body.puede_reenviar,false);assert.equal(actualizaciones[0].cdrPendiente,'1');
});
test('no simula reenvio forzado que la API original no soporta',async()=>{
 const {service,urls}=preparar({status:200,body:{}});
 const result=await service.generarCPEexpertcontTransporte({...entrada,accionCdr:'REENVIAR'});
 assert.equal(result.status,409);assert.equal(urls.length,0);
});
