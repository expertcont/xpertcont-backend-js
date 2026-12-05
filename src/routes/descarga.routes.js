const {Router} = require('express');
const router = Router();
const pool = require('../db');

router.get('/descargas/:ruc/:archivo', async (req, res) => {
  const { ruc, archivo } = req.params;

  const grem = archivo.match(/^(?:R-)?(\d{11})-31-(V\d{3})-(\d+)\.(?:pdf|xml|zip)$/i);
  if (grem) {
    if (grem[1] !== ruc) return res.status(400).send('RUC del archivo invalido.');
    res.set('Cache-Control', 'no-store');
    try {
      const { rowCount } = await pool.query(`SELECT 1 FROM public.mve_transgrem_archivo_invalidado
        WHERE documento_id = $1 AND serie = $2 AND numero = $3::numeric`, [ruc, grem[2], grem[3]]);
      if (rowCount) return res.status(410).send('La GREM fue eliminada. Este archivo ya no esta disponible.');
    } catch (error) {
      return res.status(503).send('No se pudo verificar la disponibilidad del archivo GREM.');
    }
  }

  // URL real donde Nginx sirve el archivo
  const urlVps =
    `http://74.208.184.113:8080/descargas/${ruc}/${archivo}`;

  // Redirección directa (descarga inmediata)
  res.redirect(urlVps);
});
module.exports = router;

//export default router;
