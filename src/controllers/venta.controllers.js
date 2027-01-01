const pool = require('../db');
const { obtenerFechaEmisionComercial, consultarCpeOriginalComercial } = require('../utils/comercialEmision.utils');
const {devuelveCadenaNull,devuelveNumero, convertirFechaString, convertirFechaStringComplete, corregirTCPEN, corregirMontoNotaCredito, obtenerPeriodoAnterior} = require('../utils/libreria.utils');
const fetch = require('node-fetch');

const normalizarTexto = (valor) => (valor || '').toString().trim();
const toNumber = (value, fallback = 0) => {
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric : fallback;
};
// La fecha del RDI es DATE: conservar el texto SQL evita cambios por zona horaria.
const obtenerFechaRdiComercialTexto = (rdi) => {
  const fecha = rdi.fecha_rdi_texto;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(fecha || '')) {
    throw new Error('FECHA DEL RESUMEN DIARIO COMERCIAL NO VALIDA');
  }
  return fecha;
};
const leerRespuestaSunatResumen = async (apiResponse) => {
  const raw = await apiResponse.text();
  if (!raw) return {};

  try {
    return JSON.parse(raw);
  } catch (error) {
    return { message: raw };
  }
};
const normalizarErrorResumenSunat = (responseData, fallbackMessage = 'Error en la API SUNAT enviando resumen') => {
  const data = responseData?.error || responseData?.data || responseData || {};
  const descripcion = data.respuesta_sunat_descripcion || data.mensaje || data.message || fallbackMessage;
  const nivel = data.nivel || 'ERROR';

  return {
    success: false,
    estado: data.estado === true ? 'ENVIADO' : 'ERROR',
    nivel,
    codigo: data.codigo || 'ERROR_SUNAT',
    titulo_usuario: data.titulo_usuario || (nivel === 'PENDIENTE' ? 'Resumen pendiente' : 'No se pudo enviar a SUNAT'),
    mensaje_usuario: data.mensaje_usuario || descripcion,
    respuesta_codigo: data.codigo || 'ERROR_SUNAT',
    respuesta_desc: descripcion,
    respuesta_sunat_descripcion: descripcion,
    detalle_tecnico: data.detalle_sunat || data.detalleSunat || descripcion,
    permite_reintento: data.permite_reintento ?? data.permiteReintento ?? true,
    ticket: data.ticket || null,
    nombre_archivo: data.nombre_archivo || null,
    ruta_xml: data.ruta_xml || 'error',
    ruta_cdr: data.ruta_cdr || 'error',
    codigo_hash: data.codigo_hash || null
  };
};
const normalizarDocumento = (valor) => normalizarTexto(valor).replace(/\D/g, '');
const normalizarBoolean = (valor) => valor === true || valor === 'true' || valor === '1' || valor === 1;

const registrarCorrentistaHabitualSiCorresponde = async ({
  registrar_habitual,
  r_cod_emitir,
  id_anfitrion,
  documento_id,
  r_documento_id,
  r_razon_social,
  r_id_doc,
  r_direccion
}) => {
  if (r_cod_emitir !== '01' || !normalizarBoolean(registrar_habitual)) {
    return { intentado: false, creado: false };
  }

  const hab_documento_id = normalizarDocumento(r_documento_id);
  const hab_razon_social = normalizarTexto(r_razon_social).toUpperCase();
  const hab_id_doc = normalizarTexto(r_id_doc) || (hab_documento_id.length === 11 ? '6' : '1');

  if (!normalizarTexto(id_anfitrion) || !normalizarTexto(documento_id) || !hab_documento_id || !hab_razon_social || !hab_id_doc) {
    return { intentado: true, creado: false, omitido: true };
  }

  if ((hab_id_doc === '6' && hab_documento_id.length !== 11) || (hab_id_doc === '1' && hab_documento_id.length !== 8)) {
    return { intentado: true, creado: false, omitido: true };
  }

  const result = await pool.query(
    `
      INSERT INTO mad_correntista_habitual (
        id_usuario,
        documento_id,
        hab_documento_id,
        hab_razon_social,
        hab_id_doc,
        hab_direccion
      )
      VALUES ($1,$2,$3,$4,$5,$6)
      ON CONFLICT DO NOTHING
      RETURNING *
    `,
    [
      normalizarTexto(id_anfitrion),
      normalizarTexto(documento_id),
      hab_documento_id,
      hab_razon_social,
      hab_id_doc,
      normalizarTexto(r_direccion) || '-'
    ]
  );

  return { intentado: true, creado: result.rowCount > 0 };
};

const obtenerRegistroTodos = async (req, res, next) => {
  const { periodo, id_anfitrion, documento_id, dia } = req.params;

  const fechaFiltro = dia !== '*' ? `${periodo}-${dia}` : null;

  // Definición compacta de columnas
  /*const columnas = `
    CAST(r_fecemi AS VARCHAR(50)) AS r_fecemi,
    CAST(r_fecvcto AS VARCHAR(50)) AS r_fecvcto,
    r_cod,
    r_serie,
    r_numero,
    (COALESCE(r_cod_ref, r_cod) || '-' ||
      COALESCE(r_serie_ref, r_serie) || '-' ||
      COALESCE(r_numero_ref, r_numero))::VARCHAR(50) AS comprobante,
    r_id_doc,
    r_documento_id,
    r_razon_social,
    r_base001 AS export,
    r_base002 AS base,
    r_igv002 AS igv,
    r_base003 AS exonera,
    r_base004 AS inafecta,
    r_monto_icbp,
    r_monto_otros,
    r_monto_total,
    r_moneda,
    r_tc,
    CAST(r_fecemi_ref AS VARCHAR(50)) AS r_fecemi_ref,
    r_cod_ref,
    r_serie_ref,
    r_numero_ref,
    glosa,
    r_vfirmado,
    cdr_descripcion,
    (CASE 
        WHEN r_cod_ref IS NULL THEN 
          null::varchar
        ELSE 
          (r_cod || '-' || r_serie || '-' || r_numero)::varchar
        END) AS comprobante_ref,

    efectivo,
    forma_pago2,
    efectivo2,
    gre_vfirmado,
    (gre_cod || '-' ||
      gre_serie || '-' ||
      gre_numero)::VARCHAR(50) AS gre_ref,
    (r_cod || '-' || r_serie || '-' || r_numero || '-' || elemento)::varchar as comprobante_key,
    cdr_pendiente,
    elemento
  `;*/
  const columnas = `
    CAST(r_fecemi AS VARCHAR(50)) AS r_fecemi,
    CAST(r_fecvcto AS VARCHAR(50)) AS r_fecvcto,
    r_cod,
    r_serie,
    r_numero,
    (COALESCE(r_cod_ref, r_cod) || '-' ||
      COALESCE(r_serie_ref, r_serie) || '-' ||
      COALESCE(r_numero_ref, r_numero))::VARCHAR(50) AS comprobante,
    r_id_doc,
    r_documento_id,
    r_razon_social,

    -- Afecta, IGV, Exonerado, etc.
    CASE WHEN r_cod_ref = '07' THEN r_base001 * -1 ELSE r_base001 END AS export,
    CASE WHEN r_cod_ref = '07' THEN r_base002 * -1 ELSE r_base002 END AS base,
    CASE WHEN r_cod_ref = '07' THEN r_igv002 * -1 ELSE r_igv002 END AS igv,
    CASE WHEN r_cod_ref = '07' THEN r_base003 * -1 ELSE r_base003 END AS exonera,
    CASE WHEN r_cod_ref = '07' THEN r_base004 * -1 ELSE r_base004 END AS inafecta,
    CASE WHEN r_cod_ref = '07' THEN r_monto_icbp * -1 ELSE r_monto_icbp END AS r_monto_icbp,
    CASE WHEN r_cod_ref = '07' THEN r_monto_otros * -1 ELSE r_monto_otros END AS r_monto_otros,
    CASE WHEN r_cod = '07' OR r_cod_ref = '07' THEN -ABS(r_monto_total) ELSE r_monto_total END AS r_monto_total,

    r_moneda,
    r_tc,
    CAST(r_fecemi_ref AS VARCHAR(50)) AS r_fecemi_ref,
    r_cod_ref,
    r_serie_ref,
    r_numero_ref,
    glosa,
    r_vfirmado,
    cdr_descripcion,
    cdr_nivel,
    numero_rdi,
    
    (CASE 
        WHEN r_cod_ref IS NULL THEN null::varchar
        ELSE (r_cod || '-' || r_serie || '-' || r_numero)::varchar
    END) AS comprobante_ref,

    efectivo,
    forma_pago2,
    efectivo2,
    gre_vfirmado,
    (gre_cod || '-' ||
      gre_serie || '-' ||
      gre_numero)::VARCHAR(50) AS gre_ref,

    ctrl_crea_us,
    ctrl_crea,

    registrado,

    (r_cod || '-' || r_serie || '-' || r_numero || '-' || elemento)::varchar as comprobante_key,
    cdr_pendiente,
    elemento
  `;

  let query = `
    SELECT ${columnas}
    FROM mve_venta
    WHERE periodo = $1
      AND id_usuario = $2
      AND documento_id = $3
      AND r_cod <> 'NP'
  `;

  const params = [periodo, id_anfitrion, documento_id];

  if (fechaFiltro) {
    query += " AND r_fecemi = $4";
    params.push(fechaFiltro);
  }

  // Un solo agregado para las ventas filtradas. Los precios y el detalle completo
  // se consultan al abrir el modal; el listado solo recibe dos items y texto buscable.
  query = `WITH ventas AS (${query}), items AS (
    SELECT d.r_cod, d.r_serie, d.r_numero, d.elemento, d.item,
      d.id_producto, d.descripcion, d.cantidad,
      ROW_NUMBER() OVER (
        PARTITION BY d.r_cod, d.r_serie, d.r_numero, d.elemento ORDER BY d.item
      ) AS posicion
    FROM mve_ventadet d
    WHERE d.periodo = $1 AND d.id_usuario = $2 AND d.documento_id = $3
      AND EXISTS (
        SELECT 1 FROM ventas v WHERE v.r_cod = d.r_cod AND v.r_serie = d.r_serie
          AND v.r_numero = d.r_numero AND v.elemento = d.elemento
      )
  ), resumen AS (
    SELECT r_cod, r_serie, r_numero, elemento, COUNT(*)::integer AS detalle_cantidad,
      JSONB_AGG(JSONB_BUILD_OBJECT('descripcion', descripcion, 'cantidad', cantidad)
        ORDER BY item) FILTER (WHERE posicion <= 2) AS detalle_resumen,
      STRING_AGG(CONCAT_WS(' ', id_producto, descripcion), ' ' ORDER BY item) AS detalle_busqueda
    FROM items GROUP BY r_cod, r_serie, r_numero, elemento
  )
  SELECT v.*, COALESCE(r.detalle_cantidad, 0) AS detalle_cantidad,
    COALESCE(r.detalle_resumen, '[]'::jsonb) AS detalle_resumen,
    COALESCE(r.detalle_busqueda, '') AS detalle_busqueda
  FROM ventas v LEFT JOIN resumen r USING (r_cod, r_serie, r_numero, elemento)
  ORDER BY v.r_fecemi DESC, v.r_cod, v.r_serie, v.r_numero DESC`;

  try {
    const { rows } = await pool.query(query, params);
    res.json(rows);
  } catch (error) {
    console.error("Error en obtenerRegistroTodos:", error.message);
    next(error);
  }
};

const obtenerRegistro = async (req,res,next)=> {
    try {
        const {periodo,id_anfitrion,documento_id,cod,serie,num,elem} = req.params;
        let strSQL ;
        
        strSQL = "SELECT mve_venta.* ";
        strSQL += " ,cast(mve_venta.r_fecemi as varchar)::varchar(50) as fecemi";
        strSQL += " ,cast(mve_venta.r_fecvcto as varchar)::varchar(50) as fecvcto";
        strSQL += " ,cast(mve_venta.r_fecemi_ref as varchar)::varchar(50) as fecemi_ref";
        strSQL += " ,mad_usuariocontabilidad.razon_social"; //dato para impresion
        strSQL += " ,mad_usuariocontabilidad.direccion";    //dato para impresion
        strSQL += " FROM";
        strSQL += " mve_venta LEFT JOIN mad_usuariocontabilidad";
        strSQL += " ON (mve_venta.id_usuario = mad_usuariocontabilidad.id_usuario and";
        strSQL += "     mve_venta.documento_id = mad_usuariocontabilidad.documento_id and";
        strSQL += "     'ADMIN' = mad_usuariocontabilidad.tipo)";
        strSQL += " WHERE mve_venta.periodo = $1";
        strSQL += " AND mve_venta.id_usuario = $2";
        strSQL += " AND mve_venta.documento_id = $3";
        strSQL += " AND mve_venta.r_cod = $4";
        strSQL += " AND mve_venta.r_serie = $5";
        strSQL += " AND mve_venta.r_numero = $6";
        strSQL += " AND mve_venta.elemento = $7";
        //console.log(strSQL);

        const result = await pool.query(strSQL,[periodo,id_anfitrion,documento_id,cod,serie,num,elem]);

        if (result.rows.length === 0)
            return res.status(404).json({
                message:"Registro no encontrado"
            });

        res.json(result.rows[0]);
    } catch (error) {
        console.log(error.message);
    }
};

