-- Correo único sin importar mayúsculas. No cambia datos: falla (y no crea nada) si ya hubiera dos correos
-- que solo difieren en mayúsculas. Se puede ejecutar más de una vez.
CREATE UNIQUE INDEX IF NOT EXISTS uq_usuarios_correo_lower ON usuarios (lower(correo));
