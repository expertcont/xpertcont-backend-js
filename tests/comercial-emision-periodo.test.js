const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const utils = require('../src/utils/comercialEmision.utils');

test('fecha de emision comercial: original para CPE y fecha propia para NC/ND; sin fallback', () => {
  const fila = { r_fecemi: new Date('2026-11-20T00:00:00Z'), r_fecemi_ref: '2026-12-10' };
  assert.equal(utils.obtenerFechaEmisionComercial(fila), '2026-11-20');
  for (const r_cod_ref of ['07', '08']) {
    assert.equal(utils.obtenerFechaEmisionComercial({ ...fila, r_cod_ref }), '2026-12-10');
    assert.throws(() => utils.obtenerFechaEmisionComercial({ ...fila, r_cod_ref, r_fecemi_ref: null }), /r_fecemi_ref/);
  }
  assert.throws(() => utils.obtenerFechaEmisionComercial({ r_cod_ref: '07', r_fecemi_ref: '2026-02-30' }), /valida/);
});

const source = fs.readFileSync(path.join(__dirname, '../src/controllers/venta.controllers.js'), 'utf8');

test('JSON real de envio comercial y PDF usa fecha de NC y conserva referencia del CPE', async () => {
  const venta = { r_cod: '01', r_serie: 'F001', r_numero: '543', r_cod_ref: '07',
    r_serie_ref: 'F001', r_numero_ref: '11', r_fecemi: new Date('2026-11-20T00:00:00Z'),
    r_fecemi_ref: new Date('2026-12-10T00:00:00Z'), ctrl_crea: new Date('2026-12-10T10:00:00Z') };
  const pool = { query: async (sql) => ({ rows: sql.includes('mad_usuariocontabilidad')
    ? [{ documento_id: 'ruc' }] : sql.includes('mve_ventadet') ? [] : [venta] }) };
  const context = vm.createContext({ pool, obtenerFechaEmisionComercial: utils.obtenerFechaEmisionComercial });
  vm.runInContext(source.slice(source.indexOf('const generaJsonPrevioCPEexpertcont ='),
    source.indexOf('const filtroNotasCreditoVentasSQL =')) + '\nthis.jsonVenta = generaJsonPrevioCPEexpertcont;', context);
  const payload = JSON.parse(await context.jsonVenta('2026-12', 'empresa', 'ruc', '01', 'F001', '543', 2));
  assert.equal(payload.venta.fecha_emision, '2026-12-10');
  assert.equal(payload.venta.codigo, '07');
  assert.equal(payload.venta.ref_codigo, '01');
  assert.equal(payload.venta.ref_numero, '543');
  venta.r_fecemi_ref = null;
  await assert.rejects(context.jsonVenta('2026-12', 'empresa', 'ruc', '01', 'F001', '543', 2), /r_fecemi_ref/);
});

const body = { periodo: '2026-12', periodo_original: '2026-11', id_anfitrion: 'empresa',
  documento_id: 'ruc', id_invitado: 'usuario', r_cod: 'NP', r_serie: '0001', r_numero: '9',
  r_cod_emitir: '07', r_cod_ref: '01', r_serie_ref: 'F001', r_numero_ref: '543' };

const ejecutar = async (datos, existe = true) => {
  const queries = [];
  const pool = { query: async (sql, params) => {
    queries.push({ sql, params });
    if (sql.includes('FROM public.mve_venta')) return { rows: existe ? [{ fecha_original: '2026-11-20' }] : [] };
    return { rows: [{ r_cod: '01', r_serie: 'F001', r_numero: '543', elemento: 2 }] };
  } };
  const context = vm.createContext({ ...utils, pool, console,
    registrarCorrentistaHabitualSiCorresponde: async () => ({ intentado: false }) });
  vm.runInContext(source.slice(source.indexOf('const obtenerCpeOriginalComercial ='),
    source.indexOf('const clonarRegistro =')) + '\nthis.emitir = generarComprobante;', context);
  let status = 200;
  let result;
  await context.emitir({ body: datos }, { status(value) { status = value; return this; }, json(value) { result = value; } });
  return { status, result, queries };
};

test('backend bloquea NC sin periodo y no emite si no existe el original', async () => {
  const sinPeriodo = await ejecutar({ ...body, periodo_original: '' });
  assert.equal(sinPeriodo.status, 400);
  assert.equal(sinPeriodo.queries.length, 0);
  const inexistente = await ejecutar(body, false);
  assert.equal(inexistente.status, 422);
  assert.equal(inexistente.queries.length, 1);
});

test('backend verifica original por PK y pasa periodo como argumento 21 solo a notas', async () => {
  const nota = await ejecutar(body);
  assert.equal(nota.result.success, true);
  assert.match(nota.queries[0].sql, /periodo = \$1/);
  assert.deepEqual(nota.queries[0].params, ['2026-11', 'empresa', 'ruc', '01', 'F001', '543']);
  assert.match(nota.queries[1].sql, /fve_crear_comprobante_ref/);
  assert.equal(nota.queries[1].params.length, 21);
  assert.equal(nota.queries[1].params[20], '2026-11');
  const factura = await ejecutar({ ...body, r_cod_emitir: '01', periodo_original: '' });
  assert.equal(factura.result.success, true);
  assert.equal(factura.queries.length, 1);
  assert.match(factura.queries[0].sql, /FROM fve_crear_comprobante\(/);
});
