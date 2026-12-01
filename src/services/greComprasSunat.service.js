// Adaptador GRE Comercial: nunca registra tickets en Contabilidad.
const fetch = require('node-fetch');
const sire = require('./sire/sireSunatClient.service');
const fallo = (message, status = 502) => Object.assign(new Error(message), {status});
function crearCliente({http = fetch, token = sire.obtenerTokenSire, cliente = sire} = {}) {
  return {
    async generar(p) {
      const acceso = await token(p);
      const periodo = p.periodo.replace('-', '');
      const response = await http(`https://api-sire.sunat.gob.pe/v1/contribuyente/migeigv/libros/rce/propuesta/web/propuesta/${periodo}/exportacioncomprobantepropuesta?codTipoArchivo=0&codOrigenEnvio=2`, {
        method:'GET', headers:{Authorization:`Bearer ${acceso}`, Accept:'application/json'}, timeout:30000,
      });
      const data = await response.json().catch(() => null);
      if (!response.ok || !/^[A-Za-z0-9]{1,100}$/.test(String(data?.numTicket || ''))) {
        throw fallo('SUNAT no pudo generar el ticket de compras. Revisa las credenciales SIRE y la disponibilidad del servicio.');
      }
      return {ticket:String(data.numTicket), fecha_generacion:new Date().toISOString()};
    },
    consultar:p => cliente.consultarEstadoTicketSire({...p, idLibro:'080000'}),
    descargar:p => cliente.descargarPropuestaSire({...p, idLibro:'080000'}),
  };
}
module.exports = {crearCliente};