const crearRegistro = async (req,res,next)=> {
    let strSQL;
    const { //datos cabecera
        id_anfitrion,   //01
        documento_id,   //02
        periodo,        //03
        r_cod,          //04
        r_serie,        //05
        //r_numero,       //generado
        fecemi,         //06
        fecvcto,        //07

        glosa,          //08
        debe,           //09
        haber,          //10
        debe_me,        //11
        haber_me,       //12
        //ctrl_crea,    // timestamp generado
        ctrl_crea_us,   //13
        r_id_doc,       //14
        r_documento_id, //15
        r_razon_social, //16

        r_cod_ref,      //17
        r_serie_ref,    //18
        r_numero_ref,   //19
        fecemi_ref,   //20
        
        r_base001,      //21
        r_base002,      //22
        r_base003,      //23
        r_base004,      //24
        r_igv002,       //25

        r_monto_icbp,   //26
        r_monto_otros,  //27
        r_monto_total,  //28
        r_moneda,       //29
        r_tc,           //30
        
    } = req.body;

    //cuando llega con dd/mm/yyyy o dd-mm-yyyy hay que invertir el orden, sino sale invalido
    /*
    let datePieces = comprobante_original_fecemi.split("/");
    const fechaArmada = new Date(datePieces[2],datePieces[1],datePieces[0]); //ok con hora 00:00:00
    sSerie = (fechaArmada.getMonth()+1).toString(); // ok, se aumenta +1, por pinche regla js
    sSerie = sSerie.padStart(2,'0');
    */
    //cuidado con edicion manual de la fecha, se registra al reves, pero en caso de click va normal
    //let datePieces = comprobante_original_fecemi.split("-");
    //const fechaArmada = new Date(datePieces[0],datePieces[1],datePieces[2]); //ok con hora 00:00:00

    strSQL = "INSERT INTO mve_venta";
    strSQL +=  " (";
    strSQL += "  id_usuario";   //01
    strSQL += " ,documento_id"; //02
    strSQL += " ,periodo";      //03
    strSQL += " ,r_cod";        //04
    strSQL += " ,r_serie";      //05
    strSQL += " ,r_numero";     //generado *
    strSQL += " ,elemento";     //generado *
    strSQL += " ,r_fecemi";     //06
    strSQL += " ,r_fecvcto";    //07

    strSQL += " ,glosa";        //08
    strSQL += " ,debe";         //09
    strSQL += " ,haber";        //10
    strSQL += " ,debe_me";      //11
    strSQL += " ,haber_me";     //12

    strSQL += " ,ctrl_crea";    //generado *
    strSQL += " ,ctrl_crea_us"; //13
    strSQL += " ,r_id_doc";     //14
    strSQL += " ,r_documento_id";   //15
    strSQL += " ,r_razon_social";   //16

    strSQL += " ,r_cod_ref";    //17
    strSQL += " ,r_serie_ref";  //18
    strSQL += " ,r_numero_ref"; //19
    strSQL += " ,r_fecemi_ref"; //20
    
    strSQL += " ,r_base001";    //21
    strSQL += " ,r_base002";    //22
    strSQL += " ,r_base003";    //23
    strSQL += " ,r_base004";    //24

    strSQL += " ,r_igv002";     //25
    
    strSQL += " ,r_monto_icbp";  //26
    strSQL += " ,r_monto_otros"; //27
    strSQL += " ,r_monto_total"; //28
    strSQL += " ,r_moneda";      //29
    strSQL += " ,r_tc";          //30

    strSQL += " )";
    strSQL += " VALUES";
    strSQL += " (";
    strSQL += "  $1";
    strSQL += " ,$2";
    strSQL += " ,$3";

    if (r_cod != '07' && r_cod != '08'){
        //Fact,Bol,Pedidos,etc
        strSQL += " ,$4";
        strSQL += " ,$5";
        strSQL += " ,(select * from fct_genera_venta($1,$2,$3,$4,$5))"; //elementos pkey ... body
        strSQL += " ,1"; //elemento 1
    }
    else{
        //Solo NC,ND, ref para mantener pkey comprobante original
        strSQL += " ,$17";
        strSQL += " ,$18";
        strSQL += " ,$19";
        strSQL += " ,(select * from fct_genera_venta_elem($1,$2,$3,$17,$18,$19))"; //elementos ref_ ... body
    }
    //elemento depende del tipo comprobante
    //elemento = 1  <> '07' && '08'
    //caso contrario 
    //elemento = generarElemento()
    
    strSQL += " ,$6";
    strSQL += " ,$7";
    strSQL += " ,$8"; //glosa
    strSQL += " ,$9";
    strSQL += " ,$10";
    strSQL += " ,$11";
    strSQL += " ,$12";
    strSQL += " ,CURRENT_TIMESTAMP"; //ctrl_crea
    strSQL += " ,$13";
    strSQL += " ,$14"; 
    strSQL += " ,$15";
    strSQL += " ,$16";
    strSQL += " ,$17";
    strSQL += " ,$18";
    strSQL += " ,$19";
    strSQL += " ,$20";
    strSQL += " ,$21";
    strSQL += " ,$22";
    strSQL += " ,$23";
    strSQL += " ,$24";
    strSQL += " ,$25";
    strSQL += " ,$26";
    strSQL += " ,$27";
    strSQL += " ,$28";
    strSQL += " ,$29";
    strSQL += " ,$30";
    strSQL += " ) RETURNING *";

    try {
        //console.log(strSQL);
        const parametros = [   
            id_anfitrion,   //01
            documento_id,   //02
            periodo,        //03
            r_cod,          //04
            r_serie,        //05
            devuelveCadenaNull(fecemi),        //06
            devuelveCadenaNull(fecvcto),       //07

            devuelveCadenaNull(glosa),          //08
            devuelveNumero(debe),               //09
            devuelveNumero(haber),              //10
            devuelveNumero(debe_me),            //11
            devuelveNumero(haber_me),           //12

            ctrl_crea_us,    //13
            devuelveCadenaNull(r_id_doc),       //14
            devuelveCadenaNull(r_documento_id), //15
            devuelveCadenaNull(r_razon_social), //16

            devuelveCadenaNull(r_cod_ref),      //17
            devuelveCadenaNull(r_serie_ref),    //18
            devuelveCadenaNull(r_numero_ref),   //19
            devuelveCadenaNull(fecemi_ref),     //20
            
            devuelveCadenaNull(r_base001),      //21
            devuelveCadenaNull(r_base002),      //22
            devuelveCadenaNull(r_base003),      //23
            devuelveCadenaNull(r_base004),      //24
            devuelveCadenaNull(r_igv002),       //25
            
            devuelveCadenaNull(r_monto_icbp),    //26
            devuelveCadenaNull(r_monto_otros),   //27
            devuelveCadenaNull(r_monto_total),   //28
            devuelveCadenaNull(r_moneda),        //29
            devuelveCadenaNull(r_tc),            //30

        ];
        //console.log(parametros);
        const result = await pool.query(strSQL, parametros);
        res.json(result.rows[0]);
    }catch(error){
        //res.json({error:error.message});
        next(error)
    }
};

const generarRegistro = async (req,res,next)=> {
    const { id_anfitrion, documento_id, periodo, id_invitado, fecha } = req.body;

    try {
      // Ejecutar la función fve_crear_pedido en PostgreSQL
      const result = await pool.query(
        `SELECT r_numero, r_fecemi, r_monto_total 
         FROM fve_crear_pedido($1, $2, $3, $4, $5)`,
        [id_anfitrion, documento_id, periodo, id_invitado, fecha]
      );
      
      // Si la función devolvió resultados, enviarlos al frontend
      if (result.rows.length > 0) {
        res.status(200).json({
          success: true,
          ... result.rows[0], // Devolver el primer (y único) resultado
        });
      } else {
        res.status(404).json({
          success: false,
          message: 'No se encontraron resultados o no se pudo crear el pedido.',
        });
      }
    } catch (error) {
      console.error('Error al ejecutar la función fve_crear_pedido:', error);
      res.status(500).json({
        success: false,
        message: 'Error interno del servidor.',
      });
    }

};

/*const generarComprobante = async (req, res, next) => {
  //Aumentar r_serie_emitir junto a r_cod_emitir, valor nuevo para func psql
  const {
    id_anfitrion,        //01
    documento_id,        //02
    periodo,             //03
    id_invitado,         //04
    fecha,               //05
    r_cod,               //06
    r_serie,             //07
    r_numero,            //08
    r_cod_emitir,        //09
    r_id_doc,            //10
    r_documento_id,      //11
    r_razon_social,      //12
    r_direccion,         //13
    
    r_cod_ref,           //14 (solo para notas)
    r_serie_ref,         //15
    r_numero_ref,        //16
    r_idmotivo_ref,      //17

    //New 
    r_moneda,             //18
    r_forma_pago_id,      //19
    dias_credito,         //20

    // 🆕 Nuevos campos de cobranza
    efectivo,          //21
    vuelto,            //22
    forma_pago2,       //23
    efectivo2,          //24
  } = req.body;

  try {
    let result;

    if (r_cod_emitir !== '07' && r_cod_emitir !== '08') {
      // Venta regular (boleta o factura)
      result = await pool.query(
        `SELECT r_cod, r_serie, r_numero, elemento, r_fecemi, r_monto_total 
         FROM fve_crear_comprobante(
           $1, $2, $3, $4, $5, $6, $7, $8, $9, 
           $10, $11, $12, $13,
           $14, $15, $16, $17, 
           $18, $19, $20
         )`,
        [
          id_anfitrion, documento_id, periodo, id_invitado, fecha,
          r_cod, r_serie, r_numero, r_cod_emitir,
          r_id_doc, r_documento_id, r_razon_social, r_direccion,
          efectivo, vuelto, forma_pago2, efectivo2,
          r_moneda, r_forma_pago_id, dias_credito
        ]
      );
    } else {
      // Nota de crédito o débito (sin cambios aún)
      result = await pool.query(
        `SELECT r_cod, r_serie, r_numero, elemento, r_fecemi, r_monto_total 
         FROM fve_crear_comprobante_ref(
           $1, $2, $3, $4, $5, $6, $7, $8, $9,
           $10, $11, $12, $13, $14, $15, $16, $17,
           $18, $19, $20
         )`,
        [
          id_anfitrion, documento_id, periodo, id_invitado, fecha,
          r_cod, r_serie, r_numero, r_cod_emitir,
          r_id_doc, r_documento_id, r_razon_social, r_direccion,
          r_cod_ref, r_serie_ref, r_numero_ref, r_idmotivo_ref,
          r_moneda, r_forma_pago_id, dias_credito
        ]
      );
    }

    if (result.rows.length > 0) {
      //console.log(result.rows[0]);
      res.status(200).json({
        success: true,
        ...result.rows[0],
      });
    } else {
      res.status(404).json({
        success: false,
        message: 'No se encontraron resultados o no se pudo crear el comprobante.',
      });
    }
  } catch (error) {
    console.error('Error al ejecutar la función fve_crear_comprobante:', error);
    res.status(500).json({
      success: false,
      message: 'Error interno del servidor.',
    });
  }
};*/

const obtenerCpeOriginalComercial = async (req, res) => {
  try {
    const { periodo, id_anfitrion, documento_id, cod, serie, num } = req.params;
    const data = await consultarCpeOriginalComercial(pool, {
      periodo_original: periodo, id_anfitrion, documento_id,
      r_cod_ref: cod, r_serie_ref: serie, r_numero_ref: num,
    });
    return res.json({ success: true, data });
  } catch (error) {
    return res.status(error.status || 500).json({ success: false,
      message: error.status ? error.message : 'No se pudo verificar el CPE original.' });
  }
};

