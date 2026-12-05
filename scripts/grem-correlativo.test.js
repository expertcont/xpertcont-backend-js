const assert = require('node:assert/strict');
const test = require('node:test');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const source = fs.readFileSync(path.join(__dirname, '../src/controllers/grem.controllers.js'), 'utf8');
function load(query) {
  const calls = [];
  const client = { query: async (sql, args) => { calls.push({ sql, args }); return query(sql, args); }, release() {} };
  const pool = { ...client, connect: async () => client };
  const context = { module: { exports: {} }, require: name => name === '../db' ? pool : {}, console };
  vm.runInNewContext(source + '\nmodule.exports.internal = { generarNumeroGremTransporte, obtenerSerieAgenciaGrem, guardarGremTransporteLocal };', context);
  return { api: context.module.exports.internal, calls };
}
const args = { idUsuario: 'u', documentoId: 'ruc', periodo: '2026.12', encomiendas: [], grem: { codigo: '31', serie: 'V025' } };
test('series: 0025 becomes V025 and missing configuration fails', async () => {
  const { api } = load(async () => ({ rows: [{ serie: '0025' }] }));
  assert.equal(await api.obtenerSerieAgenciaGrem({}), 'V025');
  const missing = load(async () => ({ rows: [] }));
  await assert.rejects(missing.api.obtenerSerieAgenciaGrem({}), /serie numerica valida/);
});
test('preview checks history and control without month or mutation; overflow fails', async () => {
  const { api, calls } = load(async () => ({ rows: [{ siguiente: '126' }] }));
  assert.equal(await api.generarNumeroGremTransporte({ ...args, serie: 'V025' }), '00000126');
  assert.match(calls[0].sql, /mve_ventaseriectrl/);
  assert.match(calls[0].sql, /mve_transgrem/);
  assert.doesNotMatch(calls[0].sql, /periodo|INSERT|UPDATE/);
  const overflow = load(async () => ({ rows: [{ siguiente: '100000000' }] }));
  await assert.rejects(overflow.api.generarNumeroGremTransporte(args), /ocho digitos/);
});
test('save locks control before allocation and commits identity after header', async () => {
  const { api, calls } = load(async sql => ({ rows: sql.includes('AS siguiente') ? [{ siguiente: '126' }] : [], rowCount: 0 }));
  const payload = { guia: {}, detalles: [] };
  await api.guardarGremTransporteLocal({ ...args, payload });
  assert.equal(payload.guia.numero, '00000126');
  const lock = calls.findIndex(c => c.sql.includes('FOR UPDATE'));
  const allocate = calls.findIndex(c => c.sql.includes('AS siguiente'));
  const header = calls.findIndex(c => c.sql.includes('INSERT INTO public.mve_transgrem AS'));
  assert.ok(lock < allocate && allocate < header);
  assert.equal(calls.at(-1).sql, 'COMMIT');
});
test('failure rolls back allocation and leaves payload without assigned number', async () => {
  const { api, calls } = load(async sql => {
    if (sql.includes('INSERT INTO public.mve_transgrem AS')) throw new Error('disk failure');
    return { rows: sql.includes('AS siguiente') ? [{ siguiente: '126' }] : [], rowCount: 0 };
  });
  const payload = { guia: {}, detalles: [] };
  await assert.rejects(api.guardarGremTransporteLocal({ ...args, payload }), /disk failure/);
  assert.equal(calls.at(-1).sql, 'ROLLBACK');
  assert.equal(payload.guia.numero, undefined);
});
test('editing an existing guide preserves number without allocating another', async () => {
  const { api, calls } = load(async () => ({ rows: [], rowCount: 1 }));
  const payload = { guia: { numero: '00000002' }, detalles: [] };
  await api.guardarGremTransporteLocal({ ...args, payload });
  assert.equal(payload.guia.numero, '00000002');
  assert.ok(!calls.some(c => c.sql.includes('AS siguiente')));
});
test('arbitrary number cannot create a new guide', async () => {
  const { api } = load(async () => ({ rows: [], rowCount: 0 }));
  await assert.rejects(api.guardarGremTransporteLocal({ ...args, payload: { guia: { numero: '00000002' }, detalles: [] } }), /no existe/);
});

test('SUNAT attempt is persisted before committing the reserved guide', async () => {
  const { api, calls } = load(async sql => ({ rows: sql.includes('AS siguiente') ? [{ siguiente: '126' }] : [], rowCount: 0 }));
  await api.guardarGremTransporteLocal({ ...args, payload: { guia: {}, detalles: [] }, iniciarEnvio: true });
  const attempt = calls.findIndex(c => c.sql.includes('SET sunat_envio_iniciado_at'));
  assert.ok(attempt > calls.findIndex(c => c.sql.includes('INSERT INTO public.mve_transgrem AS')));
  assert.ok(attempt < calls.findIndex(c => c.sql === 'COMMIT'));
});
