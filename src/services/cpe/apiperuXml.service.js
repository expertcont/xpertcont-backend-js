const fetch = require('node-fetch');
const { obtenerCredencialesSire } = require('../sire/sireSunatClient.service');
const fallo = (message, statusCode = 400) => Object.assign(new Error(message), { statusCode, mensajePublico: message });
const errores = {
  invalid_input: 'ApiPeru rechazó los datos del comprobante.',
  invalid_sol_credentials: 'ApiPeru no pudo autenticar las credenciales SOL configuradas para esta empresa.',
  upstream_unavailable: 'El servicio XML de ApiPeru no está disponible. Reintenta más tarde.',
};
function crearServicio({ solicitar = fetch, credenciales = obtenerCredencialesSire, token = () => process.env.APIPERU_TOKEN } = {}) {
  return async ({ idAnfitrion, documentoId, rucEmisor, tipo, serie, numero }) => {
    const numeroTexto = String(numero || '').trim();
    serie = String(serie || '').trim().toUpperCase();
    if (!idAnfitrion || !/^\d{11}$/.test(documentoId) || !/^\d{11}$/.test(rucEmisor) || rucEmisor === documentoId
      || !['01','03','07','08'].includes(tipo) || !/^[A-Z0-9]{4}$/.test(serie)
      || !/^\d+$/.test(numeroTexto) || !Number.isSafeInteger(Number(numeroTexto)) || Number(numeroTexto) < 1) {
      throw fallo('Revisa el RUC del proveedor, tipo, serie y número del comprobante de compra.');
    }
    const apiToken = token();
    if (!apiToken) throw fallo('El backend no tiene configurado APIPERU_TOKEN.', 503);
    const datos = await credenciales({ idAnfitrion, documentoId });
    const pareja = [[datos?.sire_sol, datos?.sire_solpwd], [datos?.sunat_sol, datos?.sunat_solpwd]]
      .map(par => par.map(v => String(v || '').trim())).find(par => par.every(Boolean));
    if (!pareja) throw fallo('La empresa no tiene credenciales SOL completas para consultar el XML.');
    let response, data;
    try {
      response = await solicitar('https://api.apiperu.dev/cpe/consulta-xml', {
        method:'POST', timeout:60000, size:3 * 1024 * 1024,
        headers:{ Accept:'application/json', 'Content-Type':'application/json', Authorization:`Bearer ${apiToken}` },
        body:JSON.stringify({ ruc:documentoId, usuario:pareja[0], clave:pareja[1], tipo_cpe:tipo,
          serie, numero:Number(numeroTexto), indicador:'2', ruc_emisor:rucEmisor }),
      });
      data = await response.json();
    } catch {
      // No reflejar cuerpos ni errores externos: pueden contener credenciales.
      throw fallo('No se pudo obtener una respuesta válida del servicio XML de ApiPeru.', 502);
    }
    if (!response.ok || data?.success !== true) {
      const mensaje = errores[data?.code] || (response.status === 401 || response.status === 403
        ? 'ApiPeru rechazó el acceso. Revisa el token y la disponibilidad del servicio en tu plan.'
        : response.status === 429 ? 'ApiPeru alcanzó su límite de consultas. Reintenta más tarde.'
          : 'ApiPeru no entregó el XML solicitado. Revisa el comprobante y el servicio contratado.');
      throw fallo(mensaje, response.status === 429 ? 429 : 502);
    }
    const base64 = data?.data?.base64;
    if (typeof base64 !== 'string' || !base64 || base64.length > 2800000 || !/^[A-Za-z0-9+/]*={0,2}$/.test(base64)) {
      throw fallo('ApiPeru devolvió un XML vacío o con formato inválido.', 502);
    }
    const archivo = Buffer.from(base64, 'base64');
    if (archivo.length > 2 * 1024 * 1024 || !archivo.toString('utf8').replace(/^\uFEFF/, '').trimStart().startsWith('<')) {
      throw fallo('ApiPeru no devolvió un archivo XML válido de hasta 2 MB.', 502);
    }
    return { nombre_archivo:`${rucEmisor}-${tipo}-${serie}-${Number(numeroTexto)}.xml`, archivo };
  };
}
module.exports = crearServicio();
module.exports.crearServicio = crearServicio;
