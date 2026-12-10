const { pool } = require('../../config/db');

const exec = (c) => c || pool; // permite usar un client de transacción

const SELECT = `
  SELECT u.id_usuario, u.correo, u.estado, u.es_administrador_principal, u.requiere_cambio_contrasena,
         pe.id_persona, pe.nombre, pe.tipo_documento, pe.documento, pe.tipo AS tipo_persona,
         pe.telefono, pe.direcciones, pe.direccion, pe.barrio, pe.telefono_emergencia, pe.correo AS correo_personal,
         COALESCE((SELECT array_agg(r.nombre_rol ORDER BY r.nombre_rol)
                     FROM roles_usuario ru JOIN roles r ON r.id_rol = ru.id_rol
                    WHERE ru.id_usuario = u.id_usuario), '{}') AS roles
    FROM usuarios u
    LEFT JOIN personas pe ON pe.id_usuario = u.id_usuario`;

const listar = async ({ rol, estado } = {}) => {
  const where = [];
  const params = [];
  if (rol) {
    params.push(rol);
    where.push(`EXISTS (SELECT 1 FROM roles_usuario ru JOIN roles r ON r.id_rol = ru.id_rol
                         WHERE ru.id_usuario = u.id_usuario AND r.nombre_rol = $${params.length})`);
  }
  if (estado) { params.push(estado); where.push(`u.estado = $${params.length}`); }
  const sql = `${SELECT} ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY u.id_usuario`;
  return (await pool.query(sql, params)).rows;
};

const obtenerPorId = async (id, c) =>
  (await exec(c).query(`${SELECT} WHERE u.id_usuario = $1`, [id])).rows[0] || null;

// Incluye el hash de la contraseña: SOLO para el login. Nunca devolver al cliente.
const obtenerParaLogin = async (correo) =>
  (await pool.query(
    `SELECT id_usuario, correo, contrasena, estado, requiere_cambio_contrasena, intentos_fallidos, bloqueado_hasta
       FROM usuarios WHERE lower(correo) = lower($1)`,
    [correo]
  )).rows[0] || null;

// Suma un intento fallido; al llegar al máximo bloquea la cuenta y reinicia el contador para después del bloqueo
const registrarIntentoFallido = async (id, maximo, minutos) =>
  (await pool.query(
    `UPDATE usuarios
        SET bloqueado_hasta   = CASE WHEN intentos_fallidos + 1 >= $2 THEN now() + make_interval(mins => $3) ELSE bloqueado_hasta END,
            intentos_fallidos = CASE WHEN intentos_fallidos + 1 >= $2 THEN 0 ELSE intentos_fallidos + 1 END
      WHERE id_usuario = $1
      RETURNING intentos_fallidos, bloqueado_hasta`,
    [id, maximo, minutos]
  )).rows[0] || null;

const reiniciarIntentos = (id) =>
  pool.query('UPDATE usuarios SET intentos_fallidos = 0, bloqueado_hasta = NULL WHERE id_usuario = $1', [id]);

// Solo el estado: lo consulta authenticate en cada petición
const obtenerEstado = async (id) =>
  (await pool.query('SELECT estado FROM usuarios WHERE id_usuario = $1', [id])).rows[0]?.estado || null;

// Persona (con o sin cuenta) que ya tiene ese documento: el documento es único en personas
const documentoEnUso = async (documento) =>
  !!documento && (await pool.query('SELECT 1 FROM personas WHERE documento = $1 LIMIT 1', [String(documento).trim()])).rowCount > 0;

// ¿El correo ya es de otra cuenta o el documento de otra persona? (sin contar a quien se está editando)
const datosEnUso = async (c, { correo = null, documento = null, idUsuario = null, idPersona = null }) =>
  (await exec(c).query(
    `SELECT EXISTS (SELECT 1 FROM usuarios
                     WHERE $1::text IS NOT NULL AND lower(correo) = lower($1)
                       AND ($3::bigint IS NULL OR id_usuario <> $3)) AS correo,
            EXISTS (SELECT 1 FROM personas
                     WHERE $2::text IS NOT NULL AND documento = $2
                       AND NOT (($3::bigint IS NOT NULL AND id_usuario IS NOT DISTINCT FROM $3)
                             OR ($4::bigint IS NOT NULL AND id_persona = $4))) AS documento`,
    [correo ? String(correo).trim() : null, documento ? String(documento).trim() : null, idUsuario, idPersona]
  )).rows[0] ?? {};

