-- Solo lectura: duplicados numericos de GREM entre periodos.
SELECT id_usuario, documento_id, cod, serie, numero::numeric AS numero,
       count(*) AS cantidad, array_agg(periodo ORDER BY periodo) AS periodos
FROM public.mve_transgrem
WHERE cod = '31' AND numero ~ '^[0-9]+$'
GROUP BY id_usuario, documento_id, cod, serie, numero::numeric
HAVING count(*) > 1;

-- Estado del control por serie. El backend tomara el mayor de control e historico.
SELECT id_usuario, documento_id, r_cod, r_serie, r_numero
FROM public.mve_ventaseriectrl WHERE r_cod = '31'
ORDER BY id_usuario, documento_id, r_serie;

-- Series numericas compartidas por mas de un punto de venta (comparten contador).
SELECT id_usuario, documento_id, 'V' || right(lpad(trim(serie), 4, '0'), 3) AS serie_grem,
       array_agg(id_punto_venta ORDER BY id_punto_venta) AS puntos_venta
FROM public.mad_punto_venta
WHERE trim(serie) ~ '^[0-9]{1,4}$'
GROUP BY id_usuario, documento_id, right(lpad(trim(serie), 4, '0'), 3)
HAVING count(*) > 1;
