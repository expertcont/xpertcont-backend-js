const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const source = fs.readFileSync(path.join(__dirname, '../src/controllers/grem.controllers.js'), 'utf8');
const start = source.indexOf('const generarGremPdfTransporte =');
const end = source.indexOf('const eliminarGremTransporte =', start);
async function run({ missing = false, remoteOk = true } = {}) {
  const calls = []; let released = false;
  const client = { async query(sql) { calls.push(sql); return { rowCount: missing ? 0 : 1 }; }, release() { released = true; } };
  const payload = { guia: { serie: 'V021', numero: '00000002' } };
  const context = { module: { exports: {} }, console,
    pool: { connect: async () => client }, normalizarTexto: value => value,
    normalizarEncomiendasGrem: () => [], generarPayloadGremTransporte: async () => payload,
    normalizarSerieGremTransporte: value => value, normalizarPayloadGremSunat: () => {}, validarHoraEmisionGremSunat: () => {},
    SUNAT_API_BASE_URL: 'http://example.invalid', fetch: async () => { calls.push('FETCH'); return { ok: remoteOk, status: 502 }; },
    leerRespuestaSunat: async () => ({ ruta_pdf: remoteOk ? '/file.pdf' : 'error' }),
  };
  vm.runInNewContext(source.slice(start, end) + '\nmodule.exports = generarGremPdfTransporte;', context);
  const result = {};
  await context.module.exports({ body: { periodo: '2026.12', id_usuario: 'u', documento_id: '20539579356' } },
    { status(n) { result.status = n; return this; }, json(data) { result.data = data; return this; } });
  return { calls, released, result };
}
test('PDF regeneration holds series lock across remote generation and invalidation removal', async () => {
  const r = await run();
  const lock = r.calls.findIndex(sql => sql.includes('pg_advisory_xact_lock'));
  const clear = r.calls.findIndex(sql => sql.startsWith('DELETE FROM public.mve_transgrem_archivo_invalidado'));
  assert.ok(lock < r.calls.indexOf('FETCH') && r.calls.indexOf('FETCH') < clear);
  assert.equal(r.calls.at(-1), 'COMMIT'); assert.equal(r.result.status, 200); assert.ok(r.released);
});
test('PDF generation failure rolls back without reactivating deleted links', async () => {
  const r = await run({ remoteOk: false });
  assert.equal(r.calls.at(-1), 'ROLLBACK');
  assert.ok(!r.calls.some(sql => sql.startsWith('DELETE'))); assert.ok(r.released);
});
test('deleted saved guide cannot regenerate its old PDF', async () => {
  const r = await run({ missing: true });
  assert.equal(r.result.status, 409); assert.ok(!r.calls.includes('FETCH'));
  assert.equal(r.calls.at(-1), 'ROLLBACK'); assert.ok(r.released);
});