// aceptaDatos: aceptó la política de tratamiento de datos (Ley 1581) al registrarse; se guarda la fecha
const crearUsuario = async (c, { correo, hash, estado, requiereCambioContrasena = false, esAdministradorPrincipal = false, aceptaDatos = false }) =>
  (await exec(c).query(
    `INSERT INTO usuarios (correo, contrasena, estado, requiere_cambio_contrasena, es_administrador_principal, acepta_datos_en)
     VALUES ($1, $2, COALESCE($3, 'ACTIVO'), $4, $5, CASE WHEN $6::boolean THEN CURRENT_TIMESTAMP END)
     RETURNING id_usuario`,
    [correo, hash, estado ?? null, requiereCambioContrasena, esAdministradorPrincipal, aceptaDatos]
  )).rows[0];

const crearPersona = async (c, { id_usuario, nombre, tipo_documento, documento, tipo, telefono, barrio, direccion, telefono_emergencia, correo_personal }) =>
  (await exec(c).query(
    `INSERT INTO personas (id_usuario, nombre, tipo_documento, documento, tipo, telefono, barrio, direccion, telefono_emergencia, correo)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING id_persona`,
    [id_usuario, nombre, tipo_documento ?? null, documento ?? null, tipo ?? null,
     telefono ?? null, barrio ?? null, direccion ?? null, telefono_emergencia ?? null, correo_personal ?? null]
  )).rows[0];

const actualizarUsuario = async (c, id, { correo, hash, estado }) =>
  exec(c).query(
    `UPDATE usuarios SET correo = COALESCE($2, correo), contrasena = COALESCE($3, contrasena),
                         estado = COALESCE($4, estado)
      WHERE id_usuario = $1`,
    [id, correo ?? null, hash ?? null, estado ?? null]
  );

const actualizarPersona = async (c, id, { nombre, tipo_documento, documento, tipo, telefono, barrio, direccion, telefono_emergencia, correo_personal }) =>
  exec(c).query(
    `UPDATE personas SET nombre = COALESCE($2, nombre), tipo_documento = COALESCE($3, tipo_documento),
                         documento = COALESCE($4, documento), tipo = COALESCE($5, tipo),
                         telefono = COALESCE($6, telefono), barrio = COALESCE($7, barrio),
                         direccion = COALESCE($8, direccion),
                         -- el de emergencia es opcional: "" lo borra
                         telefono_emergencia = CASE WHEN $9::text IS NULL THEN telefono_emergencia ELSE NULLIF($9::text, '') END,
                         -- correo personal del empleado (opcional; "" lo borra). El de acceso está en usuarios
                         correo = CASE WHEN $10::text IS NULL THEN correo ELSE NULLIF($10::text, '') END
      WHERE id_usuario = $1`,
    [id, nombre ?? null, tipo_documento ?? null, documento ?? null, tipo ?? null,
     telefono ?? null, barrio ?? null, direccion ?? null, telefono_emergencia ?? null, correo_personal ?? null]
  );

// Reemplaza los roles del usuario por los indicados (por nombre). Devuelve false si algún rol no existe.
const reemplazarRoles = async (c, idUsuario, nombres) => {
  const unicos = [...new Set(nombres)];
  await c.query('DELETE FROM roles_usuario WHERE id_usuario = $1', [idUsuario]);
  if (!unicos.length) return true;
  const r = await c.query(
    `INSERT INTO roles_usuario (id_usuario, id_rol)
     SELECT $1, id_rol FROM roles WHERE nombre_rol = ANY($2::text[])`,
    [idUsuario, unicos]
  );
  return r.rowCount === unicos.length;
};

