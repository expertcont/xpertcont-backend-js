const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const pagos = require('../src/utils/transporteCobros');

test('clientes antiguos no requieren los campos nuevos', () => {
  assert.equal(pagos.validarCobros({ r_monto_total: 100, condicion_pago: 'PAGADO' }), null);
});
test('habilitacion por RUC y agencia no permite otras empresas ni agencias', () => {
  const environment = { TRANSPORTE_COBROS_V2: 'false', TRANSPORTE_COBROS_V2_AGENCIAS: JSON.stringify([{ documento_id: '20539579356', id_punto_venta: '1007' }]) };
  const scope = { documento_id: '20539579356', id_punto_venta: '1007' };
  assert.equal(pagos.cobrosHabilitados(scope, environment), true);
  assert.equal(pagos.cobrosHabilitados({ ...scope, id_punto_venta: '1001' }, environment), false);
  assert.equal(pagos.cobrosHabilitados({ ...scope, id_punto_venta: '1001' }, { ...environment, TRANSPORTE_COBROS_V2: 'true' }), false);
  assert.equal(pagos.cobrosHabilitados({ ...scope, documento_id: 'OTRO' }, environment), false);
  assert.equal(pagos.cobrosHabilitados(scope, { TRANSPORTE_COBROS_V2_AGENCIAS: 'JSON invalido' }), false);
  assert.equal(pagos.cobrosHabilitados(scope, { TRANSPORTE_COBROS_V2_AGENCIAS: '[{}]' }), false);
  assert.equal(pagos.cobrosHabilitados(scope, {}), false);
});
test('validacion y bloqueo de activacion para proteger produccion', () => {
  const base = { r_monto_total: 100, r_monto_adelanto: 30, condicion_pago: 'POR_COBRAR', medio_pago_origen: 'YAPE' };
  assert.throws(() => pagos.validarCobros(base, null, false), { status: 409 });
  assert.equal(pagos.validarCobros(base, null, true).r_monto_adelanto, 30);
  for (const r_monto_adelanto of [-1, 101, 'abc', 0.001]) assert.throws(() => pagos.validarCobros({ ...base, r_monto_adelanto }, null, true), { status: 400 });
  assert.throws(() => pagos.validarCobros({ ...base, condicion_pago: 'PAGADO' }, null, true), { status: 400 });
  assert.throws(() => pagos.validarCobros({ ...base, medio_pago_origen: 'OTRO' }, null, true), { status: 400 });
});
test('30 en origen Yape, 70 en destino efectivo, chofer solo en destino', () => {
  const base = { r_monto_total: '100.00', r_monto_adelanto: '30.00', medio_pago_origen: 'YAPE', medio_pago_destino: 'EFECTIVO', condicion_pago: 'POR_COBRAR', precio_chofer: 3 };
  const origen = pagos.clasificarIngreso({ ...base, tipo_ingreso: 'ORIGEN_POR_COBRAR_REFERENCIA', contabiliza: false });
  const destino = pagos.clasificarIngreso({ ...base, tipo_ingreso: 'DESTINO_POR_COBRAR' });
  assert.equal(origen.ingreso_electronico, 30);
  assert.equal(origen.importe_chofer_caja, 0);
  assert.equal(destino.ingreso_efectivo, 70);
  assert.equal(destino.importe_chofer_caja, 3);
  assert.equal(origen.importe_ingreso_caja + destino.importe_ingreso_caja, 100);
  assert.equal(origen.r_monto_total, '100.00');
  for (const row of [{ ...base, registrado: 0, tipo_ingreso: 'DESTINO_POR_COBRAR' }, { ...base, tipo_ingreso: 'DESTINO_POR_COBRAR_PENDIENTE' }]) {
    assert.equal(pagos.clasificarIngreso(row).importe_ingreso_caja, 0);
    assert.equal(pagos.clasificarIngreso(row).importe_chofer_caja, 0);
  }
});
test('PAGADO solo suma total en origen; historicos sin campos conservan efectivo', () => {
  const row = pagos.clasificarIngreso({ r_monto_total: 100, tipo_ingreso: 'ORIGEN', condicion_pago: 'PAGADO' });
  assert.equal(row.ingreso_efectivo, 100);
  assert.equal(row.ingreso_electronico, 0);
  assert.equal(row.saldo_pendiente, 0);
  assert.equal(pagos.clasificarIngreso({ r_monto_total: 100, tipo_ingreso: 'ORIGEN_POR_COBRAR_REFERENCIA', condicion_pago: 'POR_COBRAR' }).contabiliza, false);
});

function loadController(pool) {
  const module = { exports: {} };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../src/controllers/transcaja.controllers.js'), 'utf8'), {
    module, console, require: (name) => name === '../db' ? pool : name === '../utils/transporteCobros' ? pagos : (() => { throw new Error(name); })(),
  });
  return module.exports;
}
function response() { return { status(code) { this.code = code; return this; }, json(body) { this.body = body; return this; } }; }
test('consolidado legacy conserva contrato y v2 usa saldo, electronicos y filtros originales', async () => {
  for (const v2 of [false, true]) {
    let sql, params;
    const controller = loadController({ query: async (q, p) => { sql = q; params = p; return { rows: [{ total_ingresos: 100, total_salidas: 3, total_ingresos_electronicos: v2 ? 30 : 0, neto: v2 ? 67 : 97 }] }; } });
    const res = response();
    await controller.obtenerConsolidadoCaja({ params: { periodo: '2026-12', id_anfitrion: 'U', documento_id: 'D' }, query: { id_punto_venta: '1001', fecha_desde: '2026-12-15', fecha_hasta: '2026-12-15', ...(v2 ? { version_cobros: '2' } : {}) } }, res);
    assert.equal(res.code, 200);
    assert.match(sql, /tv\.entrega_fecha IS NOT NULL/);
    assert.match(sql, /tv\.id_punto_venta_dest = \$4/);
    assert.equal(params[3], '1001');
    if (v2) {
      assert.equal(res.body.data.total_ingresos_electronicos, 30);
      assert.equal(res.body.data.total_ingresos_efectivo, 70);
      assert.match(sql, /r_monto_total,0\) - COALESCE\(tv\.r_monto_adelanto,0\)/);
      assert.match(sql, /medio_pago_origen/);
      assert.match(sql, /medio_pago_destino/);
    } else {
      assert.deepEqual(Object.keys(res.body.data).sort(), ['neto', 'total_ingresos', 'total_salidas', 'total_salidas_bancarias']);
      assert.doesNotMatch(sql, /r_monto_adelanto|medio_pago_origen|medio_pago_destino/);
    }
  }
});

