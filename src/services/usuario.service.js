const bcrypt = require('bcryptjs');
const env = require('../../config/env');
const Usuario = require('../models/usuario.model');
const { withTransaction } = require('../../config/db');
const AppError = require('../errors/AppError');
const Auditoria = require('../models/auditoria.model');
const Permiso = require('../models/permiso.model');
const { contrasenaProvisional, enviarProvisional } = require('../utils/provisional');
const { exigirDatosUnicos } = require('../utils/datosUnicos');

const ROUNDS = 10;

const listar = (filtros) => Usuario.listar(filtros);

const obtener = async (id) => {
  const u = await Usuario.obtenerPorId(id);
  if (!u) throw AppError.notFound('Usuario no encontrado');
  return u;
};

const asegurarRoles = (ok) => {
  if (!ok) throw AppError.badRequest('Alguno de los roles indicados no existe');
};

const esSuperAdmin = (correo) => String(correo || '').trim().toLowerCase() === env.superAdminEmail;

const normalizarRol = (rol) =>
  rol.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-zA-Z0-9]+/g, '_').toUpperCase();

// Dar o quitar el rol Administrador es dar todos los permisos: exige poder editar roles, no solo usuarios (B2)
const tieneAdmin = (roles) => (roles || []).some((rol) => normalizarRol(rol) === 'ADMINISTRADOR');
const exigirPermisoDeRoles = async (idQuienEdita) => {
  if (!(await Permiso.tienePermiso(idQuienEdita, 'ROLES_PERMISOS', 'EDITAR'))) {
    throw AppError.forbidden('Solo quien puede editar roles y permisos puede dar o quitar el rol Administrador.');
  }
};

const crear = async (d, idQuienCrea) => {
  if (tieneAdmin(d.roles)) await exigirPermisoDeRoles(idQuienCrea);
  const esCliente = d.roles.every((rol) => normalizarRol(rol) === 'CLIENTE');
  if (!esCliente && normalizarRol(d.tipo_documento || '') === 'TARJETA_DE_IDENTIDAD') {
    throw AppError.badRequest('La tarjeta de identidad solo está permitida para clientes.');
  }
  // Todo usuario creado por el administrador recibe una contraseña provisional por correo
  // (un cliente puede traer la suya); al entrar por primera vez debe cambiarla
  const contrasenaInicial = (esCliente && d.contrasena) || contrasenaProvisional();
  const requiereCambioContrasena = !esCliente || !d.contrasena;
  const hash = await bcrypt.hash(contrasenaInicial, ROUNDS);
  const id = await withTransaction(async (c) => {
    await exigirDatosUnicos(c, { correo: d.correo, documento: d.documento });
    const u = await Usuario.crearUsuario(c, {
      correo: d.correo,
      hash,
      estado: d.estado,
      requiereCambioContrasena,
      // Solo admin@minifood.com es superadministrador; cualquier otro administrador es normal
      esAdministradorPrincipal: esSuperAdmin(d.correo),
    });
    // Con rol Cliente es una persona tipo CLIENTE: así aparece también en el módulo Clientes
    await Usuario.crearPersona(c, { id_usuario: u.id_usuario, ...d, ...(esCliente ? { tipo: 'CLIENTE' } : {}) });
    asegurarRoles(await Usuario.reemplazarRoles(c, u.id_usuario, d.roles));
    if (requiereCambioContrasena) {
      await enviarProvisional({ para: d.correo, nombre: d.nombre, contrasena: contrasenaInicial });
    }
    return u.id_usuario;
  });
  return obtener(id);
};

const actualizar = async (id, d, idQuienEdita) => {
  if (id === idQuienEdita && d.estado === 'INACTIVO') throw AppError.badRequest('No puedes desactivar tu propio usuario');
  const usuario = await obtener(id);
  const roles = d.roles || usuario.roles || [];
  if (
    !roles.some((rol) => normalizarRol(rol) === 'CLIENTE') &&
    normalizarRol(d.tipo_documento || usuario.tipo_documento || '') === 'TARJETA_DE_IDENTIDAD'
  ) {
    throw AppError.badRequest('La tarjeta de identidad solo está permitida para clientes.');
  }
  if (usuario.es_administrador_principal) {
    const conservaRolAdministrador = !d.roles ||
      d.roles.some((rol) => normalizarRol(rol) === 'ADMINISTRADOR');
    if (!conservaRolAdministrador || d.estado === 'INACTIVO') {
      throw AppError.badRequest('El superadministrador no se puede desactivar ni quitar del rol Administrador.');
    }
    if (d.correo !== undefined && !esSuperAdmin(d.correo)) {
      throw AppError.badRequest(`El correo del superadministrador siempre es ${env.superAdminEmail}.`);
    }
  }
  if (d.roles && tieneAdmin(d.roles) !== tieneAdmin(usuario.roles)) await exigirPermisoDeRoles(idQuienEdita);

  await withTransaction(async (c) => {
    await exigirDatosUnicos(c, { correo: d.correo, documento: d.documento, idUsuario: id });
    await Usuario.actualizarUsuario(c, id, { correo: d.correo, estado: d.estado });
    await Usuario.actualizarPersona(c, id, d);
    if (d.roles) asegurarRoles(await Usuario.reemplazarRoles(c, id, d.roles));
    await Auditoria.registrar(c, cambios(usuario, d, id, idQuienEdita));
  });
  return obtener(id);
};

// Campos que quedan en el historial del usuario
const AUDITADOS = ['correo', 'estado', 'nombre', 'tipo_documento', 'documento', 'telefono', 'direccion', 'barrio', 'telefono_emergencia', 'roles'];
const texto = (v) => (v === undefined || v === null ? null : Array.isArray(v) ? [...v].sort().join(', ') : String(v));
const cambios = (antes, d, id, porQuien) =>
  AUDITADOS.filter((k) => d[k] !== undefined && texto(d[k]) !== texto(antes[k]))
    .map((k) => ({ id_usuario: id, campo: k, valor_anterior: texto(antes[k]), valor_nuevo: texto(d[k]), cambiado_por: porQuien ?? null }));

const historial = async (id) => {
  await obtener(id);
  return Auditoria.listarDeUsuario(id);
};

const eliminar = async (id, idQuienElimina) => {
  if (id === idQuienElimina) throw AppError.badRequest('No puedes eliminar tu propio usuario activo.');
  await withTransaction(async (c) => {
    const usuario = await Usuario.obtenerPorId(id, c);
    if (!usuario) throw AppError.notFound('Usuario no encontrado');
    if (usuario.es_administrador_principal) {
      throw AppError.badRequest('El superadministrador no se puede eliminar.');
    }
    const principal = await Usuario.obtenerAdministradorPrincipal(c);
    if (!principal) {
      throw AppError.badRequest('No existe el superadministrador para recibir los registros.');
    }
    await Usuario.reasignarRegistros(
      c,
      id,
      principal.id_usuario,
      usuario.nombre || '',
      principal.nombre || ''
    );
    if (!(await Usuario.eliminar(c, id))) throw AppError.notFound('Usuario no encontrado');
  });
};

module.exports = { listar, obtener, crear, actualizar, eliminar, historial };
