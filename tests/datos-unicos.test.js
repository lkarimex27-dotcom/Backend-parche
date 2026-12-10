// Correo y documento únicos: se revisan antes de guardar, con un mensaje claro, y nada se crea si están en uso
jest.mock('../config/db', () => ({ withTransaction: (fn) => fn({}) }));
jest.mock('../src/models/usuario.model', () => ({
  datosEnUso: jest.fn(async () => ({ correo: false, documento: false })),
  crearUsuario: jest.fn(async () => ({ id_usuario: 9 })),
  crearPersona: jest.fn(async () => undefined),
  reemplazarRoles: jest.fn(async () => true),
  obtenerPorId: jest.fn(async () => ({ id_usuario: 9, roles: ['CLIENTE'] })),
  actualizarPerfil: jest.fn(async () => undefined),
}));
jest.mock('../src/models/permiso.model', () => ({ permisosDeUsuario: jest.fn(async () => []), tienePermiso: jest.fn(async () => true) }));
jest.mock('../src/utils/provisional', () => ({
  contrasenaProvisional: () => 'Prov1sional!',
  enviarProvisional: jest.fn(async () => undefined),
  enviarBienvenida: jest.fn(async () => undefined),
}));

const Usuario = require('../src/models/usuario.model');
const { correo } = require('../src/validators/common.validator');
const usuarios = require('../src/services/usuario.service');
const auth = require('../src/services/auth.service');

const nuevo = { correo: 'ana@correo.com', nombre: 'Ana', documento: '1020304050', roles: ['EMPLEADO'] };

beforeEach(() => jest.clearAllMocks());

test('el correo se guarda en minúsculas y sin espacios', () => {
  expect(correo.parse('  Ana.Ruiz@Correo.COM ')).toBe('ana.ruiz@correo.com');
});

test('un correo que ya es de otra cuenta se rechaza antes de crear nada', async () => {
  Usuario.datosEnUso.mockResolvedValueOnce({ correo: true, documento: false });
  await expect(usuarios.crear(nuevo, 1)).rejects.toMatchObject({ statusCode: 409, message: 'Ya existe una cuenta con este correo.' });
  expect(Usuario.crearUsuario).not.toHaveBeenCalled();
});

test('una cédula que ya es de otra persona se rechaza (también en el registro de la tienda)', async () => {
  Usuario.datosEnUso.mockResolvedValue({ correo: false, documento: true });
  const mensaje = 'Ya hay una persona registrada con este número de documento.';
  await expect(usuarios.crear(nuevo, 1)).rejects.toMatchObject({ statusCode: 409, message: mensaje });
  await expect(auth.registrar({ ...nuevo, contrasena: 'Clave123!' })).rejects.toMatchObject({ message: mensaje });
  expect(Usuario.crearUsuario).not.toHaveBeenCalled();
  Usuario.datosEnUso.mockResolvedValue({ correo: false, documento: false });
});

test('al editar, sus propios datos no cuentan como repetidos', async () => {
  Usuario.obtenerPorId.mockResolvedValue({ id_usuario: 5, roles: ['EMPLEADO'] });
  Usuario.actualizarUsuario = jest.fn(async () => undefined);
  Usuario.actualizarPersona = jest.fn(async () => undefined);
  jest.spyOn(require('../src/models/auditoria.model'), 'registrar').mockResolvedValue(undefined);
  await usuarios.actualizar(5, { correo: 'ana@correo.com', documento: '1020304050' }, 1);
  expect(Usuario.datosEnUso).toHaveBeenCalledWith(expect.anything(), { correo: 'ana@correo.com', documento: '1020304050', idUsuario: 5 });
});
