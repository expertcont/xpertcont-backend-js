const test = require('node:test');
const assert = require('node:assert/strict');
const crear = require('../src/services/cpe/portalSesion.service');
const fecha = Date.parse('2026-12-01T15:00:00Z');
const token = (exp = fecha / 1000 + 3600) => `e30.${Buffer.from(JSON.stringify({ exp })).toString('base64url')}.firma`;
const args = { idAnfitrion: 'titular', documentoId: '20614126435' };
function base() {
  const filas = new Map(), consultas = [];
  let cola = Promise.resolve(), liberaciones = 0;
  const ejecutar = async (sql, p = []) => {
    consultas.push(sql);
    const id = JSON.stringify(p.slice(0, 2));
    if (sql.startsWith('SELECT token_cifrado')) return { rows: filas.has(id) ? [filas.get(id)] : [] };
    if (sql.startsWith('INSERT')) filas.set(id, { token_cifrado: p[2], expira_en: p[3] });
    return { rows: [] };
  };
  const pool = { query: ejecutar, connect: async () => {
    let soltar;
    return { query: async (sql, p) => {
      if (sql.includes('pg_advisory_xact_lock')) {
        const anterior = cola;
        cola = new Promise(resolve => { soltar = resolve; });
        await anterior;
      }
      const resultado = await ejecutar(sql, p);
      if (sql === 'COMMIT' || sql === 'ROLLBACK') soltar?.();
      return resultado;
    }, release: () => { liberaciones++; } };
  } };
  return { pool, filas, consultas, liberaciones: () => liberaciones };
}
test('persiste como texto simple y otra instancia reutiliza el token después de reiniciar', async () => {
  const db = base();
  const servicio = crear({ pool: db.pool, ahora: () => fecha, generar: async () => token() });
  assert.equal(await servicio(args), token());
  const fila = [...db.filas.values()][0];
  assert.equal(fila.token_cifrado, token());
  assert.equal(Date.parse(fila.expira_en), fecha + 3600000);
  const nueva = crear({ pool: db.pool, ahora: () => fecha, generar: () => assert.fail('No debe iniciar SUNAT') });
  const diagnostico = {};
  assert.equal(await nueva({ ...args, soloCache: true, diagnostico }), token());
  assert.equal(diagnostico.tokenCache, true);
  assert.equal(db.liberaciones(), 1);
});
test('no mezcla sesiones entre empresas ni propietarios', async () => {
  const db = base();
  const servicio = crear({ pool: db.pool, ahora: () => fecha, generar: async () => token() });
  await servicio(args);
  const otro = { ...args, documentoId: '20999999999', soloCache: true };
  await assert.rejects(servicio(otro), e => e.statusCode === 409 && e.estadoPortal === 'SIN_TOKEN');
  await assert.rejects(servicio({ ...args, idAnfitrion:'otro', soloCache:true }), e => e.statusCode === 409 && e.estadoPortal === 'SIN_TOKEN');
});
test('consulta vencida no inicia login y una renovación reemplaza la fila', async () => {
  const db = base(); let ahora = fecha, logins = 0;
  const servicio = crear({ pool: db.pool, ahora: () => ahora, generar: async () => { logins++; return token(ahora / 1000 + 3600); } });
  await servicio(args); ahora += 3600001;
  await assert.rejects(servicio({ ...args, soloCache: true }), e => e.estadoPortal === 'VENCIDO' && Boolean(e.expiraEn));
  assert.equal(logins, 1);
  await servicio(args);
  assert.equal(logins, 2); assert.equal(db.filas.size, 1);
});
test('dos instancias renovando a la vez generan una sola sesión', async () => {
  const db = base(); let logins = 0;
  const opciones = { pool: db.pool, ahora: () => fecha, generar: async () => { logins++; return token(); } };
  const resultado = await Promise.all([crear(opciones)(args), crear(opciones)(args)]);
  assert.deepEqual(resultado, [token(), token()]); assert.equal(logins, 1);
});
test('fallo de login libera la transacción sin guardar token', async () => {
  const db = base();
  const servicio = crear({ pool: db.pool, ahora: () => fecha, generar: async () => { throw Error('login falló'); } });
  await assert.rejects(servicio(args), /login falló/);
  assert.equal(db.filas.size, 0); assert.ok(db.consultas.includes('ROLLBACK')); assert.equal(db.liberaciones(), 1);
});
test('un token nuevo sin vigencia válida no se guarda', async () => {
  const db = base();
  const servicio = crear({ pool: db.pool, ahora: () => fecha, generar: async () => 'token-invalido' });
  await assert.rejects(servicio(args), /sin vigencia válida/);
  assert.equal(db.filas.size, 0); assert.ok(db.consultas.includes('ROLLBACK'));
});
