-- Complemento del esquema GRE de compras. Aplicar manualmente si aún no existe.
-- No modifica tablas, funciones de correlativo ni endpoints individuales de venta.
-- Fuente catálogo 20: https://www.sunat.gob.pe/legislacion/superin/2017/anexosV-318-2017.pdf
-- Catálogo inicial acotado a los escenarios de este formulario; mantener en BD.
CREATE TABLE IF NOT EXISTS public.mve_gre_catalogo (
  catalogo varchar(2) NOT NULL,
  codigo varchar(2) NOT NULL,
  descripcion varchar(200) NOT NULL,
  activo boolean NOT NULL DEFAULT true,
  PRIMARY KEY (catalogo,codigo)
);
INSERT INTO public.mve_gre_catalogo (catalogo,codigo,descripcion)
VALUES ('20','01','Venta'),('20','02','Compra'),('20','04','Traslado entre establecimientos de la misma empresa')
ON CONFLICT (catalogo,codigo) DO NOTHING;
