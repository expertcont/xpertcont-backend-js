console.log('[Inicio API] Node iniciado; cargando dependencias y rutas.');
const express = require('express');
const res = require('express/lib/response');
const morgan = require('morgan');
const cors = require('cors');

//microservicio admin
const descargaRoutes = require('./src/routes/descarga.routes.js');
const stockDetRoutes = require('./src/routes/stockdet.routes');
const stockRoutes = require('./src/routes/stock.routes');
const greRoutes = require('./src/routes/gre.routes');
const greComercialRoutes = require('./src/routes/greComercial.routes');
const equipoRoutes = require('./src/routes/equipo.routes');
const manifiestoRoutes = require('./src/routes/manifiesto.routes');
const ventaRoutes = require('./src/routes/venta.routes');
const ventaDetRoutes = require('./src/routes/ventadet.routes');
const presupuestoRoutes = require('./src/routes/presupuesto.routes');
const ventaTransRoutes = require('./src/routes/ventatrans.routes');
const transporteRoutes = require('./src/routes/transporte.routes');

const sireRoutes = require('./src/routes/sire.routes');
const sireComprasRoutes = require('./src/modules/sire/compras');
const reporteRoutes = require('./src/routes/reporte.routes');
const comprobanteRoutes = require('./src/routes/comprobante.routes');
const asientodetRoutes = require('./src/routes/asientodet.routes');
const asientoRoutes = require('./src/routes/asiento.routes');
const productoRoutes = require('./src/routes/producto.routes');
const usuarioRoutes = require('./src/routes/usuario.routes');
const correntistaRoutes = require('./src/routes/correntista.routes');
const formapagoRoutes = require('./src/routes/formapago.routes');
const seguridadRoutes = require('./src/routes/seguridad.routes');
const dispositivoRoutes = require('./src/routes/dispositivo.routes');
const contabilidadRoutes = require('./src/routes/contabilidad.routes');
const cuentaRoutes = require('./src/routes/cuenta.routes');
const tsunatRoutes = require('./src/routes/tsunat.routes');
console.log('[Inicio API] Dependencias y rutas cargadas.');

const app = express();
const port = process.env.PORT || 4000;

app.use(cors()); //comunica con otro backend

app.use(morgan('dev'));
app.use(express.json()); //para reconocer json en express, parametros POST
app.use(express.text()); //new para text ;)

app.use(descargaRoutes);
app.use(stockDetRoutes);
app.use(stockRoutes);
app.use(greRoutes);
app.use(greComercialRoutes);
app.use(equipoRoutes);
app.use(manifiestoRoutes);
app.use(ventaDetRoutes);
app.use(ventaRoutes);
app.use(presupuestoRoutes);
app.use(ventaTransRoutes);
app.use(transporteRoutes);

app.use('/sire/compras', sireComprasRoutes);
app.use(sireRoutes);
app.use(reporteRoutes);
app.use(comprobanteRoutes);
app.use(asientodetRoutes);
app.use(asientoRoutes);
app.use(productoRoutes);
app.use(usuarioRoutes);
app.use(correntistaRoutes);
app.use(formapagoRoutes);
app.use(seguridadRoutes);
app.use(dispositivoRoutes);
app.use(contabilidadRoutes);
app.use(cuentaRoutes);
app.use(tsunatRoutes);

app.use((err, req, res, next) => {
    return res.json({
        message: err.message
    })
})

app.listen(port, '0.0.0.0', () => {
    console.log('[Inicio API] Escuchando en 0.0.0.0:' + port);
}).on('error', (error) => {
    console.error('[Inicio API] No se pudo abrir el puerto:', error.code || error.message);
    process.exit(1);
});