const generarComprobante = async (req, res, next) => {

  const {
    id_anfitrion,        //01
    documento_id,        //02
    periodo,             //03
    id_invitado,         //04
    fecha,               //05
    r_cod,               //06
    r_serie,             //07
    r_numero,            //08
    r_cod_emitir,        //09
    r_serie_emitir,      //10  <-- NUEVO
    r_id_doc,            //11
    r_documento_id,      //12
    r_razon_social,      //13
    r_direccion,         //14

    r_cod_ref,           //15 (solo para notas)
    r_serie_ref,         //16
    r_numero_ref,        //17
    r_idmotivo_ref,      //18

    // New
    r_moneda,            //19
    r_forma_pago_id,     //20
    dias_credito,        //21

    // Cobranza
    efectivo,            //22
    vuelto,              //23
    forma_pago2,         //24
    efectivo2,           //25
    registrar_habitual,

  } = req.body;

  try {

    let result;

    if (r_cod_emitir !== '07' && r_cod_emitir !== '08') {
      // Venta regular (boleta o factura)
      result = await pool.query(
        `SELECT r_cod, r_serie, r_numero, elemento, r_fecemi, r_monto_total
         FROM fve_crear_comprobante(
           $1, $2, $3, $4, $5,
           $6, $7, $8, $9, $10,
           $11, $12, $13, $14,
           $15, $16, $17, $18,
           $19, $20, $21
         )`,
        [
          id_anfitrion,
          documento_id,
          periodo,
          id_invitado,
          fecha,

          r_cod,
          r_serie,
          r_numero,
          r_cod_emitir,
          r_serie_emitir,      // <-- NUEVO

          r_id_doc,
          r_documento_id,
          r_razon_social,
          r_direccion,

          efectivo,
          vuelto,
          forma_pago2,
          efectivo2,

          r_moneda,
          r_forma_pago_id,
          dias_credito
        ]
      );

    } else {
      // SOLO comercial: validar el original en su particion antes de emitir.
      await consultarCpeOriginalComercial(pool, {
        periodo_original: req.body.periodo_original, id_anfitrion, documento_id,
        r_cod_ref, r_serie_ref, r_numero_ref,
      });
      result = await pool.query(
        `SELECT r_cod, r_serie, r_numero, elemento, r_fecemi, r_monto_total
         FROM fve_crear_comprobante_ref(
           $1, $2, $3, $4, $5,
           $6, $7, $8, $9,
           $10, $11, $12, $13,
           $14, $15, $16, $17,
           $18, $19, $20, $21::varchar
         )`,
        [
          id_anfitrion,
          documento_id,
          periodo,
          id_invitado,
          fecha,

          r_cod,
          r_serie,
          r_numero,
          r_cod_emitir,

          r_id_doc,
          r_documento_id,
          r_razon_social,
          r_direccion,

          r_cod_ref,
          r_serie_ref,
          r_numero_ref,
          r_idmotivo_ref,

          r_moneda,
          r_forma_pago_id,
          dias_credito,
          req.body.periodo_original
        ]
      );

    }

    if (result.rows.length > 0) {
      let habitual = { intentado: false, creado: false };

      try {
        habitual = await registrarCorrentistaHabitualSiCorresponde({
          registrar_habitual,
          r_cod_emitir,
          id_anfitrion,
          documento_id,
          r_documento_id,
          r_razon_social,
          r_id_doc,
          r_direccion
        });
      } catch (habitualError) {
        console.error('Error registrando cliente habitual desde venta:', habitualError);
        habitual = { intentado: true, creado: false, error: true };
      }

      res.status(200).json({
        success: true,
        habitual,
        ...result.rows[0],
      });
    } else {
      res.status(404).json({
        success: false,
        message: 'No se encontraron resultados o no se pudo crear el comprobante.',
      });
    }

  } catch (error) {
    console.error('Error al ejecutar la función fve_crear_comprobante:', error);
    res.status(error.status || (error.code === 'P0001' || error.code === 'P0002' ? 422 : 500)).json({
      success: false,
      message: error.status || error.code === 'P0001' || error.code === 'P0002'
        ? error.message : 'No se pudo emitir el comprobante. Verifique la configuracion del servidor.',
    });
  }
};

const clonarRegistro = async (req,res,next)=> {
  //Clonamos cualquier registro(Bol,Fact,NotaVenta) y lo convertimos a Nota en Proceso
  //Luego se habilida Emitir en otro comprobante (Aprovechamos disponibilidad para notas credito)
  const { id_anfitrion, documento_id, periodo, id_invitado, fecha, r_cod, r_serie, r_numero } = req.body;

  try {
    // Ejecutar la función fve_crear_pedido en PostgreSQL
    const result = await pool.query(
      `SELECT r_numero, r_fecemi, r_monto_total 
       FROM fve_clonar_pedido($1, $2, $3, $4, $5, $6, $7, $8)`,
      [id_anfitrion, documento_id, periodo, id_invitado, fecha, r_cod, r_serie, r_numero]
    );
    
    // Si la función devolvió resultados, enviarlos al frontend
    if (result.rows.length > 0) {
      res.status(200).json({
        success: true,
        ... result.rows[0], // Devolver el primer (y único) resultado
      });
    } else {
      res.status(404).json({
        success: false,
        message: 'No se encontraron resultados o no se pudo clonar el pedido.',
      });
    }
  } catch (error) {
    console.error('Error al ejecutar la función fve_clonar_pedido:', error);
    res.status(500).json({
      success: false,
      message: 'Error interno del servidor.',
    });
  }

};

const eliminarRegistro = async (req,res,next)=> {
  //Clonamos cualquier registro(Bol,Fact,NotaVenta) y lo convertimos a Nota en Proceso
  //Luego se habilida Emitir en otro comprobante (Aprovechamos disponibilidad para notas credito)
  const { periodo, id_anfitrion, documento_id, r_cod, r_serie, r_numero, elemento } = req.body;

  try {
    console.log([periodo, id_anfitrion, documento_id, r_cod, r_serie, r_numero, elemento]);
    // Ejecutar la función fve_crear_pedido en PostgreSQL
    const result = await pool.query(
      `SELECT fve_eliminar_venta($1, $2, $3, $4, $5, $6, $7)::boolean AS success`,
      [periodo, id_anfitrion, documento_id, r_cod, r_serie, r_numero, elemento]
    );

    //console.log('result.rowCount: ',result.rows[0]);
    //console.log('result.rows[0].success: ',result.rows[0].success);

    if (!result.rows[0].success) {
        return res.status(200).json({
            success:false,
            message:"Venta no encontrada"
        });
    }else{
        return res.status(200).json({
          success:true,
          message:"Venta eliminada"
      });
    }

  } catch (error) {
        return res.status(500).json({
          success:false,
          message:"Error interno en servidor (xpertcont revisar back-db)"
      });
  }

};

const eliminarRegistroItem = async (req,res,next)=> {
    try {
        const {periodo,id_anfitrion,documento_id,cod,serie,num,elem,item} = req.params;
        var strSQL;
        var result;
        
        //eliminar un item determinado
        strSQL = "DELETE FROM mve_ventadet ";
        strSQL += " WHERE periodo = $1";
        strSQL += " AND id_usuario = $2";
        strSQL += " AND documento_id = $3";
        strSQL += " AND r_cod = $4";
        strSQL += " AND r_serie = $5";
        strSQL += " AND r_numero = $6";
        strSQL += " AND elemento = $7";
        strSQL += " AND item = $8";

        //console.log(strSQL);
        result = await pool.query(strSQL,[periodo,id_anfitrion,documento_id,cod,serie,num,elem,item]);

        if (result.rowCount === 0)
            return res.status(404).json({
                message:"Item no encontrado"
            });

        return res.sendStatus(204);
    } catch (error) {
        console.log(error.message);
    }
};


const eliminarRegistroMasivo = async (req,res,next)=> {
    try {
        const {periodo,id_anfitrion,documento_id,cod} = req.params;
        var strSQL;
        var result;
        var result2;
        
        //primero eliminar todos detalles
        strSQL = "DELETE FROM mve_ventadet ";
        strSQL += " WHERE periodo = $1";
        strSQL += " AND id_usuario = $2";
        strSQL += " AND documento_id = $3";
        strSQL += " AND r_cod = $4";

        //console.log(strSQL);
        //console.log([periodo,id_anfitrion,documento_id]);
        result = await pool.query(strSQL,[periodo,id_anfitrion,documento_id,cod]);

        //luego eliminar cabecera
        strSQL = "DELETE FROM mve_venta ";
        strSQL += " WHERE periodo = $1";
        strSQL += " AND id_usuario = $2";
        strSQL += " AND documento_id = $3";
        strSQL += " AND r_cod = $4";

        //console.log(strSQL);
        //console.log([id_anfitrion,documento_id,periodo,id_libro,num_asiento]);
        result2 = await pool.query(strSQL,[periodo,id_anfitrion,documento_id,cod]);
        if (result2.rowCount === 0)
            return res.status(404).json({
                message:"Venta no encontrado"
            });

        return res.sendStatus(204);
    } catch (error) {
        console.log(error.message);
    }

};

const actualizarRegistro = async (req,res,next)=> {
    try {
        const { 
          periodo,        //01
          id_anfitrion,   //02
          documento_id,   //03    
          r_cod,          //04
          r_serie,        //05
          r_numero,       //06
          elemento,     //07 new
          
          id_invitado,        //08
          fecha,              //09
          r_id_doc,           //10
          r_documento_id,     //11
          r_razon_social,     //12
          r_direccion,        //13
          efectivo,
          forma_pago2,
          efectivo2

        } = req.body;
        //faltan mas parametros de razon social ruc y direccion
    
        let strSQL;
        let result;
        const parametrosdet = [   
          //Seccion parametros
          periodo,            //01
          id_anfitrion,       //02
          documento_id,       //03
          r_cod,              //04
          r_serie,            //05
          r_numero,           //06
          elemento,           //07 new

          devuelveCadenaNull(fecha)  //08
      ];

        const parametros = [   
            //Seccion parametros
            periodo,            //01
            id_anfitrion,       //02
            documento_id,       //03
            r_cod,              //04
            r_serie,            //05
            r_numero,           //06
            elemento,           //07 new

            devuelveCadenaNull(fecha),          //08
            devuelveCadenaNull(r_id_doc),       //09
            devuelveCadenaNull(r_documento_id), //10
            devuelveCadenaNull(r_razon_social), //11
            devuelveCadenaNull(r_direccion),    //12
            id_invitado,                        //13
            
            efectivo,                           //14 New
            forma_pago2,                        //15 New
            efectivo2                           //16 New
        ];
        strSQL = "UPDATE mve_ventadet SET ";
        strSQL += " r_fecemi = $8";
        strSQL += " WHERE periodo = $1";
        strSQL += " AND id_usuario = $2";
        strSQL += " AND documento_id = $3";
        strSQL += " AND r_cod = $4";
        strSQL += " AND r_serie = $5";
        strSQL += " AND r_numero = $6";
        strSQL += " AND elemento = $7";
        result = await pool.query(strSQL,parametrosdet);

        strSQL = "UPDATE mve_venta SET ";
        strSQL += "  r_fecemi = $8";
        strSQL += " ,r_id_doc = $9";
        strSQL += " ,r_documento_id = $10";
        strSQL += " ,r_razon_social = $11";
        strSQL += " ,r_direccion = $12";
        strSQL += " ,ctrl_mod_us = $13";
        strSQL += " ,ctrl_mod = CURRENT_TIMESTAMP";
        //incrementamos campos de pago
        strSQL += " ,efectivo = $14";
        strSQL += " ,forma_pago2 = $15";
        strSQL += " ,efectivo2 = $16";

        strSQL += " WHERE periodo = $1";
        strSQL += " AND id_usuario = $2";
        strSQL += " AND documento_id = $3";
        strSQL += " AND r_cod = $4";
        strSQL += " AND r_serie = $5";
        strSQL += " AND r_numero = $6";
        strSQL += " AND elemento = $7";
        strSQL += " RETURNING *";
        result = await pool.query(strSQL,parametros);

      // Si la función devolvió resultados, enviarlos al frontend
      if (result.rows.length > 0) {
        res.status(200).json({
          success: true,
          ... result.rows[0], // Devolver el primer (y único) resultado
        });
      } else {
        res.status(404).json({
          success: false,
          message: 'No se encontraron resultados o no se pudo crear el pedido.',
        });
      }
    } catch (error) {
        console.log(error.message);
        res.status(500).json({
          success: false,
          message: error.message,
        });
    }
};

const anularRegistro = async (req,res,next)=> {
    try {
        const {periodo,id_anfitrion,documento_id,cod,serie,num,elem} = req.params;
        var strSQL;
        var result;
        var result2;

        strSQL = "UPDATE mve_ventadet SET registrado = 0";
        strSQL += " WHERE periodo = $1";
        strSQL += " AND id_usuario = $2";
        strSQL += " AND documento_id = $3";
        strSQL += " AND r_cod = $4";
        strSQL += " AND r_serie = $5";
        strSQL += " AND r_numero = $6";
        strSQL += " AND elemento = $7";
        result = await pool.query(strSQL,[periodo,id_anfitrion,documento_id,cod,serie,num,elem]);

        strSQL = "UPDATE mve_venta SET registrado = 0";
        strSQL += " WHERE periodo = $1";
        strSQL += " AND id_usuario = $2";
        strSQL += " AND documento_id = $3";
        strSQL += " AND r_cod = $4";
        strSQL += " AND r_serie = $5";
        strSQL += " AND r_numero = $6";
        strSQL += " AND elemento = $7";
        result2 = await pool.query(strSQL,[periodo,id_anfitrion,documento_id,cod,serie,num,elem]);

        return res.sendStatus(204);
    } catch (error) {
        console.log(error.message);
    }
};

