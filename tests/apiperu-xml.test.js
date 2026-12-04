const test = require('node:test');
const assert = require('node:assert/strict');
const { crearServicio } = require('../src/services/cpe/apiperuXml.service');
const entrada = {idAnfitrion:'titular',documentoId:'20614126435',rucEmisor:'20295458551',tipo:'01',serie:'F001',numero:'000123'};
const credenciales = async () => ({sire_sol:'SOL_PRUEBA',sire_solpwd:'CLAVE_PRUEBA'});
test('descarga compra con indicador 2, token compartido y XML base64', async () => {
  const xml = '<?xml version="1.0"?><Invoice/>';
  const servicio = crearServicio({token:()=> 'TOKEN_PRUEBA',credenciales,solicitar:async (url,opciones)=>{
    assert.equal(url,'https://api.apiperu.dev/cpe/consulta-xml');
    assert.equal(opciones.headers.Authorization,'Bearer TOKEN_PRUEBA');
    assert.deepEqual(JSON.parse(opciones.body),{ruc:entrada.documentoId,usuario:'SOL_PRUEBA',clave:'CLAVE_PRUEBA',tipo_cpe:'01',serie:'F001',numero:123,indicador:'2',ruc_emisor:entrada.rucEmisor});
    return {ok:true,json:async()=>({success:true,data:{base64:Buffer.from(xml).toString('base64')}})};
  }});
  const resultado = await servicio(entrada);
  assert.equal(resultado.archivo.toString(),xml);
  assert.equal(resultado.nombre_archivo,'20295458551-01-F001-123.xml');
});
test('un error del tercero no refleja token ni credenciales', async () => {
  const servicio = crearServicio({token:()=> 'TOKEN_PRUEBA',credenciales,solicitar:async()=>({ok:false,status:503,
    json:async()=>({success:false,code:'upstream_unavailable',message:'CLAVE_PRUEBA TOKEN_PRUEBA'})})});
  await assert.rejects(servicio(entrada),e=>e.statusCode===502 && /no está disponible/.test(e.mensajePublico)
    && !/CLAVE_PRUEBA|TOKEN_PRUEBA/.test(e.message));
});
test('sin token configurado no consume consultas al tercero', async () => {
  const servicio = crearServicio({token:()=>'',solicitar:()=>assert.fail('No debe consultar ApiPeru')});
  await assert.rejects(servicio(entrada),/APIPERU_TOKEN/);
});
