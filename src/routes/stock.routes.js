const {Router} = require('express');
const pool = require('../db');
const router = Router();
const {obtenerRegistroTodos,obtenerRegistro,crearRegistro,actualizarRegistro,anularRegistro,eliminarRegistro, generarRegistro, generarComprobante, clonarRegistro, obtenerMotivos, obtenerInventario, generarSaldosIniciales, obtenerTotalUnidadesStocks, obtenerKardex, obtenerResumenStocks} = require('../controllers/stock.controllers')

router.get('/ad_stock/:periodo/:id_anfitrion/:documento_id/:dia', obtenerRegistroTodos);//
router.get('/ad_stockresumen/:periodo/:id_anfitrion/:documento_id/:corte', obtenerResumenStocks);
router.get('/ad_stockmotivo/:cod', obtenerMotivos);//
router.get('/ad_stockinventario/:periodo/:id_anfitrion/:documento_id/:dia', obtenerInventario);//
router.get('/ad_stockkardex/:periodo/:id_anfitrion/:documento_id/:dia/:id_producto/:id_almacen', obtenerKardex);// New
router.get('/ad_stockunidades/:periodo/:id_anfitrion/:documento_id/:dia', obtenerTotalUnidadesStocks);//
router.post('/ad_stockunidades/:periodo/:id_anfitrion/:documento_id/:dia', obtenerTotalUnidadesStocks);

router.get('/ad_stock/:periodo/:id_anfitrion/:documento_id/:cod/:serie/:num', obtenerRegistro);
router.post('/ad_stock/:periodo/:id_anfitrion/:documento_id', crearRegistro);
router.post('/ad_stock', generarRegistro);
router.post('/ad_stockcomp/:periodo/:id_anfitrion/:documento_id/:id_invitado/:cod_emitir', generarComprobante);
router.post('/ad_stockinventario', generarSaldosIniciales);

router.post('/ad_stockclon', clonarRegistro);

router.put('/ad_stock', actualizarRegistro); //modifica datos cabecera
router.put('/ad_stockanula', anularRegistro);
router.delete('/ad_stockdel', eliminarRegistro); //elimina ultimo registro de venta


module.exports = router;