const generaJsonPrevioCPE = async( p_periodo,
                            p_id_usuario,
                            p_documento_id,
                            p_r_cod,
                            p_r_serie,
                            p_r_numero,
                            p_elemento) => {
        // 1. Lectura de datos de la tabla mad_usuario_contabilidad
        const datosQuery = await pool.query(
          `
          SELECT * FROM mad_usuariocontabilidad
          WHERE id_usuario = $1 AND documento_id = $2 AND tipo = 'ADMIN'
          `,
          [p_id_usuario, p_documento_id]
        );
        const datos = datosQuery.rows[0];
        if (!datos) {
          return "CONTABILIDAD NO ENCONTRADA";
          //return res.status(404).json({ error: "Datos de usuario no encontrados" });
        }
    
        // 2. Lectura de datos de la tabla mve_venta
        const ventaQuery = await pool.query(
          `
          SELECT * FROM mve_venta
          WHERE periodo = $1 AND id_usuario = $2 AND documento_id = $3
            AND r_cod = $4 AND r_serie = $5 AND r_numero = $6 AND elemento = $7
          `,
          [p_periodo, p_id_usuario, p_documento_id, p_r_cod, p_r_serie, p_r_numero, p_elemento]
        );
        const venta = ventaQuery.rows[0];
        if (!venta) {
          return "VENTA NO ENCONTRADA";
          //return res.status(404).json({ error: "Datos de venta no encontrados" });
        }
    
        // 3. Lectura de datos de la tabla mve_ventadet
        const ventadetQuery = await pool.query(
          `
          SELECT * FROM mve_ventadet
          WHERE periodo = $1 AND id_usuario = $2 AND documento_id = $3
            AND r_cod = $4 AND r_serie = $5 AND r_numero = $6 AND elemento = $7
          `,
          [p_periodo, p_id_usuario, p_documento_id, p_r_cod, p_r_serie, p_r_numero, p_elemento]
        );
        const ventadet = ventadetQuery.rows;
    
        // 4. Construir el JSON
        const jsonPayload = {
          empresa: {
            token:datos.token_factintegral,
            ruc: datos.documento_id,
            razon_social: datos.razon_social,
            nombre_comercial: datos.razon_social,
            domicilio_fiscal: datos.direccion,
            ubigeo: datos.ubigeo,
            distrito: datos.distrito,
            provincia: datos.provincia,
            departamento: datos.departamento,
            modo: "1", //0: prueba  1:produccion
            usu_secundario_produccion_user: datos.secund_user,
            usu_secundario_produccion_password: datos.secund_pwd,
          },
          cliente: {
            razon_social_nombres: venta.r_razon_social,
            numero_documento: venta.r_documento_id,
            codigo_tipo_entidad: venta.r_id_doc,
            cliente_direccion: venta.r_direccion,
          },
          venta: {
            serie: (venta.r_serie_ref==null)? venta.r_serie:venta.r_serie_ref,      //new mod
            numero: (venta.r_numero_ref==null)? venta.r_numero:venta.r_numero_ref,  //new mod
            
            fecha_emision: obtenerFechaEmisionComercial(venta),
            hora_emision: venta.ctrl_crea.toISOString().split("T")[1].split(".")[0],
            
            fecha_vencimiento: "",
            moneda_id: "1",     //hardcode temporal
            forma_pago_id: "1", //hardcode temporal
            total_gravada: venta.r_base002,
            total_igv: venta.r_igv002,
            total_exonerada: "",
            total_inafecta: "",
            nota: venta.glosa || "",
            tipo_documento_codigo: (venta.r_cod_ref==null)? venta.r_cod:venta.r_cod_ref, //new mod
            
            relacionado_serie:(venta.r_serie_ref==null)? '':venta.r_serie,      //new mod
            relacionado_numero:(venta.r_numero_ref==null)? '':venta.r_numero,   //new mod
            relacionado_tipo_documento:(venta.r_cod_ref==null)? '':venta.r_cod, //new mod
            relacionado_motivo_codigo:"01" //anulacion hardcodeado temporal
                
          },
          items: ventadet.map((item) => ({
            producto: item.descripcion,
            cantidad: item.cantidad,
            precio_base: item.monto_base,
            codigo_sunat: "-",
            codigo_producto: item.id_producto,
            codigo_unidad: item.cont_und,
            tipo_igv_codigo: "10",
          })),
        };

        const jsonString = JSON.stringify(jsonPayload, null, 2); // Genera un JSON válido
        return (jsonString);

};
const generarCPE = async (req,res,next)=> {
    const {
        p_periodo,
        p_id_usuario,
        p_documento_id,
        p_r_cod,
        p_r_serie,
        p_r_numero,
        p_elemento,
      } = req.body;
      
      try {

        const jsonString = generaJsonPrevioCPE(p_periodo,
                                        p_id_usuario,
                                        p_documento_id,
                                        p_r_cod,
                                        p_r_serie,
                                        p_r_numero,
                                        p_elemento);


        // 5. Enviar JSON a la API de terceros con fetch
        //Harcode necesario, API 01
        // Usamos replace con una expresión regular para encontrar 'API_SUNAT' y reemplazarlo
        let strUrlApi = "https://facturaciondirecta.com/customers/API_SUNAT/post.php";
        strUrlApi = strUrlApi.replace("API_SUNAT", `API_SUNAT_T_${datos.documento_id}`);
        
        const apiResponse = await fetch(strUrlApi, {
          method: "POST",
          //body: JSON.stringify(jsonString),
          body: jsonString,
          headers: {
                "Content-Type":"application/json"
          }
          /*headers: {
            "Content-Type":"application/json",
            'Authorization': `Bearer ${datos.token_factintegral}`
          }*/
        });
        
        const responseData = await apiResponse.json();
        console.log("respuesta generada: ",responseData); //agregamos

        if (apiResponse.ok) {
          // 6. Extraer datos de la respuesta y retornar
          const {
            respuesta_sunat_descripcion,
            ruta_xml,
            ruta_cdr,
            ruta_pdf,
            codigo_hash,
          } = responseData.data;
        
          // Extraer directamente el valor del segundo elemento del objeto `codigo_hash`
          console.log('codigo_hash: ',codigo_hash);
          const valorhash = codigo_hash ? Object.values(codigo_hash)[0] : null;

                  // 2. Lectura de datos de la tabla mve_venta
          await pool.query(
            `
            UPDATE mve_venta set r_vfirmado = $8
            WHERE periodo = $1 AND id_usuario = $2 AND documento_id = $3
              AND r_cod = $4 AND r_serie = $5 AND r_numero = $6 AND elemento = $7
            `,
            [p_periodo, p_id_usuario, p_documento_id, p_r_cod, p_r_serie, p_r_numero, p_elemento, valorhash]
          );

          return res.json({
            respuesta_sunat_descripcion,
            ruta_xml,
            ruta_cdr,
            ruta_pdf,
            valorhash, // Incluye el nuevo campo en la respuesta
          });
        } else {
          return res
            .status(apiResponse.status)
            .json({ error: responseData || "Error en la API de terceros" });
        }
            
    
      } catch (error) {
        console.error("Error:", error);
        res.status(500).json({ error: "Error en el servidor me lleva" });
      }
};

//Section Power: Api propio/////////////////////////////////////////////////
const generarCPEexpertcont = async (req, res, next) => {

    const {
        p_periodo,
        p_id_usuario,
        p_documento_id,
        p_r_cod,
        p_r_serie,
        p_r_numero,
        p_elemento,
    } = req.body;

    const leerRespuestaSunat = async (apiResponse) => {
        const raw = await apiResponse.text();
        if (!raw) return {};

        try {
            return JSON.parse(raw);
        }
        catch (error) {
            return { message: raw };
        }
    };

    const normalizarErrorSunat = (responseData, fallbackMessage = "Error en la API SUNAT") => {
        const data = responseData?.error || responseData?.data || responseData || {};
        const nivel = data.nivel || "ERROR";
        const descripcion = data.respuesta_sunat_descripcion || data.mensaje || data.message || fallbackMessage;

        const tituloPorNivel = {
            RECHAZADO: "Comprobante rechazado",
            PENDIENTE: "CDR pendiente",
            ERROR: "No se pudo enviar a SUNAT"
        };

        const mensajePorNivel = {
            RECHAZADO: "SUNAT rechazo el comprobante. Revise el motivo antes de emitir otro.",
            PENDIENTE: "SUNAT recibio el comprobante, pero aun no entrega el CDR.",
            ERROR: "No pudimos procesar el comprobante con SUNAT."
        };

        return {
            success: false,
            estado: data.estado === true,
            nivel,
            codigo: data.codigo || "ERROR_SUNAT",
            titulo_usuario: data.titulo_usuario || tituloPorNivel[nivel] || tituloPorNivel.ERROR,
            mensaje_usuario: data.mensaje_usuario || mensajePorNivel[nivel] || mensajePorNivel.ERROR,
            respuesta_sunat_descripcion: descripcion,
            detalle_tecnico: data.detalle_sunat || data.detalleSunat || descripcion,
            permite_reintento: data.permite_reintento ?? data.permiteReintento ?? true,
            cdr_pendiente: data.cdr_pendiente || "0",
            consumio_correlativo: data.consumio_correlativo ?? data.consumioCorrelativo ?? false,
            ruta_xml: data.ruta_xml || "error",
            ruta_cdr: data.ruta_cdr || "error",
            ruta_pdf: data.ruta_pdf || "error",
            codigo_hash: data.codigo_hash || null
        };
    };

    try {

        //----------------------------------------------------------
        // 1. Generar JSON
        //----------------------------------------------------------
        const jsonString = await generaJsonPrevioCPEexpertcont(
            p_periodo,
            p_id_usuario,
            p_documento_id,
            p_r_cod,
            p_r_serie,
            p_r_numero,
            p_elemento
        );

        //----------------------------------------------------------
        // 2. Consumir API SUNAT
        //----------------------------------------------------------
        const strUrlApi = "https://expertcont-api-sunat.up.railway.app/cpesunat";
        const apiResponse = await fetch(strUrlApi, {
            method: "POST",
            body: jsonString,
            headers: {
                "Content-Type": "application/json"
            }
        });
        const responseData = await leerRespuestaSunat(apiResponse);

        console.log("Respuesta API SUNAT:", responseData);

        //vemos qu

        if (!apiResponse.ok) {
            return res.status(apiResponse.status).json(normalizarErrorSunat(responseData));
        }
        
        //----------------------------------------------------------
        // 3. Extraer respuesta
        //----------------------------------------------------------
        const dataSunat = responseData?.data || responseData;

        const {
            estado,
            codigo,
            nivel,
            consumioCorrelativo,
            permiteReintento,
            cdr_pendiente,
            respuesta_sunat_descripcion,
            
            ruta_xml,
            ruta_cdr,
            ruta_pdf,
            codigo_hash,
        } = dataSunat;

        const descripcionCorta = (respuesta_sunat_descripcion || "").substring(0, 100);

        //----------------------------------------------------------
        // ¿Debe anularse el comprobante?
        //----------------------------------------------------------
        
        const anularDocumento = nivel === "RECHAZADO" && consumioCorrelativo === true;
        //----------------------------------------------------------
        // 4. Actualizar BD (solo Producción)
        //----------------------------------------------------------

        const data = JSON.parse(jsonString);

        if (data.empresa.modo === "1") {
            await pool.query("BEGIN");
            try {

                //--------------------------------------------------
                // Actualizar cabecera
                //--------------------------------------------------
                await pool.query(
                    `
                    UPDATE mve_venta
                       SET
                            r_vfirmado      = COALESCE($8,r_vfirmado),
                            cdr_codigo      = $9,
                            cdr_descripcion = $10,
                            cdr_nivel       = $11,
                            cdr_pendiente   = $12,
                            registrado      = CASE
                                                  WHEN $13 THEN 0
                                                  ELSE registrado
                                               END
                     WHERE periodo      = $1
                       AND id_usuario   = $2
                       AND documento_id = $3
                       AND r_cod        = $4
                       AND r_serie      = $5
                       AND r_numero     = $6
                       AND elemento     = $7
                    `,
                    [
                        p_periodo,          //1
                        p_id_usuario,       //2
                        p_documento_id,     //3
                        p_r_cod,            //4
                        p_r_serie,          //5
                        p_r_numero,         //6
                        p_elemento,         //7
                        codigo_hash,        //8
                        codigo,             //9
                        descripcionCorta,   //10
                        nivel,              //11
                        cdr_pendiente,      //12
                        anularDocumento     //13
                    ]
                );

                //--------------------------------------------------
                // Si SUNAT rechazó definitivamente,
                // también invalidar el detalle.
                //--------------------------------------------------
                if (anularDocumento) {
                    await pool.query(
                        `
                        UPDATE mve_ventadet
                           SET registrado = 0
                         WHERE periodo      = $1
                           AND id_usuario   = $2
                           AND documento_id = $3
                           AND r_cod        = $4
                           AND r_serie      = $5
                           AND r_numero     = $6
                           AND elemento     = $7
                        `,
                        [
                            p_periodo,
                            p_id_usuario,
                            p_documento_id,
                            p_r_cod,
                            p_r_serie,
                            p_r_numero,
                            p_elemento
                        ]
                    );
                }
                await pool.query("COMMIT");
            }
            catch (e) {
                await pool.query("ROLLBACK");
                throw e;
            }
        }

        //----------------------------------------------------------
        // 5. Respuesta al Frontend
        //----------------------------------------------------------
        return res.json({
            success: estado === true,
            estado,
            codigo,
            nivel,
            consumioCorrelativo,
            consumio_correlativo: consumioCorrelativo,
            permite_reintento: permiteReintento ?? true,
            cdr_pendiente,
            titulo_usuario: nivel === "ACEPTADO" ? "Comprobante aceptado" : undefined,
            mensaje_usuario: nivel === "ACEPTADO" ? "Comprobante aceptado por SUNAT." : respuesta_sunat_descripcion,
            respuesta_sunat_descripcion,
            ruta_xml,
            ruta_cdr,
            ruta_pdf,
            codigo_hash
        });

    }
    catch (error) {

        console.log(error);
        return res.status(500).json(normalizarErrorSunat(
            { message: error.message },
            "Error interno procesando envio SUNAT"
        ));

    }

};


