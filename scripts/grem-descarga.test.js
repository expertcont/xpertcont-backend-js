const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const source = fs.readFileSync(path.join(__dirname, '../src/routes/descarga.routes.js'), 'utf8');
async function request(archivo, invalidado, failure = false) {
  let handler;
  const router = { get: (_, fn) => { handler = fn; } };
  const context = { module: { exports: {} }, require: name => name === 'express'
    ? { Router: () => router } : { query: async () => {
      if (failure) throw new Error('db unavailable');
      return { rowCount: invalidado ? 1 : 0 };
    } } };
  vm.runInNewContext(source, context);
  const result = {};
  const res = { status(code) { result.status = code; return this; }, send(message) { result.message = message; },
    set(key, value) { result[key] = value; }, redirect(url) { result.redirect = url; } };
  await handler({ params: { ruc: '20539579356', archivo } }, res);
  return result;
}
test('deleted GRE links return 410 and cannot redirect', async () => {
  const r = await request('20539579356-31-V021-00000002.pdf', true);
  assert.equal(r.status, 410); assert.equal(r.redirect, undefined); assert.equal(r['Cache-Control'], 'no-store');
});
test('valid GRE downloads retain redirect', async () => {
  const r = await request('20539579356-31-V021-00000002.pdf', false);
  assert.match(r.redirect, /\/descargas\/20539579356\//);
});
test('verification failure does not expose stale GRE file', async () => {
  const r = await request('20539579356-31-V021-00000002.pdf', false, true);
  assert.equal(r.status, 503); assert.equal(r.redirect, undefined);
});
test('commercial invoice downloads do not depend on GRE invalidation', async () => {
  const r = await request('20539579356-01-F021-00000002.pdf', false, true);
  assert.ok(r.redirect);
});
