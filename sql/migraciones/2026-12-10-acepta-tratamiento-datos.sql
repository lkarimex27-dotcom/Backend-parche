-- Ley 1581 de 2012: fecha en que la persona aceptó la política de tratamiento de datos al registrarse.
-- Solo agrega una columna vacía: las cuentas que ya existen quedan en NULL (no la aceptaron en el registro).
ALTER TABLE usuarios ADD COLUMN IF NOT EXISTS acepta_datos_en TIMESTAMPTZ;