const generaJsonPrevioCPEexpertcont = async( p_periodo,
                            p_id_usuario,
                            p_documento_id,
                            p_r_cod,
                            p_r_serie,
                            p_r_numero,
                            p_elemento) => {
        // 1. Lectura de datos de la tabla mad_usuario_contabilidad, incluido el modo Produccion o Beta
        const datosQuery = await pool.query(
          `
          SELECT * FROM mad_usuariocontabilidad
          WHERE id_usuario = $1 AND documento_id = $2 AND tipo = 'ADMIN'
          `,
          [p_id_usuario, p_documento_id]
        );
        const datos = datosQuery.rows[0];
        if (!datos) {
          console.log("CONTABILIDAD NO ENCONTRADA");
          return "CONTABILIDAD NO ENCONTRADA";
          //return res.status(404).json({ error: "Datos de usuario no encontrados" });
        }
        
        // 2. Lectura de datos de la tabla mve_venta
        const ventaQuery = await pool.query(
          `
          SELECT * FROM mve_venta
          WHERE periodo = $1 AND id_usuario = $2 AND documento_id = $3
            AND r_cod = $4 AND r_serie = $5 AND r_numero = $6 AND elemento = $7
          `,
          [p_periodo, p_id_usuario, p_documento_id, p_r_cod, p_r_serie, p_r_numero, p_elemento]
        );
        const venta = ventaQuery.rows[0];
        if (!venta) {
          console.log("VENTA NO ENCONTRADA");
          return "VENTA NO ENCONTRADA";
          //return res.status(404).json({ error: "Datos de venta no encontrados" });
        }
    
        // 3. Lectura de datos de la tabla mve_ventadet
        const ventadetQuery = await pool.query(
          `
          SELECT * FROM mve_ventadet
          WHERE periodo = $1 AND id_usuario = $2 AND documento_id = $3
            AND r_cod = $4 AND r_serie = $5 AND r_numero = $6 AND elemento = $7
          `,
          [p_periodo, p_id_usuario, p_documento_id, p_r_cod, p_r_serie, p_r_numero, p_elemento]
        );
        const ventadet = ventadetQuery.rows;
    
        // 4. Construir el JSON, 
        //Esto va para Bearer
        //token:datos.token_factintegral,
        
        //Por seguridad datos sensibles en backend API
        //usu_secundario_produccion_user: datos.secund_user,
        //usu_secundario_produccion_password: datos.secund_pwd,

        const jsonPayload = {
          empresa: {
            ruc: datos.documento_id,
            razon_social: datos.razon_social,
            nombre_comercial: datos.razon_social,
            domicilio_fiscal: datos.direccion,
            ubigeo: datos.ubigeo,
            distrito: datos.distrito,
            provincia: datos.provincia,
            departamento: datos.departamento,
            modo: datos.modo, //NEW cuidado ...  0: prueba  1:produccion
          },
          cliente: {
            razon_social_nombres: venta.r_razon_social,
            documento_identidad: venta.r_documento_id,
            tipo_identidad: venta.r_id_doc,
            cliente_direccion: venta.r_direccion,
          },
          venta: {
            codigo: (venta.r_cod_ref==null)? venta.r_cod:venta.r_cod_ref, //new mod
            serie: (venta.r_serie_ref==null)? venta.r_serie:venta.r_serie_ref,      //new mod
            numero: (venta.r_numero_ref==null)? venta.r_numero:venta.r_numero_ref,  //new mod
            
            fecha_emision: obtenerFechaEmisionComercial(venta),
            hora_emision: venta.ctrl_crea.toISOString().split("T")[1].split(".")[0],
            
            fecha_vencimiento: venta.r_fecvcto ? 
              venta.r_fecvcto.toISOString().split("T")[0]
              : "",            
            moneda_id: venta.r_moneda,     //hardcode temporal "PEN"
            forma_pago_id: venta.r_forma_pago_id, //hardcode temporal "Contado"
            efectivo: venta.efectivo,     //datos no obligatorios (Admin)
            efectivo2: venta.efectivo2,     //datos no obligatorios (Admin)
            forma_pago2: venta.forma_pago2,     //datos no obligatorios (Admin)
            
            base_gravada: venta.r_base002,
            base_exonerada: venta.r_base003, //new
            base_inafecta: "",
            base_gratuita: venta.r_base_gratuita, //new
            total_igv: venta.r_igv002,
            vendedor:"",            
            nota: venta.glosa || "",
            
            ref_codigo:(venta.r_cod_ref==null)? '':venta.r_cod, 
            ref_serie:(venta.r_serie_ref==null)? '':venta.r_serie,     
            ref_numero:(venta.r_numero_ref==null)? '':venta.r_numero,  
            
            motivo_id: "01",                     //anulacion hardcodeado temporal
            motivo: "Anulacion de la Operacion", //anulacion hardcodeado temporal
            r_vfirmado: venta.r_vfirmado         //New para reimpresion de PDF
          },
          items: ventadet.map((item) => ({
            producto: item.descripcion,
            cantidad: item.cantidad,
            precio_base: item.monto_base,
            
            precio_neto:item.precio_neto, //Opcional en caso de redondeo, Dato comercial no tributario para tema de impresion PDF
            
            codigo_sunat: "-", //Generico abarrotes y frutos secos
            codigo_producto: item.id_producto,
            codigo_unidad: item.cont_und,
            tipo_igv_codigo: (item.tipo_igv_codigo && item.tipo_igv_codigo.toString().trim()) || "10",
            porc_igv: item.porc_igv,
          })),
        };

        const jsonString = JSON.stringify(jsonPayload, null, 2); // Genera un JSON válido
        return (jsonString);
};

// SOLO comercial: docs/comercial-ventas-totales-nc.md. No aplicar a encomiendas.
// r_cod conserva el CPE original (01/03/NP), nunca 07/08 para las notas.
// Las NC comerciales se identifican por r_cod_ref = '07'. r_fecemi_ref
// contiene la fecha de la NC: solo descuenta dentro del dia/mes consultado.
// Una fecha nula es un dato incompleto y excluye la NC, sin buscar el original.
const filtroNotasCreditoVentasSQL = `
  AND (
    COALESCE(r_cod_ref, '') <> '07'
    OR (
      ($4::date IS NOT NULL AND r_fecemi_ref = $4::date)
      OR (
        $4::date IS NULL
        AND r_fecemi_ref >= ($1 || '-01')::date
        AND r_fecemi_ref < ($1 || '-01')::date + INTERVAL '1 month'
      )
    )
  )
`;

// Mismos documentos y signo que el listado/Excel. El importe vendido es la
// base del neto; los campos de pago no sustituyen el total del comprobante.
const ventasNetasFiltradasSQL = `
  SELECT
    ctrl_crea_us,
    CASE WHEN r_cod_ref = '07' THEN -ABS(r_monto_total) ELSE r_monto_total END AS monto_venta,
    CASE WHEN r_cod_ref = '07' THEN NULL
         ELSE NULLIF(BTRIM(forma_pago2), '') END AS otro_pago,
    CASE
      -- La NC no tiene distribucion de pagos: descuenta su total del efectivo.
      WHEN r_cod_ref = '07' THEN 0
      WHEN NULLIF(BTRIM(forma_pago2), '') IS NULL THEN 0
      ELSE COALESCE(efectivo2, 0)
    END AS monto_otro_pago
  FROM mve_venta AS venta
  WHERE periodo = $1
    AND id_usuario = $2
    AND documento_id = $3
    AND r_cod <> 'NP'
    AND ($4::date IS NULL OR r_fecemi = $4::date)
    ${filtroNotasCreditoVentasSQL}
`;

const obtenerTotalVentas = async (req, res) => {
  const { periodo, id_anfitrion, id_invitado, documento_id, dia } = req.params;

  if (!periodo || !id_anfitrion || !id_invitado || !documento_id || dia === undefined) {
    return res.status(400).json({
      success: false,
      message: 'Faltan parámetros requeridos: periodo, id_anfitrion, id_invitado, documento_id o dia',
    });
  }

  // Si no es "*", formatear a YYYY-MM-DD
  const fechaFiltro = dia !== '*' ? `${periodo}-${dia}` : null;

  try {
    const query = `
      SELECT COALESCE(SUM(monto_venta), 0) AS total
      FROM (${ventasNetasFiltradasSQL}) AS ventas
    `;
    const params = [periodo, id_anfitrion, documento_id, fechaFiltro];

    // Consulta del total de ventas
    const ventaResult = await pool.query(query, params);
    const total = ventaResult.rows[0].total;

    // Determinar si es super
    let isSuper = false;

    if (String(id_anfitrion) === String(id_invitado)) {
      isSuper = true;
    } else {
      const superResult = await pool.query(
        `SELECT super FROM mad_usuario WHERE id_usuario = $1`,
        [id_invitado]
      );

      isSuper = superResult.rows.length > 0 && superResult.rows[0].super === '1';
    }

    res.status(200).json({
      success: true,
      total,
      super: isSuper,
    });
  } catch (error) {
    console.error('Error al obtener total de ventas o verificar super:', error);
    res.status(500).json({
      success: false,
      message: 'Error interno del servidor',
    });
  }
};

const obtenerTotalVentasUsuario = async (req, res) => {
  const { periodo, id_anfitrion, documento_id, dia } = req.params;

  if (!periodo || !id_anfitrion || !documento_id || dia === undefined) {
    return res.status(400).json({
      success: false,
      message: 'Faltan parámetros requeridos: periodo, id_anfitrion, id_invitado o dia',
    });
  }

  // Si no es "*", formatear a YYYY-MM-DD, si es "*", será null
  const fechaFiltro = dia !== '*' ? `${periodo}-${dia}` : null;

  try {
    const query = `
      SELECT COALESCE(SUM(monto_venta), 0) AS monto, ctrl_crea_us AS recaudacion
      FROM (${ventasNetasFiltradasSQL}) AS ventas
      GROUP BY ctrl_crea_us
      ORDER BY monto
    `;
    const params = [periodo, id_anfitrion, documento_id, fechaFiltro];
    const ventaResult = await pool.query(query, params);

    res.status(200).json({
      success: true,
      data: ventaResult.rows
    });

  } catch (error) {
    console.error('Error al obtener total de recaudación:', error);
    res.status(500).json({
      success: false,
      message: 'Error interno del servidor',
    });
  }
};

const obtenerTotalRecaudacion = async (req, res) => {
  const { periodo, id_anfitrion, documento_id, dia } = req.params;

  if (!periodo || !id_anfitrion || !documento_id || dia === undefined) {
    return res.status(400).json({
      success: false,
      message: 'Faltan parámetros requeridos: periodo, id_anfitrion, id_invitado o dia',
    });
  }

  // Si no es "*", formatear a YYYY-MM-DD, si es "*", será null
  const fechaFiltro = dia !== '*' ? `${periodo}-${dia}` : null;

  try {
    const query = `
      WITH ventas AS (${ventasNetasFiltradasSQL})
      SELECT recaudacion, SUM(monto)::numeric(14,2) AS monto
      FROM (
        SELECT 'EFECTIVO'::text AS recaudacion,
               monto_venta - monto_otro_pago AS monto
        FROM ventas
        UNION ALL
        SELECT otro_pago AS recaudacion, monto_otro_pago AS monto
        FROM ventas
        WHERE otro_pago IS NOT NULL
      ) AS pagos
      GROUP BY recaudacion
      ORDER BY recaudacion
    `;

    const params = [periodo, id_anfitrion, documento_id, fechaFiltro];

    const ventaResult = await pool.query(query, params);

    res.status(200).json({
      success: true,
      data: ventaResult.rows
    });

  } catch (error) {
    console.error('Error al obtener total de recaudación:', error);
    res.status(500).json({
      success: false,
      message: 'Error interno del servidor',
    });
  }
};

const obtenerTotalUnidades = async (req, res) => {
  const { periodo, id_anfitrion, documento_id, dia } = req.params;

  if (!periodo || !id_anfitrion || !documento_id || dia === undefined) {
    return res.status(400).json({
      success: false,
      message: 'Faltan parámetros requeridos: periodo, id_anfitrion, id_invitado o dia',
    });
  }

  // Si no es "*", formatear a YYYY-MM-DD, si es "*", será null
  const fechaFiltro = dia !== '*' ? `${periodo}-${dia}` : null;

  try {
    const query = `
      SELECT consulta.*, 
            (CASE 
              WHEN $5 = '*' THEN $1
              ELSE 'DIA: ' || $5 
            END)::varchar AS emision
      FROM (
        SELECT 
          descripcion, 
          id_producto,
          cont_und,
          sum(precio_neto)::numeric(14,2) AS precio_neto,
          sum(cantidad)::numeric(14,2) AS egreso
        FROM mve_ventadet
        WHERE periodo = $1
          AND id_usuario = $2
          AND documento_id = $3
          AND ($4::date IS NULL OR r_fecemi = $4::date)
          AND registrado = 1
        GROUP BY descripcion, 
              id_producto,
              cont_und
      ) AS consulta
      ORDER BY descripcion
    `;

    const params = [periodo, id_anfitrion, documento_id, fechaFiltro, dia];

    const ventaResult = await pool.query(query, params);

    res.status(200).json({
      success: true,
      data: ventaResult.rows
    });

  } catch (error) {
    console.error('Error al obtener total de unidades:', error);
    res.status(500).json({
      success: false,
      message: 'Error interno del servidor',
    });
  }
};

const obtenerCodigosComprobante = async (req, res) => {
  const { id_anfitrion, documento_id, id_invitado } = req.params;

  if (!id_anfitrion || !documento_id || !id_invitado) {
    return res.status(400).json({
      success: false,
      message: 'Faltan parámetros requeridos: id_anfitrion, id_invitado o id_invitado',
    });
  }

  try {
    const query = `
        SELECT r_cod FROM mad_seguridad_serie
        WHERE id_usuario = $1
        AND documento_id = $2
        AND id_invitado = $3
        GROUP BY r_cod
        ORDER BY r_cod
    `;

    const params = [id_anfitrion, documento_id, id_invitado];

    const registrosResult = await pool.query(query, params);

    res.status(200).json({
      success: true,
      data: registrosResult.rows
    });

  } catch (error) {
    console.error('Error al obtener comprobantes de series:', error);
    res.status(500).json({
      success: false,
      message: 'Error interno del servidor',
    });
  }
};

