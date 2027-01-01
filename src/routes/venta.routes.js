const {Router} = require('express');
const pool = require('../db');
const router = Router();
const { obtenerCpeOriginalComercial } = require('../controllers/venta.controllers');
router.get('/ad_ventacpeoriginal/:periodo/:id_anfitrion/:documento_id/:cod/:serie/:num', obtenerCpeOriginalComercial);
const {obtenerRegistroTodos,obtenerRegistro,crearRegistro,actualizarRegistro,anularRegistro,eliminarRegistro, generarRegistro, generarComprobante, generarCPE, clonarRegistro, generarCPEexpertcont, generarResumenDiarioSunat, consultarResumenDiarioSunat, obtenerResumenesDiariosSunat, obtenerTotalVentas, obtenerTotalRecaudacion, generarPDFexpertcont, obtenerTotalUnidades, obtenerCodigosComprobante, obtenerPedidosPendientes, insertarVentaRefGrupo, generarVentaRefGrupoPendientes, retrocederVentaRefGrupoPendientes, obtenerReporteVentasReferencias, obtenerSeriesComprobante, obtenerTotalVentasUsuario} = require('../controllers/venta.controllers')

router.get('/ad_venta/:periodo/:id_anfitrion/:documento_id/:dia', obtenerRegistroTodos);//

router.get('/ad_ventatotal/:periodo/:id_anfitrion/:id_invitado/:documento_id/:dia', obtenerTotalVentas);//
router.get('/ad_ventausuario/:periodo/:id_anfitrion/:documento_id/:dia', obtenerTotalVentasUsuario);//new
router.get('/ad_ventarecaudacion/:periodo/:id_anfitrion/:documento_id/:dia', obtenerTotalRecaudacion);//
router.get('/ad_ventaunidades/:periodo/:id_anfitrion/:documento_id/:dia', obtenerTotalUnidades);//
router.get('/ad_ventasegcod/:id_anfitrion/:documento_id/:id_invitado', obtenerCodigosComprobante);// COmprobantes habilitados con serie por usuario
router.get('/ad_ventaseries/:id_anfitrion/:documento_id/:id_invitado/:r_cod', obtenerSeriesComprobante);// new series por comprobante, so beginning party
router.get('/ad_ventaspendientes/:periodo/:id_anfitrion', obtenerPedidosPendientes);// Pedidos por facturar
router.get('/ad_ventasrefgrupo/:periodo/:id_anfitrion/:documento_id/:dia', obtenerReporteVentasReferencias);// para reporte

router.get('/ad_venta/:periodo/:id_anfitrion/:documento_id/:cod/:serie/:num/:elem', obtenerRegistro);
router.post('/ad_venta/:periodo/:id_anfitrion/:documento_id', crearRegistro);
router.post('/ad_venta', generarRegistro);
router.post('/ad_ventacomp', generarComprobante);
//router.post('/ad_ventacpe', generarCPE); //proveedor 01
router.post('/ad_ventacpe', generarCPEexpertcont); //proveedor 02 expercont now ;)
router.get('/ad_ventacpe/resumen/:periodo/:id_anfitrion/:documento_id', obtenerResumenesDiariosSunat);
router.post('/ad_ventacpe/resumen', generarResumenDiarioSunat);
router.post('/ad_ventacpe/resumen/ticket', consultarResumenDiarioSunat);
router.post('/ad_ventacpepdf', generarPDFexpertcont); //proveedor 02 solo PDF, api auxiliar

router.post('/ad_ventaclon', clonarRegistro);
router.post('/ad_ventainsrefgrupo', insertarVentaRefGrupo); //new

router.post('/ad_ventainsrefgrupo/generapendientes', generarVentaRefGrupoPendientes);       //new
router.post('/ad_ventainsrefgrupo/retrocedependientes', retrocederVentaRefGrupoPendientes); //new

router.put('/ad_venta', actualizarRegistro); //modifica datos cabecera
router.put('/ad_venta/:periodo/:id_anfitrion/:documento_id/:cod/:serie/:num/:elem/anular', anularRegistro);
router.delete('/ad_ventadel', eliminarRegistro); //elimina ultimo registro de venta


module.exports = router;
