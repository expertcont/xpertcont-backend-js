const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { consultarCpeOriginalComercial, obtenerFechaEmisionComercial } = require('../src/utils/comercialEmision.utils');

test('funcion comercial: periodo original exacto, fechas separadas, notas multiples y rollback', {
  skip: !process.env.SIRE_PGLITE_MODULE,
}, async (t) => {
  const { PGlite } = require(process.env.SIRE_PGLITE_MODULE);
  const db = new PGlite();
  try {
    await db.exec(`
      CREATE TABLE mve_venta (
        periodo varchar, id_usuario varchar, documento_id varchar,
        r_cod varchar, r_serie varchar, r_numero varchar, elemento integer,
        r_fecemi date, r_fecemi_ref date, r_cod_ref varchar, r_serie_ref varchar,
        r_numero_ref varchar, r_idmotivo_ref varchar, r_moneda varchar,
        r_forma_pago_id varchar, dias_credito integer, r_id_doc varchar,
        r_documento_id varchar, r_razon_social varchar, r_direccion varchar,
        r_monto_total numeric,
        PRIMARY KEY (periodo,id_usuario,documento_id,r_cod,r_serie,r_numero,elemento)
      ) PARTITION BY RANGE (periodo);
      CREATE TABLE ventas_202610 PARTITION OF mve_venta FOR VALUES FROM ('2026-10') TO ('2026-11');
      CREATE TABLE ventas_202611 PARTITION OF mve_venta FOR VALUES FROM ('2026-11') TO ('2026-12');
      CREATE TABLE ventas_202612 PARTITION OF mve_venta FOR VALUES FROM ('2026-12') TO ('2027-01');
      CREATE TABLE mve_ventadet (
        periodo varchar, id_usuario varchar, documento_id varchar,
        r_cod varchar, r_serie varchar, r_numero varchar, elemento integer, r_fecemi date
      );
      CREATE TABLE mad_seguridad_serie (
        id_usuario varchar, documento_id varchar, id_invitado varchar, r_cod varchar, r_serie varchar
      );
      INSERT INTO mad_seguridad_serie VALUES
        ('empresa','ruc','usuario','07','F001'), ('empresa','ruc','usuario','08','F001');
      CREATE TABLE control (ok boolean);
      INSERT INTO control VALUES (true);
      CREATE FUNCTION fve_genera01_correl(varchar,varchar,varchar,varchar)
        RETURNS varchar LANGUAGE sql AS $$ SELECT '0000011'::varchar $$;
      CREATE FUNCTION fve_genera02_correl(varchar,varchar,varchar,varchar)
        RETURNS boolean LANGUAGE sql AS $$ SELECT ok FROM control $$;
      CREATE FUNCTION fve_genera_venta_elem(varchar,varchar,varchar,varchar,varchar)
        RETURNS integer LANGUAGE sql AS $$
          SELECT COALESCE(MAX(v.elemento),1) + 1 FROM mve_venta v
          WHERE v.id_usuario=$1 AND v.documento_id=$2 AND v.r_cod=$3
            AND v.r_serie=$4 AND v.r_numero=$5
        $$;
    `);
    await db.exec(fs.readFileSync(path.join(__dirname, '../docs/sql/fve_crear_comprobante_ref_periodo_original.sql'), 'utf8'));
    const preparar = async () => {
      await db.exec(`TRUNCATE mve_venta, mve_ventadet; UPDATE control SET ok=true;
        INSERT INTO mve_venta
          (periodo,id_usuario,documento_id,r_cod,r_serie,r_numero,elemento,r_fecemi,r_monto_total) VALUES
          ('2026-11','empresa','ruc','01','F001','543',1,'2026-11-20',100),
          ('2026-10','empresa','ruc','01','F001','543',1,'2026-10-10',100),
          ('2026-12','empresa','ruc','NP','0001','9',1,'2026-12-10',25);
        INSERT INTO mve_ventadet VALUES ('2026-12','empresa','ruc','NP','0001','9',1,'2026-12-10');`);
    };
    const emitir = (periodoOriginal = '2026-11', cod = '07') => db.query(`
      SELECT * FROM fve_crear_comprobante_ref(
        'empresa'::varchar,'ruc'::varchar,'2026-12'::varchar,'usuario'::varchar,NULL::date,
        'NP'::varchar,'0001'::varchar,'9'::varchar,$1::varchar,
        '6'::varchar,'cliente'::varchar,'Cliente'::varchar,'Direccion'::varchar,
        '01'::varchar,'F001'::varchar,'543'::varchar,'01'::varchar,
        'PEN'::varchar,'Contado'::varchar,0,$2::varchar
      )`, [cod, periodoOriginal]);

    await t.test('NC conserva periodo del pedido, fecha de NC y fecha del CPE original exacto', async () => {
      await preparar();
      await emitir();
      const row = (await db.query(`SELECT *, r_fecemi::text AS fecha_cpe,
        r_fecemi_ref::text AS fecha_nota FROM mve_venta WHERE periodo='2026-12' AND elemento=2`)).rows[0];
      assert.equal(row.r_cod, '01');
      assert.equal(row.r_cod_ref, '07');
      assert.equal(row.fecha_cpe, '2026-11-20');
      assert.equal(row.fecha_nota, '2026-12-10');
      assert.equal(obtenerFechaEmisionComercial({ ...row, r_fecemi: row.fecha_cpe, r_fecemi_ref: row.fecha_nota }), '2026-12-10');
      const detalle = (await db.query('SELECT r_cod,elemento,r_fecemi::text AS fecha FROM mve_ventadet')).rows[0];
      assert.equal(detalle.fecha, '2026-11-20');
      assert.equal(detalle.elemento, 2);
    });
    await t.test('validacion consulta una particion y no mezcla empresa ni periodo', async () => {
      let query;
      const pool = { query: (sql, params) => { query = { sql, params }; return db.query(sql, params); } };
      const args = { periodo_original: '2026-11', id_anfitrion: 'empresa', documento_id: 'ruc',
        r_cod_ref: '01', r_serie_ref: 'F001', r_numero_ref: '543' };
      const row = await consultarCpeOriginalComercial(pool, args);
      assert.equal(row.fecha_original, '2026-11-20');
      const plan = JSON.stringify((await db.query(`EXPLAIN (FORMAT JSON) ${query.sql}`, query.params)).rows);
      assert.match(plan, /ventas_202611/);
      assert.doesNotMatch(plan, /ventas_202610|ventas_202612/);
      await assert.rejects(consultarCpeOriginalComercial(db, { ...args, documento_id: 'otro-ruc' }), /No existe/);
    });
    await t.test('no recupera original desde otra particion si el periodo seleccionado es incorrecto', async () => {
      await preparar();
      await assert.rejects(emitir('2026-12'), /No existe el CPE original/);
      assert.equal((await db.query(`SELECT COUNT(*)::integer AS n FROM mve_venta WHERE r_cod='NP'`)).rows[0].n, 1);
    });
    await t.test('ND usa tambien la fecha propia; admite varias notas del mismo CPE', async () => {
      await preparar();
      await emitir('2026-11', '08');
      await db.exec(`INSERT INTO mve_venta
        (periodo,id_usuario,documento_id,r_cod,r_serie,r_numero,elemento,r_fecemi,r_monto_total)
        VALUES ('2026-12','empresa','ruc','NP','0001','9',1,'2026-12-11',10);`);
      await emitir();
      const rows = (await db.query(`SELECT elemento,r_cod_ref,r_fecemi_ref::text AS fecha
        FROM mve_venta WHERE periodo='2026-12' ORDER BY elemento`)).rows;
      assert.deepEqual(rows, [
        { elemento: 2, r_cod_ref: '08', fecha: '2026-12-10' },
        { elemento: 3, r_cod_ref: '07', fecha: '2026-12-11' },
      ]);
    });
    await t.test('fecha nula bloquea y un fallo de correlativo revierte cabecera y detalles', async () => {
      await preparar();
      await db.exec(`UPDATE mve_venta SET r_fecemi=NULL WHERE r_cod='NP'`);
      await assert.rejects(emitir(), /deben tener fecha/);
      await preparar();
      await db.exec('UPDATE control SET ok=false');
      await assert.rejects(emitir(), /confirmar el correlativo/);
      assert.equal((await db.query(`SELECT COUNT(*)::integer AS n FROM mve_venta WHERE r_cod='NP'`)).rows[0].n, 1);
      assert.equal((await db.query('SELECT r_cod FROM mve_ventadet')).rows[0].r_cod, 'NP');
    });
  } finally { await db.close(); }
});