const obtenerSeriesComprobante = async (req, res) => {
  const { id_anfitrion, documento_id, id_invitado, r_cod } = req.params;

  if (!id_anfitrion || !documento_id || !id_invitado || !r_cod ) {
    return res.status(400).json({
      success: false,
      message: 'Faltan parámetros requeridos: id_anfitrion, id_invitado, id_invitado, r_cod',
    });
  }

  try {
    const query = `
        SELECT r_serie FROM mad_seguridad_serie
        WHERE id_usuario = $1
        AND documento_id = $2
        AND id_invitado = $3
        AND r_cod = $4
        GROUP BY r_serie
        ORDER BY r_serie
    `;

    const params = [id_anfitrion, documento_id, id_invitado, r_cod];

    const registrosResult = await pool.query(query, params);

    res.status(200).json({
      success: true,
      data: registrosResult.rows
    });

  } catch (error) {
    console.error('Error al obtener series:', error);
    res.status(500).json({
      success: false,
      message: 'Error interno del servidor',
    });
  }
};

const generarPDFexpertcont = async (req,res,next)=> {
    //Consumo mi propio API ;) thanks
    const {
        p_periodo,
        p_id_usuario,
        p_documento_id,
        p_r_cod,
        p_r_serie,
        p_r_numero,
        p_elemento,
        p_formato
      } = req.body;
      
      try {

        const jsonString = await generaJsonPrevioCPEexpertcont(p_periodo,
                                        p_id_usuario,
                                        p_documento_id,
                                        p_r_cod,
                                        p_r_serie,
                                        p_r_numero,
                                        p_elemento);
        
        //console.log('jsonString armado: ',jsonString);
        const baseUrl = "https://expertcont-api-sunat.up.railway.app";
        const endpoint = p_formato === "A4" ? "/cpesunatpdfprevioa4" : "/cpesunatpdfprevio";

        const strUrlApi = `${baseUrl}${endpoint}`;
        console.log(strUrlApi);

        const apiResponse = await fetch(strUrlApi, {
          method: "POST",
          //body: JSON.stringify(jsonString),
          body: jsonString,
          headers: {
                "Content-Type":"application/json"
          }
          /*headers: {
            "Content-Type":"application/json",
            'Authorization': `Bearer ${datos.token_factintegral}`
          }*/
        });
        
        const responseData = await apiResponse.json();
        //console.log("respuesta generada: ",responseData); //agregamos

        if (apiResponse.ok) {
          // 6. Extraer datos de la respuesta y retornar
          const {
            respuesta_sunat_descripcion,
            ruta_pdf
          } = responseData;
        
          // Extraer directamente el valor del segundo elemento del objeto `codigo_hash`

          return res.json({
            respuesta_sunat_descripcion,
            ruta_pdf
          });
        } else {
          return res
            .status(apiResponse.status)
            .json({ error: responseData || "Error en la API de terceros" });
        }
    
      } catch (error) {
        console.error("Error:", error);
        res.status(500).json({ error: "Error en el servidor me lleva" });
      }
};

const obtenerDatosResumenSunatComercial = async (idUsuario, documentoId) => {
  const datosQuery = await pool.query(
    `
      SELECT *
        FROM mad_usuariocontabilidad
       WHERE id_usuario = $1
         AND documento_id = $2
         AND tipo = 'ADMIN'
    `,
    [idUsuario, documentoId]
  );
  const datos = datosQuery.rows[0];

  if (!datos) {
    throw new Error('CONTABILIDAD NO ENCONTRADA');
  }

  return datos;
};

const obtenerRdiSunatComercial = async ({ idUsuario, documentoId, numeroRdi, fechaResumen, origenResumen }) => {
  const params = [idUsuario, documentoId];
  let query = `
    SELECT *, TO_CHAR(fecha, 'YYYY-MM-DD') AS fecha_rdi_texto
      FROM public.mve_rdi_sunat
     WHERE id_usuario = $1
       AND documento_id = $2
  `;

  if (numeroRdi) {
    params.push(numeroRdi);
    query += ` AND numero_rdi = $${params.length} `;
  } else {
    params.push(fechaResumen, origenResumen);
    query += `
       AND fecha = $${params.length - 1}::date
       AND origen = $${params.length}
    `;
  }

  query += ' ORDER BY secuencia DESC LIMIT 1';

  const rdiQuery = await pool.query(query, params);
  return rdiQuery.rows[0] || null;
};

const obtenerPrimerRdiPendienteSunatComercial = async ({ idUsuario, documentoId, fechaResumen, origenResumen }) => {
  const rdiQuery = await pool.query(
    `
      SELECT *
        FROM public.mve_rdi_sunat
       WHERE id_usuario = $1
         AND documento_id = $2
         AND fecha = $3::date
         AND origen = $4
         AND COALESCE(estado, 'PENDIENTE') IN ('PENDIENTE', 'GENERADO', 'ENVIADO', 'INCIERTO', 'ERROR')
       ORDER BY secuencia ASC
       LIMIT 1
    `,
    [idUsuario, documentoId, fechaResumen, origenResumen]
  );

  return rdiQuery.rows[0] || null;
};

const actualizarRdiSunatComercial = async ({
  idUsuario,
  documentoId,
  numeroRdi,
  estado,
  ticket = null,
  respuestaCodigo = null,
  respuestaDesc = null,
  nombreArchivo = null,
  rutaXml = null,
  rutaCdr = null,
}) => {
  try {
    await pool.query(
      `
        UPDATE public.mve_rdi_sunat
           SET estado = $4,
               ticket = COALESCE($5, ticket),
               respuesta_codigo = $6,
               respuesta_desc = $7,
               nombre_archivo = COALESCE($8, nombre_archivo),
               ruta_xml = COALESCE($9, ruta_xml),
               ruta_cdr = COALESCE($10, ruta_cdr),
               ctrl_actualiza = CURRENT_TIMESTAMP
         WHERE id_usuario = $1
           AND documento_id = $2
           AND numero_rdi = $3
      `,
      [idUsuario, documentoId, numeroRdi, estado, ticket, respuestaCodigo, respuestaDesc, nombreArchivo, rutaXml, rutaCdr]
    );
  } catch (error) {
    if (error.code !== '42703') throw error;

    await pool.query(
      `
        UPDATE public.mve_rdi_sunat
           SET estado = $4,
               ticket = COALESCE($5, ticket),
               respuesta_codigo = $6,
               respuesta_desc = $7,
               ctrl_actualiza = CURRENT_TIMESTAMP
         WHERE id_usuario = $1
           AND documento_id = $2
           AND numero_rdi = $3
      `,
      [idUsuario, documentoId, numeroRdi, estado, ticket, respuestaCodigo, respuestaDesc]
    );
  }
};

const marcarVentasResumenSunatComercial = async ({
  idUsuario,
  documentoId,
  numeroRdi,
  estado = 'PENDIENTE',
  respuestaCodigo = null,
  respuestaDesc = null,
  ticket = null,
}) => {
  const estadoNormalizado = normalizarTexto(estado).toUpperCase() || 'PENDIENTE';
  const descripcionBase = estadoNormalizado === 'ACEPTADO'
    ? `Resumen Diario SUNAT ${numeroRdi} aceptado.`
    : estadoNormalizado === 'RECHAZADO'
      ? `Resumen Diario SUNAT ${numeroRdi} rechazado.`
      : `Procesado por Resumen Diario SUNAT ${numeroRdi}.`;
  const descripcion = [
    descripcionBase,
    ticket ? `Ticket: ${ticket}.` : null,
    respuestaDesc || null,
  ].filter(Boolean).join(' ').substring(0, 100);

  await pool.query(
    `
      UPDATE public.mve_venta
         SET r_vfirmado = COALESCE(r_vfirmado, $4),
             cdr_codigo = COALESCE($5, cdr_codigo),
             cdr_descripcion = $6,
             cdr_nivel = $7,
             cdr_pendiente = CASE
                               WHEN $7 = 'PENDIENTE' THEN '1'
                               ELSE '0'
                             END,
             ctrl_mod = CURRENT_TIMESTAMP
       WHERE id_usuario = $1
         AND documento_id = $2
         AND numero_rdi = $3
    `,
    [
      idUsuario,
      documentoId,
      numeroRdi,
      `RDI:${numeroRdi}`,
      respuestaCodigo,
      descripcion,
      estadoNormalizado === 'ACEPTADO'
        ? 'ACEPTADO'
        : estadoNormalizado === 'RECHAZADO'
          ? 'RECHAZADO'
          : 'PENDIENTE'
    ]
  );
};

const incrementarIntentoRdiSunatComercial = async ({ idUsuario, documentoId, numeroRdi }) => {
  try {
    await pool.query(
      `
        UPDATE public.mve_rdi_sunat
           SET estado = 'GENERADO',
               intentos = COALESCE(intentos, 0) + 1,
               ultimo_intento = CURRENT_TIMESTAMP,
               ctrl_actualiza = CURRENT_TIMESTAMP
         WHERE id_usuario = $1
           AND documento_id = $2
           AND numero_rdi = $3
      `,
      [idUsuario, documentoId, numeroRdi]
    );
  } catch (error) {
    if (error.code !== '42703') throw error;

    await pool.query(
      `
        UPDATE public.mve_rdi_sunat
           SET estado = 'GENERADO',
               ctrl_actualiza = CURRENT_TIMESTAMP
         WHERE id_usuario = $1
           AND documento_id = $2
           AND numero_rdi = $3
      `,
      [idUsuario, documentoId, numeroRdi]
    );
  }
};

const generarPayloadResumenSunatComercial = async ({
  periodo,
  idUsuario,
  documentoId,
  numeroRdi,
}) => {
  const datos = await obtenerDatosResumenSunatComercial(idUsuario, documentoId);
  const rdi = await obtenerRdiSunatComercial({ idUsuario, documentoId, numeroRdi });

  if (!rdi) {
    throw new Error(`No se encontro el Resumen Diario ${numeroRdi}.`);
  }

  const ventaQuery = await pool.query(
    `
      SELECT mv.*,
             CAST(mv.r_fecemi AS VARCHAR(10)) AS fecha_emision
        FROM public.mve_venta mv
       WHERE mv.periodo = $1
         AND mv.id_usuario = $2
         AND mv.documento_id = $3
         AND mv.numero_rdi = $4
       ORDER BY mv.r_serie, mv.r_numero, mv.elemento
    `,
    [periodo, idUsuario, documentoId, numeroRdi]
  );

  if (ventaQuery.rows.length === 0) {
    throw new Error(`El Resumen Diario ${numeroRdi} no tiene boletas comerciales asociadas.`);
  }

  const comprobantes = ventaQuery.rows.map((venta) => {
    const totalGravada = toNumber(venta.r_base002);
    const totalExonerada = toNumber(venta.r_base003);
    const totalInafecta = toNumber(venta.r_base004);
    const totalGratuita = toNumber(venta.r_base_gratuita || venta.r_total_gratuito);
    const esGratuita = totalGratuita > 0 || toNumber(venta.r_total_gratuito) > 0;
    const status = Number(venta.registrado) === 0 ? '3' : '1';

    return {
      tipo_documento: venta.r_cod_ref || venta.r_cod,
      serie: venta.r_serie_ref || venta.r_serie,
      numero: venta.r_numero_ref || venta.r_numero,
      cliente_numero_documento: venta.r_documento_id || '-',
      cliente_tipo_documento: venta.r_id_doc || '0',
      status,
      moneda_id: venta.r_moneda || 'PEN',
      total_a_pagar: esGratuita ? 0 : toNumber(venta.r_monto_total),
      total_gravada: totalGravada,
      total_exonerada: totalExonerada,
      total_inafecta: totalInafecta,
      total_gratuita: totalGratuita,
      total_igv: toNumber(venta.r_igv002),
      origen: {
        periodo: venta.periodo,
        r_cod: venta.r_cod,
        r_serie: venta.r_serie,
        r_numero: venta.r_numero,
        elemento: venta.elemento,
      }
    };
  });

  const [, fechaNumero = obtenerFechaRdiComercialTexto(rdi).replace(/-/g, ''), correlativo = String(rdi.secuencia || 1)] =
    String(numeroRdi).match(/^RC-(\d{8})-(\d+)$/) || [];

  return {
    rdi,
    total_documentos: comprobantes.length,
    payload: {
      empresa: {
        ruc: datos.documento_id,
        razon_social: datos.razon_social,
        nombre_comercial: datos.razon_social,
        domicilio_fiscal: datos.direccion,
        ubigeo: datos.ubigeo,
        distrito: datos.distrito,
        provincia: datos.provincia,
        departamento: datos.departamento,
        modo: datos.modo,
      },
      resumen: {
        numero: fechaNumero,
        correlativo: String(correlativo),
        fecha_documentos: obtenerFechaRdiComercialTexto(rdi),
        fecha_resumen: obtenerFechaRdiComercialTexto(rdi),
      },
      comprobantes,
    }
  };
};

