-- Códigos únicos de ventas y devoluciones (respaldo de base de datos al generador del servidor).
-- NO se ejecuta solo: aplicarla a mano, con autorización, en la base de Neon:
--   psql "<DATABASE_URL>" -f sql/migraciones/2026-11-30-codigos-unicos.sql
-- Es segura de repetir y no borra nada: si hay códigos repetidos, se detiene sin cambiar nada y los lista.
-- Comprobado el 30/11/2026 (solo lectura): 0 repetidos en ventas y en devoluciones.
BEGIN;

DO $$
DECLARE repetidos TEXT;
BEGIN
  SELECT string_agg(t || ' ' || codigo || ' x' || n, ', ') INTO repetidos FROM (
    SELECT 'ventas' AS t, upper(codigo) AS codigo, count(*) AS n FROM ventas WHERE codigo IS NOT NULL GROUP BY 2 HAVING count(*) > 1
    UNION ALL
    SELECT 'devoluciones', upper(codigo), count(*) FROM devoluciones WHERE codigo IS NOT NULL GROUP BY 2 HAVING count(*) > 1
  ) d;
  IF repetidos IS NOT NULL THEN
    RAISE EXCEPTION 'Hay códigos repetidos, no se aplica: %', repetidos;
  END IF;
END $$;

-- Sin distinguir mayúsculas (el servidor compara con upper()); los NULL no chocan entre sí
CREATE UNIQUE INDEX IF NOT EXISTS ventas_codigo_unico ON ventas (upper(codigo));
CREATE UNIQUE INDEX IF NOT EXISTS devoluciones_codigo_unico ON devoluciones (upper(codigo));

COMMIT;

-- Para deshacerla:
--   DROP INDEX IF EXISTS ventas_codigo_unico; DROP INDEX IF EXISTS devoluciones_codigo_unico;
