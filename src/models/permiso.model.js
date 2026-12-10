const { query } = require('../../config/db');
const { ROL_ADMIN_SQL } = require('../utils/rolAdmin');

const tienePermiso = async (idUsuario, modulo, privilegio) => {
  const { rowCount } = await query(
    `SELECT 1
       FROM usuarios u
      WHERE u.id_usuario = $1 AND u.estado = 'ACTIVO'
        AND (
          u.es_administrador_principal = TRUE
          OR EXISTS (
            SELECT 1
              FROM roles_usuario ru
              JOIN roles r ON r.id_rol = ru.id_rol AND r.estado = 'ACTIVO'
             WHERE ru.id_usuario = u.id_usuario AND upper(r.nombre_rol) ~ ${ROL_ADMIN_SQL}
          )
          OR EXISTS (
            SELECT 1
              FROM roles_usuario ru
              JOIN roles r          ON r.id_rol = ru.id_rol AND r.estado = 'ACTIVO'
              JOIN permisos p       ON p.id_rol = ru.id_rol
              JOIN modulos m        ON m.id_modulo = p.id_modulo
              JOIN privilegios pr   ON pr.id_privilegio = p.id_privilegio
             WHERE ru.id_usuario = u.id_usuario
               AND m.nombre_modulo = $2 AND pr.nombre_privilegio = $3
          )
        )
      LIMIT 1`,
    [idUsuario, modulo, privilegio]
  );
  return rowCount > 0;
};

// [{ modulo: 'COMPRAS', privilegios: ['CREAR','VER'] }, ...] sumando todos los roles del usuario
const permisosDeUsuario = async (idUsuario) =>
  (await query(
    `WITH permisos_efectivos AS (
       SELECT p.id_modulo, p.id_privilegio
         FROM roles_usuario ru
         JOIN roles r ON r.id_rol = ru.id_rol AND r.estado = 'ACTIVO'
         JOIN permisos p ON p.id_rol = ru.id_rol
        WHERE ru.id_usuario = $1
       UNION
       SELECT m.id_modulo, pr.id_privilegio
         FROM roles_usuario ru
         JOIN roles r ON r.id_rol = ru.id_rol AND r.estado = 'ACTIVO'
         CROSS JOIN modulos m
         CROSS JOIN privilegios pr
        WHERE ru.id_usuario = $1 AND upper(r.nombre_rol) ~ ${ROL_ADMIN_SQL}
       UNION
       SELECT m.id_modulo, pr.id_privilegio
         FROM usuarios u
         CROSS JOIN modulos m
         CROSS JOIN privilegios pr
        WHERE u.id_usuario = $1 AND u.estado = 'ACTIVO' AND u.es_administrador_principal = TRUE
     )
     SELECT m.nombre_modulo AS modulo,
            array_agg(DISTINCT pr.nombre_privilegio ORDER BY pr.nombre_privilegio) AS privilegios
       FROM permisos_efectivos pe
       JOIN modulos m ON m.id_modulo = pe.id_modulo
       JOIN privilegios pr ON pr.id_privilegio = pe.id_privilegio
      GROUP BY m.nombre_modulo
      ORDER BY m.nombre_modulo`,
    [idUsuario]
  )).rows;

// ¿Tiene este rol (activo) un usuario activo? Ej. solo el DOMICILIARIO cobra el efectivo de un domicilio
const tieneRol = async (idUsuario, rol) =>
  (await query(
    `SELECT 1 FROM roles_usuario ru
       JOIN roles r ON r.id_rol = ru.id_rol AND r.estado = 'ACTIVO'
       JOIN usuarios u ON u.id_usuario = ru.id_usuario AND u.estado = 'ACTIVO'
      WHERE ru.id_usuario = $1 AND r.nombre_rol = $2 LIMIT 1`,
    [idUsuario, rol]
  )).rowCount > 0;

// Marca «Pagado» un domicilio que se cobra al entregarlo: el domiciliario o el administrador
const puedeCobrarEnPuerta = async (idUsuario) =>
  (await query(
    `SELECT 1 FROM usuarios u
      WHERE u.id_usuario = $1 AND u.estado = 'ACTIVO'
        AND (u.es_administrador_principal = TRUE OR EXISTS (
          SELECT 1 FROM roles_usuario ru JOIN roles r ON r.id_rol = ru.id_rol AND r.estado = 'ACTIVO'
           WHERE ru.id_usuario = u.id_usuario AND (r.nombre_rol = 'DOMICILIARIO' OR upper(r.nombre_rol) ~ ${ROL_ADMIN_SQL})))
      LIMIT 1`,
    [idUsuario]
  )).rowCount > 0;

module.exports = { tienePermiso, permisosDeUsuario, tieneRol, puedeCobrarEnPuerta };
