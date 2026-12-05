const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const source = fs.readFileSync(path.join(__dirname, '../src/services/transporte/grem-eliminar.service.js'), 'utf8');
const args = { idUsuario: 'u', documentoId: '20539579356', periodo: '2026.12', serie: 'V021', numero: '00000002' };
function setup(options = {}) {
  const calls = [];
  let released = false;
  const client = { release() { released = true; }, async query(sql, values) {
    calls.push({ sql, values });
    if (sql.includes('SELECT vfirmado')) return { rows: options.missing ? [] : [options.guia || {}] };
    if (sql.includes('AS ultimo')) return { rows: [options.estado || { ultimo: '2', control: '2', coincidencias: '1' }] };
    if (sql.includes('SELECT 1 FROM public.mve_transventa')) return { rowCount: options.linkedSigned ? 1 : 0 };
    if (options.fail && sql.includes(options.fail)) throw new Error('database failure');
    return { rows: [], rowCount: 1 };
  } };
  const context = { module: { exports: {} }, require: () => ({ connect: async () => client }) };
  vm.runInNewContext(source, context);
  return { run: () => context.module.exports.eliminarUltimaGrem(args), calls, released: () => released };
}
test('last unsent guide: unlock references, delete and decrement atomically', async () => {
  const s = setup(); await s.run();
  const sql = s.calls.map(c => c.sql);
  assert.match(sql[1], /pg_advisory_xact_lock/);
  const references = sql.findIndex(x => x.startsWith('UPDATE public.mve_transventa'));
  const details = sql.findIndex(x => x.startsWith('DELETE FROM public.mve_transgremdet'));
  const head = sql.findIndex(x => x.startsWith('DELETE FROM public.mve_transgrem WHERE'));
  const control = sql.findIndex(x => x.startsWith('UPDATE public.mve_ventaseriectrl'));
  assert.ok(references < details && details < head && head < control);
  assert.match(sql[references], /tv.periodo = d.r_periodo/);
  assert.match(sql[references], /tv.grem_numero = \$5/);
  assert.doesNotMatch(sql.find(x => x.includes('AS ultimo')), /periodo =/);
  assert.equal(sql.at(-1), 'COMMIT'); assert.ok(s.released());
});
for (const [label, options] of [
  ['already sent', { guia: { vfirmado: 'hash' } }],
  ['legacy uncertain attempt', { guia: { glosa: 'Pendiente de envio a SUNAT' } }],
  ['not last across months', { estado: { ultimo: '3', control: '3', coincidencias: '1' } }],
  ['control ahead', { estado: { ultimo: '2', control: '3', coincidencias: '1' } }],
  ['duplicate historical number', { estado: { ultimo: '2', control: '2', coincidencias: '2' } }],
  ['already deleted', { missing: true }],
]) {
  test(`refuses ${label} without deletion`, async () => {
    const s = setup(options); await assert.rejects(s.run());
    assert.ok(!s.calls.some(c => c.sql.startsWith('DELETE') || c.sql.startsWith('UPDATE')));
    assert.equal(s.calls.at(-1).sql, 'ROLLBACK'); assert.ok(s.released());
  });
}
test('failure deleting header rolls everything back', async () => {
  const s = setup({ fail: 'DELETE FROM public.mve_transgrem WHERE' });
  await assert.rejects(s.run(), /database failure/);
  assert.equal(s.calls.at(-1).sql, 'ROLLBACK');
  assert.ok(!s.calls.some(c => c.sql === 'COMMIT'));
});

test('linked shipment state does not block an unsent GREM; only guide references are cleared', async () => {
  const s = setup({ linkedSigned: true });
  await s.run();
  assert.ok(!s.calls.some(c => c.sql.includes('SELECT 1 FROM public.mve_transventa')));
  const update = s.calls.find(c => c.sql.startsWith('UPDATE public.mve_transventa')).sql;
  const setClause = update.split('FROM public.mve_transgremdet')[0];
  assert.doesNotMatch(setClause, /(?:^|[\s,])(?:vfirmado|estado_sunat|r_numero|r_monto_total)\s*=/);
  assert.match(update, /tv.grem_numero = \$5/);
  assert.equal(s.calls.at(-1).sql, 'COMMIT');
});
