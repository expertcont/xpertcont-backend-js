const test=require('node:test');
const assert=require('node:assert/strict');
const crearServicio=require('../src/modules/sire/compras/application/sireCompras.service');
const contexto={id_anfitrion:'titular',documento_id:'20614126435',periodo:'2026-11'};
test('SIRE recupera solo metadatos del token portal sin generar ni exponer JWT',async()=>{
  const token=`e30.${Buffer.from(JSON.stringify({exp:Math.floor(Date.now()/1000)+3600})).toString('base64url')}.prueba`;
  const servicio=crearServicio({tokenPortal:async p=>{assert.equal(p.soloCache,true);assert.equal(p.documentoId,contexto.documento_id);return token;}});
  const r=await servicio.consultarSesionPortal(contexto);
  assert.equal(r.estado,'VIGENTE');assert.equal(r.disponible,true);assert.ok(r.segundos_restantes>3500);
  assert.ok(r.expira_en);assert.ok(!JSON.stringify(r).includes(token));
});
test('SIRE informa ausencia de sesión sin intentar generar una nueva',async()=>{
  const servicio=crearServicio({tokenPortal:async()=>{throw Object.assign(Error('No hay cache'),{statusCode:409});}});
  const r=await servicio.consultarSesionPortal(contexto);
  assert.equal(r.estado,'SIN_TOKEN');assert.equal(r.disponible,false);
});
test('SIRE muestra el vencimiento persistido sin generar una nueva sesión',async()=>{
  const expira='2026-12-01T10:00:00.000Z';
  const servicio=crearServicio({tokenPortal:async()=>{throw Object.assign(Error('Vencida'),{statusCode:409,estadoPortal:'VENCIDO',expiraEn:expira});}});
  const r=await servicio.consultarSesionPortal(contexto);
  assert.equal(r.estado,'VENCIDO');assert.equal(r.expira_en,expira);assert.equal(r.disponible,false);
});