test('detalle legacy conserva contabiliza y v2 convierte referencia en adelanto sin tocar total', async () => {
  const row = { tipo_ingreso: 'ORIGEN_POR_COBRAR_REFERENCIA', r_monto_total: 100, r_monto_adelanto: 30, medio_pago_origen: 'YAPE', precio_chofer: 3, contabiliza: false, condicion_pago: 'POR_COBRAR' };
  const controller = loadController({ query: async () => ({ rows: [row] }) });
  for (const version_cobros of [undefined, '2']) {
    const res = response();
    await controller.listarIngresosEncomiendasCaja({ params: { periodo: '2026-12', id_anfitrion: 'U', documento_id: 'D' }, query: { version_cobros } }, res);
    assert.equal(res.code, 200);
    assert.equal(res.body.data[0].r_monto_total, 100);
    assert.equal(res.body.data[0].contabiliza, version_cobros === '2');
    if (version_cobros === '2') assert.equal(res.body.data[0].ingreso_electronico, 30);
    else assert.equal(res.body.data[0], row);
  }
});

function loadRepository(pool) {
  const module = { exports: {} };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../src/repositories/transporte/transventa.repository.js'), 'utf8'), {
    module, console, require: (name) => name === '../../db' ? pool : { columnasVentaTrans: '', columnasVentaTransDesde: () => '' },
  });
  return module.exports;
}
test('crear cliente antiguo sigue llamando una sola vez la funcion existente', async () => {
  let calls = 0;
  const data = { tipo_operacion: 'E', r_monto_total: 100 };
  const repo = loadRepository({ query: async (sql, params) => { calls++; assert.match(sql, /fve_transventa_grabar_encomienda/); assert.equal(params[0], data); return { rows: [{ data: { r_monto_total: 100 } }] }; } });
  assert.equal((await repo.grabarEncomienda(data)).r_monto_total, 100);
  assert.equal(calls, 1);
});
test('crear con cobros es atomico, revierte ante fallo y libera la conexion', async () => {
  for (const fail of [false, true]) {
    const calls = []; let released = false;
    const row = { periodo: '2026-12', id_usuario: 'U', documento_id: 'D', r_cod: '03', r_serie: 'B001', r_numero: '1', elemento: 1 };
    const repo = loadRepository({ connect: async () => ({ query: async (sql, params) => {
      calls.push(sql);
      if (sql.includes('fve_transventa_grabar_encomienda')) return { rows: [{ data: row }] };
      if (sql.startsWith('UPDATE')) {
        assert.equal(params[7], 30); assert.equal(params[8], 'YAPE');
        if (fail) throw new Error('fallo de escritura');
      }
      return { rows: [], rowCount: 1 };
    }, release: () => { released = true; } }) });
    const data = { r_monto_adelanto: 30, medio_pago_origen: 'YAPE', medio_pago_destino: 'EFECTIVO' };
    if (fail) await assert.rejects(repo.grabarEncomienda(data), /fallo de escritura/);
    else assert.equal((await repo.grabarEncomienda(data)).r_monto_adelanto, 30);
    assert.equal(calls[0], 'BEGIN');
    assert.equal(calls[calls.length - 1], fail ? 'ROLLBACK' : 'COMMIT');
    assert.equal(released, true);
  }
});

test('entrega autoriza la agencia almacenada y bloquea saldos de prueba en otros destinos', async () => {
  for (const destino of ['1007', '1001']) {
    let actualizado = false;
    const module = { exports: {} };
    const environment = { TRANSPORTE_COBROS_V2_AGENCIAS: '[{"documento_id":"20539579356","id_punto_venta":"1007"}]' };
    const pool = { query: async (sql, params) => {
      if (sql.includes('SELECT id_punto_venta_dest')) return { rows: [{ id_punto_venta_dest: destino, r_monto_adelanto: 30, condicion_pago: 'POR_COBRAR' }] };
      actualizado = true;
      assert.equal(params[12], destino);
      assert.match(sql, /id_punto_venta_dest::text = \$13::text/);
      return { rows: [{ entrega_fecha: '2026-12-16' }] };
    } };
    vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../src/repositories/transporte/entrega.repository.js'), 'utf8'), {
      module, console, require: (name) => name === '../../db' ? pool : name === '../transventaColumnas' ? { columnasVentaTrans: '' } : { ...pagos, cobrosHabilitados: (data) => pagos.cobrosHabilitados(data, environment) },
    });
    const args = { periodo: '2026-12', idUsuario: 'U', documentoId: '20539579356', rCod: '03', rSerie: 'B001', rNumero: '1', elemento: 1, medioPagoDestino: 'EFECTIVO' };
    if (destino === '1007') assert.equal((await module.exports.registrarEntregaQuery(args)).length, 1);
    else await assert.rejects(module.exports.registrarEntregaQuery(args), { status: 409 });
    assert.equal(actualizado, destino === '1007');
  }
});
