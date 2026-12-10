const bcrypt = require('bcryptjs');
const { exigirDatosUnicos } = require('../utils/datosUnicos');
const jwt = require('jsonwebtoken');
const env = require('../../config/env');
const { withTransaction } = require('../../config/db');
const Usuario = require('../models/usuario.model');
const Permiso = require('../models/permiso.model');
const AppError = require('../errors/AppError');
const { enviarBienvenida } = require('../utils/provisional');

const firmarToken = (u) =>
  jwt.sign(
    { correo: u.correo, ...(u.requiere_cambio_contrasena ? { requiere_cambio_contrasena: true } : {}) },
    env.jwtSecret,
    { subject: String(u.id_usuario), expiresIn: env.jwtExpiresIn }
  );

const perfilCompleto = async (id) => {
  const usuario = await Usuario.obtenerPorId(id);
  const permisos = await Permiso.permisosDeUsuario(id);
  return { usuario, permisos };
};

const crearCliente = async (d, hash) => {
  const id = await withTransaction(async (c) => {
    await exigirDatosUnicos(c, { correo: d.correo, documento: d.documento });
    const u = await Usuario.crearUsuario(c, { correo: d.correo, hash, aceptaDatos: d.acepta_datos === true });
    await Usuario.crearPersona(c, { id_usuario: u.id_usuario, ...d, tipo: 'CLIENTE' });
    if (!(await Usuario.reemplazarRoles(c, u.id_usuario, ['CLIENTE']))) {
      throw AppError.badRequest('El rol CLIENTE no existe. Ejecuta npm run db:seed');
    }
    return u.id_usuario;
  });
  try {
    await enviarBienvenida({ para: d.correo, nombre: d.nombre });
  } catch (error) {
    const codigo = typeof error?.code === 'string'
      ? error.code
      : Number.isInteger(error?.statusCode)
        ? `SMTP_${error.statusCode}`
        : 'UNKNOWN';
    console.error('La cuenta se creó, pero falló el envío del correo de bienvenida.', { codigo });
  }
  return { token: firmarToken({ id_usuario: id, correo: d.correo }), ...(await perfilCompleto(id)) };
};

// Registro público para consumidores existentes.
const registrar = async (d) => crearCliente(d, await bcrypt.hash(d.contrasena, 10));

// Registro confirmado por correo: la contraseña ya está hasheada al guardar el código temporal.
const registrarVerificado = async (d) => crearCliente(d, d.contrasena_hash);

const MAX_INTENTOS = 10;
const MINUTOS_BLOQUEO = 15;
const mensajeBloqueo = (hasta) => {
  const min = Math.max(1, Math.ceil((new Date(hasta) - Date.now()) / 60000));
  return `Tu cuenta está bloqueada por ${MAX_INTENTOS} intentos fallidos. Intenta de nuevo en ${min} minuto${min === 1 ? '' : 's'}.`;
};

const login = async ({ correo, contrasena }) => {
  const u = await Usuario.obtenerParaLogin(correo);
  if (u?.bloqueado_hasta && new Date(u.bloqueado_hasta) > new Date()) throw AppError.forbidden(mensajeBloqueo(u.bloqueado_hasta));
  // Mismo mensaje para "no existe" y "clave incorrecta": no revela qué correos están registrados.
  const ok = u && (await bcrypt.compare(contrasena, u.contrasena));
  if (!ok) {
    const r = u && (await Usuario.registrarIntentoFallido(u.id_usuario, MAX_INTENTOS, MINUTOS_BLOQUEO));
    if (r?.bloqueado_hasta && new Date(r.bloqueado_hasta) > new Date()) throw AppError.forbidden(mensajeBloqueo(r.bloqueado_hasta));
    throw AppError.unauthorized('Correo o contraseña incorrectos');
  }
  if (u.intentos_fallidos || u.bloqueado_hasta) await Usuario.reiniciarIntentos(u.id_usuario);
  if (u.estado !== 'ACTIVO') throw AppError.forbidden('Tu usuario está inactivo');
  return {
    token: firmarToken(u),
    ...(await perfilCompleto(u.id_usuario)),
    requiere_cambio_contrasena: Boolean(u.requiere_cambio_contrasena),
  };
};

const me = async (id) => {
  const p = await perfilCompleto(id);
  if (!p.usuario || p.usuario.estado !== 'ACTIVO') throw AppError.unauthorized('Usuario inactivo o inexistente');
  return p;
};

const actualizarPerfil = async (id, d) => {
  await exigirDatosUnicos(null, { documento: d.documento, idUsuario: id });
  await Usuario.actualizarPerfil(id, d);
  return me(id);
};

const cambiarContrasena = async (id, { actual, nueva }) => {
  const hash = await Usuario.obtenerHash(id);
  if (!hash || !(await bcrypt.compare(actual, hash))) throw AppError.badRequest('La contraseña actual es incorrecta');
  if (actual === nueva) throw AppError.badRequest('La nueva contraseña debe ser diferente a la actual');
  await Usuario.cambiarContrasena(id, await bcrypt.hash(nueva, 10));
};

const cambiarContrasenaInicial = async (id, { nueva }) => {
  const usuario = await Usuario.obtenerPorId(id);
  if (!usuario || !usuario.requiere_cambio_contrasena) {
    throw AppError.badRequest('Esta cuenta no requiere un cambio inicial de contraseña.');
  }
  const hash = await bcrypt.hash(nueva, 10);
  const result = await withTransaction((c) => Usuario.cambiarContrasenaInicial(c, id, hash));
  if (!result.rowCount) {
    throw AppError.badRequest('Esta cuenta no requiere un cambio inicial de contraseña.');
  }
  const actualizado = await Usuario.obtenerPorId(id);
  return { token: firmarToken(actualizado) };
};

module.exports = { registrar, registrarVerificado, login, me, actualizarPerfil, cambiarContrasena, cambiarContrasenaInicial };
