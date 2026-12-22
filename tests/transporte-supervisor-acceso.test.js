const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function cargar(archivo, dependencias) {
  const module = { exports: {} };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', archivo), 'utf8'), {
    module, console,
    require: (nombre) => {
      if (!(nombre in dependencias)) throw new Error('Dependencia no simulada: ' + nombre);
      return dependencias[nombre];
    },
  });
  return module.exports;
}

for (const rol of ['anfitrion', 'superusuario', 'supervisor', 'invitado']) {
  for (const seleccionado of [null, 'propio', 'otro']) {
    test(`${rol}: filtra ${seleccionado || 'todos'} sin parametro modulo`, async () => {
      const invitado = rol === 'anfitrion' ? 'anfitrion' : 'propio';
      let validaciones = 0;
      const service = cargar('src/services/transporte/dashboard.service.js', {
        '../../utils/periodos': {},
        '../../repositories/transporte/dashboard.repository': {
          esSuperUsuarioQuery: async () => rol === 'superusuario' ? [{}] : [],
          esSupervisorInvitadoQuery: async (host, guest) => {
            validaciones++;
            assert.equal(host, 'anfitrion');
            assert.equal(guest, invitado);
            return rol === 'supervisor';
          },
          obtenerPuntosVentaUsuarioQuery: async () => [{ id_punto_venta: 'A' }],
        },
      });
      const filtro = await service.resolverAccesoDashboardTransporte({
        id_anfitrion: 'anfitrion', id_invitado: invitado,
        id_usuario_trabajo: seleccionado, id_punto_venta: 'B',
      });
      assert.equal(filtro.acceso_total, rol !== 'invitado');
      assert.equal(filtro.id_usuario_operacion, rol === 'invitado' ? invitado : seleccionado);
      assert.equal(filtro.id_punto_venta, rol === 'invitado' ? null : 'B');
      assert.equal(validaciones, ['supervisor', 'invitado'].includes(rol) ? 1 : 0);
    });
  }
}

test('supervisor usa el mismo par y estado activo de la validacion de bienvenida', async () => {
  let consulta;
  const repository = cargar('src/repositories/transporte/dashboard.repository.js', {
    '../../db': { query: async (sql, params) => {
      consulta = { sql, params };
      return { rows: params[0] === 'empresa' && params[1] === 'supervisor' ? [{ supervisor: '1' }] : [] };
    } },
  });
  assert.equal(await repository.esSupervisorInvitadoQuery('empresa', 'supervisor'), true);
  assert.match(consulta.sql, /FROM mad_usuarioinvitado/);
  assert.match(consulta.sql, /id_usuario = \$1 AND id_invitado = \$2/);
  assert.match(consulta.sql, /COALESCE\(activo, '1'\) <> '0'/);
  assert.equal(await repository.esSupervisorInvitadoQuery('otra-empresa', 'supervisor'), false);
});


// Referencia estable indicada por el usuario: adelanto yape.
const { execFileSync } = require('node:child_process');
const sqlEstable = execFileSync('git', ['show', 'b48ca36:src/controllers/transcaja.controllers.js'], {
  cwd: path.join(__dirname, '..'), encoding: 'utf8',
});
async function capturarCaja(source, endpoint, rol, seleccionado, filtros) {
  const consultas = [];
  const module = { exports: {} };
  vm.runInNewContext(source, {
    module, console,
    require: (nombre) => {
      if (nombre === '../utils/transporteCobros') return { clasificarIngreso: (row) => row };
      if (nombre !== '../db') throw new Error(nombre);
      return { query: async (sql, params) => {
        consultas.push({ sql, params });
        if (sql.includes('SELECT 1 FROM mad_usuario')) return { rows: rol === 'superusuario' ? [{}] : [] };
        if (sql.includes('FROM mad_usuarioinvitado')) {
          assert.equal(params[0], 'empresa');
          assert.equal(params[1], 'propio');
          return { rows: rol === 'supervisor' ? [{ supervisor: '1' }] : [] };
        }
        return { rows: [] };
      } };
    },
  });
  let respuesta;
  await module.exports[endpoint]({
    params: { id_anfitrion: 'empresa', documento_id: 'RUC', periodo: '2026-12' },
    query: { id_invitado: rol === 'anfitrion' ? 'empresa' : 'propio', id_usuario_trabajo: seleccionado, ...filtros },
  }, { status() { return this; }, json(body) { respuesta = body; return this; } });
  assert.equal(respuesta.success, true);
  return consultas;
}
for (const endpoint of ['listarMovimientosCaja', 'obtenerConsolidadoCaja', 'listarIngresosEncomiendasCaja']) {
  for (const rol of ['anfitrion', 'superusuario', 'supervisor', 'invitado']) {
    for (const seleccionado of [null, 'propio', 'otro']) {
      for (const filtros of [{}, { id_punto_venta: 'A', fecha_desde: '2026-12-21', fecha_hasta: '2026-12-21' }]) {
        test('SQL identico a adelanto yape: ' + [endpoint, rol, seleccionado || 'todos', Object.keys(filtros).length].join(', '), async () => {
          const actual = await capturarCaja(fs.readFileSync(path.join(__dirname, '../src/controllers/transcaja.controllers.js'), 'utf8'), endpoint, rol, seleccionado, filtros);
          const referencia = await capturarCaja(sqlEstable, endpoint, rol === 'supervisor' ? 'anfitrion' : rol, seleccionado, filtros);
          assert.equal(actual.at(-1).sql, referencia.at(-1).sql);
          assert.equal(JSON.stringify(actual.at(-1).params), JSON.stringify(referencia.at(-1).params));
          assert.doesNotMatch(actual.at(-1).sql, /mad_usuarioinvitado/);
          if (rol === 'supervisor') assert.equal(actual.length, 3);
        });
      }
    }
  }
}