const enviarRdiSunatComercial = async ({
  periodo,
  idUsuario,
  documentoId,
  numeroRdi,
}) => {
  const { rdi, payload, total_documentos } = await generarPayloadResumenSunatComercial({
    periodo,
    idUsuario,
    documentoId,
    numeroRdi,
  });

  const estadoActual = normalizarTexto(rdi.estado).toUpperCase();
  if (rdi.ticket) {
    return consultarTicketRdiSunatComercial({
      idUsuario,
      documentoId,
      numeroRdi,
      periodo,
    });
  }

  if (['ACEPTADO', 'RECHAZADO'].includes(estadoActual)) {
    return {
      success: estadoActual === 'ACEPTADO',
      numero_rdi: numeroRdi,
      estado: estadoActual,
      ticket: rdi.ticket,
      total_documentos,
      mensaje_usuario: `Resumen Diario ${numeroRdi} en estado ${estadoActual}.`,
    };
  }

  const lockKey = `rdi:${idUsuario}:${documentoId}:${numeroRdi}`;
  const lockClient = await pool.connect();
  let lockAcquired = false;

  try {
    const lockResult = await lockClient.query(
      'SELECT pg_try_advisory_lock(hashtext($1)) AS locked',
      [lockKey]
    );
    lockAcquired = lockResult.rows[0]?.locked === true;

    if (!lockAcquired) {
      return {
        success: false,
        numero_rdi: numeroRdi,
        estado: estadoActual || 'PENDIENTE',
        total_documentos,
        mensaje_usuario: `Resumen Diario ${numeroRdi} ya esta siendo procesado. Espera unos segundos y consulta nuevamente.`,
      };
    }

    await incrementarIntentoRdiSunatComercial({ idUsuario, documentoId, numeroRdi });

    const apiResponse = await fetch('https://expertcont-api-sunat.up.railway.app/cpesunatresumen', {
      method: 'POST',
      body: JSON.stringify(payload),
      headers: {
        'Content-Type': 'application/json'
      },
      timeout: 90000,
    });
    const responseData = await leerRespuestaSunatResumen(apiResponse);
    const dataSunat = responseData?.data || responseData;

    if (!apiResponse.ok) {
      const errorNormalizado = normalizarErrorResumenSunat(responseData);
      await actualizarRdiSunatComercial({
        idUsuario,
        documentoId,
        numeroRdi,
        estado: 'ERROR',
        respuestaCodigo: errorNormalizado.codigo,
        respuestaDesc: errorNormalizado.respuesta_desc,
      });

      return {
        ...errorNormalizado,
        numero_rdi: numeroRdi,
        total_documentos,
      };
    }

    const ticket = dataSunat.ticket || null;
    const estadoRdi = ticket ? 'ENVIADO' : 'ERROR';
    const descripcion = dataSunat.respuesta_sunat_descripcion || dataSunat.mensaje || dataSunat.message || '';

    await actualizarRdiSunatComercial({
      idUsuario,
      documentoId,
      numeroRdi,
      estado: estadoRdi,
      ticket,
      respuestaCodigo: dataSunat.codigo || null,
      respuestaDesc: descripcion.substring(0, 500),
      nombreArchivo: dataSunat.nombre_archivo || `${documentoId}-${numeroRdi}`,
      rutaXml: dataSunat.ruta_xml || null,
    });

    if (ticket) {
      await marcarVentasResumenSunatComercial({
        idUsuario,
        documentoId,
        numeroRdi,
        estado: 'PENDIENTE',
        respuestaCodigo: dataSunat.codigo || null,
        respuestaDesc: descripcion,
        ticket,
      });
    }

    return {
      success: Boolean(ticket),
      numero_rdi: numeroRdi,
      estado: estadoRdi,
      nivel: dataSunat.nivel || 'TICKET',
      ticket,
      nombre_archivo: dataSunat.nombre_archivo || `${documentoId}-${numeroRdi}`,
      total_documentos,
      respuesta_sunat_descripcion: descripcion,
      mensaje_usuario: ticket
        ? `Resumen Diario ${numeroRdi} enviado a SUNAT. Ticket: ${ticket}.`
        : `SUNAT no retorno ticket para el Resumen Diario ${numeroRdi}.`,
      ruta_xml: dataSunat.ruta_xml,
      codigo_hash: dataSunat.codigo_hash,
      payload
    };
  } catch (error) {
    const esRecepcionIncierta = ['request-timeout', 'ETIMEDOUT', 'ECONNRESET', 'ECONNABORTED'].includes(error.type || error.code);
    const estado = esRecepcionIncierta ? 'INCIERTO' : 'ERROR';
    const mensaje = esRecepcionIncierta
      ? 'No se pudo confirmar la recepcion del resumen por SUNAT. Verifica antes de reenviar.'
      : (error.message || 'Error interno procesando Resumen Diario SUNAT.');

    await actualizarRdiSunatComercial({
      idUsuario,
      documentoId,
      numeroRdi,
      estado,
      respuestaCodigo: estado,
      respuestaDesc: mensaje.substring(0, 500),
    });

    return {
      success: false,
      numero_rdi: numeroRdi,
      estado,
      nivel: estado,
      total_documentos,
      mensaje_usuario: mensaje,
      respuesta_sunat_descripcion: mensaje,
      detalle_tecnico: error.message,
      permite_reintento: estado === 'ERROR',
    };
  } finally {
    if (lockAcquired) {
      await lockClient.query('SELECT pg_advisory_unlock(hashtext($1))', [lockKey]);
    }
    lockClient.release();
  }
};

const consultarTicketRdiSunatComercial = async ({
  idUsuario,
  documentoId,
  numeroRdi,
  periodo,
}) => {
  const datos = await obtenerDatosResumenSunatComercial(idUsuario, documentoId);
  const rdi = await obtenerRdiSunatComercial({ idUsuario, documentoId, numeroRdi });

  if (!rdi) {
    throw new Error(`No se encontro el Resumen Diario ${numeroRdi}.`);
  }

  if (!rdi.ticket) {
    return {
      success: false,
      numero_rdi: numeroRdi,
      estado: normalizarTexto(rdi.estado).toUpperCase() || 'PENDIENTE',
      mensaje_usuario: `Resumen Diario ${numeroRdi} aun no tiene ticket para consultar.`,
      permite_reintento: true,
    };
  }

  const [, fechaNumero = obtenerFechaRdiComercialTexto(rdi).replace(/-/g, ''), correlativo = String(rdi.secuencia || 1)] =
    String(numeroRdi).match(/^RC-(\d{8})-(\d+)$/) || [];
  const nombreArchivo = `${documentoId}-RC-${fechaNumero}-${correlativo}`;
  const payload = {
    empresa: {
      ruc: datos.documento_id,
      razon_social: datos.razon_social,
      modo: datos.modo,
    },
    ticket: rdi.ticket,
    nombre_archivo: nombreArchivo,
    resumen: {
      numero: fechaNumero,
      correlativo: String(correlativo),
      fecha_documentos: obtenerFechaRdiComercialTexto(rdi),
    }
  };

  const apiResponse = await fetch('https://expertcont-api-sunat.up.railway.app/cpesunatresumen/ticket', {
    method: 'POST',
    body: JSON.stringify(payload),
    headers: {
      'Content-Type': 'application/json'
    },
    timeout: 90000,
  });
  const responseData = await leerRespuestaSunatResumen(apiResponse);

  if (!apiResponse.ok) {
    const errorNormalizado = normalizarErrorResumenSunat(responseData, 'Error consultando ticket de Resumen Diario');
    await actualizarRdiSunatComercial({
      idUsuario,
      documentoId,
      numeroRdi,
      estado: normalizarTexto(rdi.estado).toUpperCase() || 'ENVIADO',
      respuestaCodigo: errorNormalizado.codigo,
      respuestaDesc: errorNormalizado.respuesta_desc,
    });

    return {
      ...errorNormalizado,
      numero_rdi: numeroRdi,
      ticket: rdi.ticket,
    };
  }

  const dataSunat = responseData?.data || responseData;
  const nivel = dataSunat.nivel || 'PENDIENTE';
  const estadoRdi = nivel === 'ACEPTADO'
    ? 'ACEPTADO'
    : nivel === 'RECHAZADO'
      ? 'RECHAZADO'
      : 'ENVIADO';
  const descripcion = dataSunat.respuesta_sunat_descripcion || dataSunat.mensaje || dataSunat.message || '';

  await actualizarRdiSunatComercial({
    idUsuario,
    documentoId,
    numeroRdi,
    estado: estadoRdi,
    ticket: dataSunat.ticket || rdi.ticket,
    respuestaCodigo: dataSunat.codigo || null,
    respuestaDesc: descripcion.substring(0, 500),
    nombreArchivo: dataSunat.nombre_archivo || nombreArchivo,
    rutaCdr: dataSunat.ruta_cdr || null,
  });

  await marcarVentasResumenSunatComercial({
    idUsuario,
    documentoId,
    numeroRdi,
    estado: estadoRdi,
    respuestaCodigo: dataSunat.codigo || null,
    respuestaDesc: descripcion,
    ticket: dataSunat.ticket || rdi.ticket,
  });

  return {
    success: dataSunat.estado === true || nivel === 'PENDIENTE',
    numero_rdi: numeroRdi,
    estado: estadoRdi,
    nivel,
    codigo: dataSunat.codigo,
    ticket: dataSunat.ticket || rdi.ticket,
    nombre_archivo: dataSunat.nombre_archivo || nombreArchivo,
    ruta_cdr: dataSunat.ruta_cdr,
    respuesta_sunat_descripcion: descripcion,
    mensaje_usuario: nivel === 'PENDIENTE'
      ? `SUNAT aun esta procesando el Resumen Diario ${numeroRdi}.`
      : descripcion,
    periodo,
  };
};

const generarResumenDiarioSunat = async (req, res) => {
  const {
    id_anfitrion,
    id_usuario,
    documento_id,
    fecha,
    fecha_documentos,
    origen,
    id_punto_venta,
    numero_rdi
  } = req.body;

  const idUsuario = normalizarTexto(id_usuario || id_anfitrion);
  const documentoId = normalizarTexto(documento_id);
  const fechaResumen = normalizarTexto(fecha_documentos || fecha);
  const origenResumen = normalizarTexto(origen || 'VENTA_COMERCIAL').toUpperCase();
  const idPuntoVenta = normalizarTexto(id_punto_venta) || null;
  const numeroRdiSolicitado = normalizarTexto(numero_rdi);

  if (!idUsuario || !documentoId || !fechaResumen) {
    return res.status(400).json({
      success: false,
      message: 'Faltan parametros requeridos: id_anfitrion, documento_id o fecha_documentos',
      mensaje_usuario: 'Faltan datos para generar el Resumen Diario SUNAT.'
    });
  }

  if (!/^\d{4}-\d{2}-\d{2}$/.test(fechaResumen)) {
    return res.status(400).json({
      success: false,
      message: 'fecha_documentos debe tener formato YYYY-MM-DD',
      mensaje_usuario: 'La fecha del resumen debe tener formato YYYY-MM-DD.'
    });
  }

  if (!['VENTA_COMERCIAL', 'TRANS_ENCOMIENDA', 'TRANS_BOLETO'].includes(origenResumen)) {
    return res.status(400).json({
      success: false,
      message: `Origen no reconocido: ${origenResumen}`,
      mensaje_usuario: 'El origen del Resumen Diario SUNAT no es valido.'
    });
  }

  try {
    if (origenResumen === 'VENTA_COMERCIAL' && numeroRdiSolicitado) {
      const envio = await enviarRdiSunatComercial({
        periodo: req.body.periodo || fechaResumen.substring(0, 7),
        idUsuario,
        documentoId,
        numeroRdi: numeroRdiSolicitado,
      });

      return res.status(200).json({
        ...envio,
        creado: false,
        cantidad: Number(envio.total_documentos || 0),
        origen: origenResumen,
        fecha: fechaResumen,
        message: envio.mensaje_usuario,
        data: {
          ...envio,
          origen: origenResumen,
          fecha: fechaResumen
        }
      });
    }

    if (origenResumen === 'VENTA_COMERCIAL') {
      const pendiente = await obtenerPrimerRdiPendienteSunatComercial({
        idUsuario,
        documentoId,
        fechaResumen,
        origenResumen,
      });

      if (pendiente) {
        const envioPendiente = await enviarRdiSunatComercial({
          periodo: req.body.periodo || fechaResumen.substring(0, 7),
          idUsuario,
          documentoId,
          numeroRdi: pendiente.numero_rdi,
        });

        return res.status(200).json({
          ...envioPendiente,
          creado: false,
          rdi_pendiente_previo: true,
          cantidad: Number(envioPendiente.total_documentos || 0),
          origen: origenResumen,
          fecha: fechaResumen,
          message: envioPendiente.mensaje_usuario,
          data: {
            ...pendiente,
            ...envioPendiente,
            origen: origenResumen,
            fecha: fechaResumen
          }
        });
      }
    }

    const result = await pool.query(
      `
        SELECT creado, numero_rdi, secuencia, cantidad, mensaje
        FROM public.fve_crear_resumen_diario($1, $2, $3::date, $4, $5)
      `,
      [
        idUsuario,
        documentoId,
        fechaResumen,
        origenResumen,
        idPuntoVenta
      ]
    );

    if (result.rows.length === 0) {
      return res.status(500).json({
        success: false,
        message: 'La funcion fve_crear_resumen_diario no retorno resultado',
        mensaje_usuario: 'No se pudo obtener respuesta al generar el Resumen Diario SUNAT.'
      });
    }

    const resumen = result.rows[0];
    let numeroRdi = resumen.numero_rdi;

    if (!numeroRdi) {
      const existente = await obtenerPrimerRdiPendienteSunatComercial({
        idUsuario,
        documentoId,
        fechaResumen,
        origenResumen,
      });

      if (!existente) {
        return res.status(200).json({
          success: false,
          creado: false,
          cantidad: 0,
          origen: origenResumen,
          fecha: fechaResumen,
          message: resumen.mensaje || `No hay boletas pendientes para ${fechaResumen}.`,
          mensaje_usuario: resumen.mensaje || `No hay boletas pendientes para ${fechaResumen}.`,
        });
      }

      numeroRdi = existente.numero_rdi;
    }

    const envio = await enviarRdiSunatComercial({
      periodo: req.body.periodo || fechaResumen.substring(0, 7),
      idUsuario,
      documentoId,
      numeroRdi,
    });

    return res.status(200).json({
      ...envio,
      creado: resumen.creado === true,
      cantidad: Number(resumen.cantidad || envio.total_documentos || 0),
      origen: origenResumen,
      fecha: fechaResumen,
      message: envio.mensaje_usuario || resumen.mensaje,
      data: {
        ...resumen,
        ...envio,
        origen: origenResumen,
        fecha: fechaResumen
      }
    });
  } catch (error) {
    console.error('Error al generar Resumen Diario SUNAT:', error);
    return res.status(500).json({
      success: false,
      message: error.message || 'Error interno del servidor',
      mensaje_usuario: 'Error interno generando el Resumen Diario SUNAT.'
    });
  }
};

