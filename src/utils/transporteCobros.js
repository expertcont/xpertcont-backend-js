const MEDIOS_PAGO = Object.freeze(['EFECTIVO', 'YAPE', 'PLIN', 'SIP', 'TARJETA', 'TRANSFERENCIA']);
const camposCobro = ['r_monto_adelanto', 'medio_pago_origen', 'medio_pago_destino'];
const porCobrar = (value) => String(value || '').toUpperCase().replace(/[^A-Z]/g, '') === 'PORCOBRAR';
const centimos = (value) => {
  const numero = Number(value);
  if (!Number.isFinite(numero) || numero < 0 || Math.abs(numero * 100 - Math.round(numero * 100)) > 0.000001) {
    throw Object.assign(new Error('El importe debe ser positivo o cero y tener como maximo dos decimales.'), { status: 400 });
  }
  return Math.round(numero * 100);
};
const normalizarMedio = (value = 'EFECTIVO') => {
  const medio = String(value || 'EFECTIVO').trim().toUpperCase();
  if (!MEDIOS_PAGO.includes(medio)) throw Object.assign(new Error('Medio de pago no valido.'), { status: 400 });
  return medio;
};

// Habilitacion gradual por empresa/agencia; no depende del origen HTTP del cliente.
function cobrosHabilitados(data, environment = process.env) {
  // Una lista explicita tiene prioridad incluso si queda un indicador global antiguo.
  if (!String(environment.TRANSPORTE_COBROS_V2_AGENCIAS || '').trim()) return environment.TRANSPORTE_COBROS_V2 === 'true';
  let scopes;
  try { scopes = JSON.parse(environment.TRANSPORTE_COBROS_V2_AGENCIAS || '[]'); }
  catch { return false; }
  if (!Array.isArray(scopes)) return false;
  const texto = (value) => String(value ?? '').trim();
  const owner = texto(data.id_usuario || data.id_anfitrion || data.idUsuario);
  const documento = texto(data.documento_id || data.documentoId);
  const punto = texto(data.id_punto_venta).toUpperCase();
  return scopes.some((scope) => scope && texto(scope.documento_id) && texto(scope.id_punto_venta)
    && documento === texto(scope.documento_id) && punto === texto(scope.id_punto_venta).toUpperCase()
    && (!scope.id_usuario || owner === texto(scope.id_usuario)));
}

// Ausencia de campos nuevos: contrato anterior, sin escrituras adicionales.
function validarCobros(data, actual = null, habilitado = cobrosHabilitados(actual ? { ...data, id_punto_venta: actual.id_punto_venta } : data)) {
  if (!camposCobro.some((campo) => Object.prototype.hasOwnProperty.call(data, campo))) return null;
  const total = centimos(data.r_monto_total ?? data.precio_neto ?? actual?.r_monto_total ?? 0);
  const adelanto = centimos(data.r_monto_adelanto ?? actual?.r_monto_adelanto ?? 0);
  const condicion = data.condicion_pago ?? actual?.condicion_pago;
  const origenSolicitado = normalizarMedio(data.medio_pago_origen ?? actual?.medio_pago_origen);
  const origen = porCobrar(condicion) && adelanto === 0 ? 'EFECTIVO' : origenSolicitado;
  const destino = normalizarMedio(data.medio_pago_destino ?? actual?.medio_pago_destino);
  if (adelanto > total) throw Object.assign(new Error('El adelanto no puede superar el total.'), { status: 400 });
  if (!porCobrar(condicion) && adelanto !== 0) throw Object.assign(new Error('PAGADO no admite adelanto.'), { status: 400 });
  if (actual && (adelanto !== centimos(actual.r_monto_adelanto ?? 0) || origen !== normalizarMedio(actual.medio_pago_origen) || destino !== normalizarMedio(actual.medio_pago_destino))) {
    throw Object.assign(new Error('El cobro registrado no se modifica desde la edicion de encomienda.'), { status: 409 });
  }
  if (!actual && destino !== 'EFECTIVO') throw Object.assign(new Error('El medio de destino se confirma al entregar.'), { status: 400 });
  if (!habilitado && (adelanto > 0 || origen !== 'EFECTIVO' || destino !== 'EFECTIVO')) {
    throw Object.assign(new Error('Esta agencia no esta habilitada para adelantos y pagos electronicos.'), { status: 409 });
  }
  return { r_monto_adelanto: adelanto / 100, medio_pago_origen: origen, medio_pago_destino: destino };
}

function clasificarIngreso(row) {
  const esDestino = String(row.tipo_ingreso || '').startsWith('DESTINO_');
  const pendiente = row.tipo_ingreso === 'DESTINO_POR_COBRAR_PENDIENTE';
  const referencia = row.tipo_ingreso === 'ORIGEN_POR_COBRAR_REFERENCIA';
  const total = centimos(row.r_monto_total ?? 0);
  const adelanto = centimos(row.r_monto_adelanto ?? 0);
  if (adelanto > total) throw new Error('Adelanto supera el total en el reporte de caja.');
  const vigente = Number(row.registrado ?? 1) === 1;
  const importe = pendiente ? 0 : referencia ? adelanto : esDestino ? total - adelanto : total;
  const medio = normalizarMedio(esDestino ? row.medio_pago_destino : row.medio_pago_origen);
  const contabiliza = vigente && !pendiente && (!referencia || adelanto > 0);
  return {
    ...row, contabiliza, importe_ingreso_caja: contabiliza ? importe / 100 : 0,
    medio_pago_caja: medio, ingreso_efectivo: contabiliza && medio === 'EFECTIVO' ? importe / 100 : 0,
    ingreso_electronico: contabiliza && medio !== 'EFECTIVO' ? importe / 100 : 0,
    saldo_pendiente: porCobrar(row.condicion_pago) ? (total - adelanto) / 100 : 0,
    // El adelanto no origina un pago al chofer en origen para POR_COBRAR.
    importe_chofer_caja: contabiliza && !referencia ? Number(row.precio_chofer || 0) : 0,
    observacion_caja: referencia && contabiliza ? 'Pago a cuenta' : row.observacion_caja,
  };
}
module.exports = { MEDIOS_PAGO, centimos, porCobrar, normalizarMedio, cobrosHabilitados, validarCobros, clasificarIngreso };