// Datos que el usuario edita en su perfil (solo los enviados)
const actualizarPerfil = async (id, d) => {
  const campos = ['nombre', 'tipo_documento', 'documento', 'telefono'].filter((k) => d[k] !== undefined);
  const valores = campos.map((k) => d[k]);
  if (d.direcciones !== undefined) {
    campos.push('direcciones', 'direccion');
    valores.push(JSON.stringify(d.direcciones), d.direcciones[0] ?? null);
  }
  if (!campos.length) return;
  await pool.query(
    `UPDATE personas SET ${campos.map((k, i) => `${k} = $${i + 2}`).join(', ')} WHERE id_usuario = $1`,
    [id, ...valores]
  );
};

// Una contraseña elegida por el usuario (cambio o recuperación) reemplaza la provisional
const cambiarContrasena = (id, hash) =>
  pool.query('UPDATE usuarios SET contrasena = $2, requiere_cambio_contrasena = FALSE WHERE id_usuario = $1', [id, hash]);

const cambiarContrasenaInicial = (c, id, hash) =>
  exec(c).query(
    `UPDATE usuarios
        SET contrasena = $2, requiere_cambio_contrasena = FALSE
      WHERE id_usuario = $1 AND requiere_cambio_contrasena = TRUE`,
    [id, hash]
  );
const obtenerHash = async (id) =>
  (await pool.query('SELECT contrasena FROM usuarios WHERE id_usuario = $1', [id])).rows[0]?.contrasena ?? null;

const obtenerAdministradorPrincipal = async (c) =>
  (await exec(c).query(
    `SELECT u.id_usuario, pe.nombre
       FROM usuarios u
       LEFT JOIN personas pe ON pe.id_usuario = u.id_usuario
      WHERE u.es_administrador_principal = TRUE
      FOR UPDATE OF u`
  )).rows[0] || null;

const reasignarRegistros = async (c, idUsuario, idPrincipal, nombreUsuario, nombrePrincipal) => {
  await c.query(
    `UPDATE ventas
        SET datos_panel = jsonb_set(datos_panel, '{1}', to_jsonb($1::text), FALSE)
      WHERE id_usuario = $3
        AND datos_panel IS NOT NULL
        AND datos_panel->>1 = $2`,
    [nombrePrincipal, nombreUsuario, idUsuario]
  );
  await c.query('UPDATE ventas SET id_usuario = $1 WHERE id_usuario = $2', [idPrincipal, idUsuario]);
  await c.query('UPDATE producto_no_conforme SET id_usuario = $1 WHERE id_usuario = $2', [idPrincipal, idUsuario]);
  await c.query('UPDATE perdidas_insumos SET id_usuario = $1 WHERE id_usuario = $2', [idPrincipal, idUsuario]);
  await c.query('UPDATE pedidos SET id_cliente = $1 WHERE id_cliente = $2', [idPrincipal, idUsuario]);
  await c.query('UPDATE pedidos SET id_domiciliario = $1 WHERE id_domiciliario = $2', [idPrincipal, idUsuario]);
  await c.query('UPDATE historial_estados_pedido SET id_usuario = $1 WHERE id_usuario = $2', [idPrincipal, idUsuario]);
  await c.query('UPDATE devoluciones SET id_usuario = $1 WHERE id_usuario = $2', [idPrincipal, idUsuario]);
  await c.query('UPDATE consumos_produccion SET id_usuario = $1 WHERE id_usuario = $2', [idPrincipal, idUsuario]);
};

const eliminar = async (c, id) => {
  await exec(c).query('DELETE FROM roles_usuario WHERE id_usuario = $1', [id]);
  await exec(c).query('DELETE FROM personas WHERE id_usuario = $1', [id]);
  return (await exec(c).query('DELETE FROM usuarios WHERE id_usuario = $1', [id])).rowCount > 0;
};

module.exports = {
  actualizarPerfil, cambiarContrasena, cambiarContrasenaInicial, obtenerHash,
  listar, obtenerPorId, obtenerParaLogin, registrarIntentoFallido, reiniciarIntentos, obtenerEstado, documentoEnUso, datosEnUso, crearUsuario, crearPersona,
  actualizarUsuario, actualizarPersona, reemplazarRoles, obtenerAdministradorPrincipal,
  reasignarRegistros, eliminar,
};