const consultarResumenDiarioSunat = async (req, res) => {
  const {
    id_anfitrion,
    id_usuario,
    documento_id,
    numero_rdi,
    periodo
  } = req.body;

  const idUsuario = normalizarTexto(id_usuario || id_anfitrion);
  const documentoId = normalizarTexto(documento_id);
  const numeroRdi = normalizarTexto(numero_rdi);

  if (!idUsuario || !documentoId || !numeroRdi) {
    return res.status(400).json({
      success: false,
      message: 'Faltan parametros requeridos: id_anfitrion, documento_id o numero_rdi',
      mensaje_usuario: 'Faltan datos para consultar el ticket del Resumen Diario SUNAT.'
    });
  }

  try {
    const resultado = await consultarTicketRdiSunatComercial({
      idUsuario,
      documentoId,
      numeroRdi,
      periodo
    });

    return res.status(200).json(resultado);
  } catch (error) {
    console.error('Error al consultar ticket de Resumen Diario SUNAT:', error);
    return res.status(500).json({
      success: false,
      message: error.message || 'Error interno del servidor',
      mensaje_usuario: 'Error interno consultando el ticket del Resumen Diario SUNAT.'
    });
  }
};

const obtenerResumenesDiariosSunat = async (req, res) => {
  const { periodo, id_anfitrion, documento_id } = req.params;
  const origenResumen = normalizarTexto(req.query?.origen || 'VENTA_COMERCIAL').toUpperCase();

  if (!periodo || !id_anfitrion || !documento_id) {
    return res.status(400).json({
      success: false,
      message: 'Faltan parametros requeridos: periodo, id_anfitrion o documento_id',
    });
  }

  const ejecutarConsulta = async (incluyeArchivos = true) => {
    const columnasArchivos = incluyeArchivos
      ? `
          r.nombre_archivo,
          r.ruta_xml,
          r.ruta_cdr,
          r.ultimo_intento,
          r.intentos,
        `
      : `
          NULL::varchar AS nombre_archivo,
          NULL::varchar AS ruta_xml,
          NULL::varchar AS ruta_cdr,
          NULL::timestamp AS ultimo_intento,
          0::integer AS intentos,
        `;

    return pool.query(
      `
        SELECT
          r.id_usuario,
          r.documento_id,
          CAST(r.fecha AS varchar(10)) AS fecha,
          r.numero_rdi,
          r.secuencia,
          r.origen,
          COALESCE(r.estado, 'PENDIENTE') AS estado,
          r.ticket,
          r.respuesta_codigo,
          r.respuesta_desc,
          ${columnasArchivos}
          CAST(r.ctrl_insercion AS varchar(30)) AS ctrl_insercion,
          CAST(r.ctrl_actualiza AS varchar(30)) AS ctrl_actualiza,
          COALESCE(COUNT(v.*), 0)::integer AS cantidad_boletas
        FROM public.mve_rdi_sunat r
        LEFT JOIN public.mve_venta v
          ON v.id_usuario = r.id_usuario
         AND v.documento_id = r.documento_id
         AND v.numero_rdi = r.numero_rdi
        WHERE r.id_usuario = $1
          AND r.documento_id = $2
          AND to_char(r.fecha, 'YYYY-MM') = $3
          AND r.origen = $4
        GROUP BY
          r.id_usuario,
          r.documento_id,
          r.fecha,
          r.numero_rdi,
          r.secuencia,
          r.origen,
          r.estado,
          r.ticket,
          r.respuesta_codigo,
          r.respuesta_desc,
          ${incluyeArchivos ? 'r.nombre_archivo, r.ruta_xml, r.ruta_cdr, r.ultimo_intento, r.intentos,' : ''}
          r.ctrl_insercion,
          r.ctrl_actualiza
        ORDER BY r.fecha DESC, r.secuencia DESC
      `,
      [id_anfitrion, documento_id, periodo, origenResumen]
    );
  };

  try {
    let result;

    try {
      result = await ejecutarConsulta(true);
    } catch (error) {
      if (error.code !== '42703') throw error;
      result = await ejecutarConsulta(false);
    }

    return res.status(200).json({
      success: true,
      data: result.rows,
    });
  } catch (error) {
    console.error('Error al obtener Resumenes Diario SUNAT:', error);
    return res.status(500).json({
      success: false,
      message: 'Error interno obteniendo Resumenes Diario SUNAT.',
    });
  }
};

const obtenerPedidosPendientes = async (req, res) => {
  const { periodo, id_anfitrion} = req.params;

  if (!periodo || !id_anfitrion) {
    return res.status(400).json({
      success: false,
      message: 'Faltan parámetros requeridos: periodo, id_anfitrion',
    });
  }

  try {
    const query = `
      SELECT mve_venta.r_cod,
      mve_venta.r_serie,
      mve_venta.r_numero,
      cast(mve_venta.r_fecemi as varchar)::varchar(20) as r_fecemi,
      mve_venta.r_documento_id,
      mve_venta.r_razon_social,

      mad_correntista_fact.fact_ruc,
      mad_correntista_fact.fact_razon_social,
      mad_correntista_fact.fact_direccion,

      mve_venta.r_forma_pago_id,
      mve_venta.r_moneda,
      mve_venta.r_monto_total

      FROM
      mve_venta LEFT JOIN mad_correntista_fact
      ON (mve_venta.id_usuario = mad_correntista_fact.id_usuario and
          mve_venta.r_id_doc = mad_correntista_fact.id_doc and
          mve_venta.r_documento_id = mad_correntista_fact.documento_id )

      WHERE mve_venta.periodo = $1
      AND mve_venta.id_usuario = $2
      AND mve_venta.r_cod='NV'      
      AND mve_venta.registrado = 1
      AND mve_venta.fact_cod is null
      ORDER BY mve_venta.r_cod,mve_venta.r_serie,mve_venta.r_numero
    `;

    const params = [periodo, id_anfitrion];

    const ventaResult = await pool.query(query, params);

    res.status(200).json({
      success: true,
      data: ventaResult.rows
    });

  } catch (error) {
    console.error('Error al obtener pedidos pendientes de facturar:', error);
    res.status(500).json({
      success: false,
      message: 'Error interno del servidor',
    });
  }
};

const generarVentaRefGrupoPendientes = async (req, res) => {
  const {
    periodo,
    id_usuario,
    documento_id
  } = req.body;

  if (
    !id_usuario ||
    !documento_id ||
    !periodo
  ) {
    return res.status(400).json({
      success: false,
      message:
        'Faltan parámetros requeridos: periodo, id_usuario, documento_id',
    });
  }

  try {

    const periodo_anterior = obtenerPeriodoAnterior(periodo);

    const query = `
      SELECT fve_ventaref_generar_pendientes(
        $1,
        $2,
        $3,
        $4
      ) AS cantidad
    `;

    const params = [
      id_usuario,
      documento_id,
      periodo_anterior,
      periodo
    ];

    const result = await pool.query(query, params);

    const cantidad = result.rows[0].cantidad;

    res.status(200).json({
      success: true,
      cantidad,
      message: `${cantidad} pedidos pendientes fueron generados en el nuevo periodo`
    });

  } catch (error) {

    console.error(
      'Error al generar pedidos pendientes:',
      error
    );

    res.status(500).json({
      success: false,
      message: error.message || 'Error interno del servidor'
    });

  }
};

const retrocederVentaRefGrupoPendientes = async (req, res) => {
  const {
    periodo,
    id_usuario,
    documento_id
  } = req.body;

  if (
    !id_usuario ||
    !documento_id ||
    !periodo
  ) {
    return res.status(400).json({
      success: false,
      message:
        'Faltan parámetros requeridos: id_usuario, documento_id, periodo',
    });
  }

  try {

    const periodo_anterior = obtenerPeriodoAnterior(periodo);

    const query = `
      SELECT fve_ventaref_retroceder_pendientes(
        $1,
        $2,
        $3,
        $4
      ) AS cantidad
    `;

    const params = [
      id_usuario,
      documento_id,
      periodo_anterior,
      periodo
    ];

    const result = await pool.query(query, params);

    const cantidad = result.rows[0].cantidad;

    res.status(200).json({
      success: true,
      cantidad,
      message:
        cantidad > 0
          ? `Se retrocedieron ${cantidad} pedidos pendientes`
          : 'No existen pedidos pendientes para retroceder'
    });

  } catch (error) {

    console.error(
      'Error al retroceder pedidos pendientes:',
      error
    );

    res.status(500).json({
      success: false,
      message: error.message || 'Error interno del servidor'
    });

  }
};

const insertarVentaRefGrupo = async (req, res) => {
  const {
    periodo,
    id_usuario,
    documento_id,
    r_cod,
    r_serie,
    r_numero,
    r_fecemi,
    referencias
  } = req.body;
  
   
  // VALIDACIONES
  if (!id_usuario || !documento_id || !r_cod || !r_serie || !r_numero) {
    return res.status(400).json({
      success: false,
      message: 'Faltan parámetros de cabecera grupal, backend nodejs'
    });
  }

  // VALIDAR REFERENCIAS
  if (!referencias || !Array.isArray(referencias) || referencias.length === 0) {
    return res.status(400).json({
      success: false,
      message: 'No existen referencias'
    });
  }

  try {
    // JSON A ENVIAR A POSTGRESQL
    const jsonData = {
      periodo,
      id_usuario,
      documento_id,
      r_cod,
      r_serie,
      r_numero,
      r_fecemi,
      referencias
    };

    const query = `SELECT fve_ventaref_inserta_grupoproducto($1::jsonb) AS resultado`;
    const params = [JSON.stringify(jsonData)];
    const result = await pool.query(query,params);

    //console.log(query,params);

    const respuesta = result.rows[0].resultado;

    if (!respuesta.success) {
      return res.status(400).json({
        success: false,
        message: respuesta.message
      });
    }

    /*
    |--------------------------------------------------------------------------
    | RESPUESTA OK
    |--------------------------------------------------------------------------
    */
    return res.status(200).json({
      success: true,
      message: respuesta.message,
      insertados: respuesta.insertados,
      documento: respuesta.documento
    });

  } catch (error) {

    console.error(
      'Error al insertar referencias:',
      error
    );

    return res.status(500).json({
      success: false,
      message: 'Error interno del servidor'
    });
  }
};

const obtenerReporteVentasReferencias = async (req, res) => {

  const {
    periodo,
    id_anfitrion,
    documento_id,
    dia
  } = req.params;

  if (
    !periodo ||
    !id_anfitrion ||
    !documento_id ||
    dia === undefined
  ) {
    return res.status(400).json({
      success: false,
      message:
        'Faltan parámetros requeridos: periodo, id_anfitrion, documento_id o dia',
    });
  }

  // Si viene "*" no filtra fecha
  const fechaFiltro =
    dia !== '*'
      ? `${periodo}-${dia}`
      : null;

  try {

    const query = `
      SELECT *
      FROM fve_ventaref_reporte(
        $1,
        $2,
        $3,
        $4
      )
    `;

    const params = [
      id_anfitrion,
      documento_id,
      periodo,
      fechaFiltro
    ];

    const result = await pool.query(
      query,
      params
    );

    res.status(200).json({
      success: true,
      data: result.rows
    });

  } catch (error) {

    console.error(
      'Error al obtener reporte de ventas con referencias:',
      error
    );

    res.status(500).json({
      success: false,
      message: 'Error interno del servidor',
    });

  }
};

module.exports = {
    obtenerCpeOriginalComercial,
    obtenerRegistroTodos,
    obtenerRegistro,
    crearRegistro,
    generarRegistro,
    generarComprobante,
    clonarRegistro,
    eliminarRegistro,
    eliminarRegistroItem,
    eliminarRegistroMasivo,
    actualizarRegistro,
    anularRegistro,
    generarCPE,
    generarCPEexpertcont,
    generarResumenDiarioSunat,
    consultarResumenDiarioSunat,
    obtenerResumenesDiariosSunat,
    generarPDFexpertcont, 
    obtenerTotalVentas,
    obtenerTotalVentasUsuario,
    obtenerTotalRecaudacion,
    obtenerTotalUnidades,
    obtenerCodigosComprobante,
    obtenerSeriesComprobante,   //new
    obtenerPedidosPendientes,   //New
    generarVentaRefGrupoPendientes,     //New para proximo PEriodo
    retrocederVentaRefGrupoPendientes,  //New para anular proceso de generar
    insertarVentaRefGrupo,               //New
    obtenerReporteVentasReferencias      //New
 }; 
