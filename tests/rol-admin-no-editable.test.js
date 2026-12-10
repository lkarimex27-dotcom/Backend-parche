// El rol de administrador (se llame ADMINISTRADOR o ADMINISTRADORAS) no se edita, desactiva, cambia de permisos ni
// elimina; y ningún otro rol puede tomar ese nombre (tendría todos los permisos)
jest.mock('../config/db', () => ({ withTransaction: (fn) => fn({}) }));
jest.mock('../src/models/rol.model', () => ({
  obtenerPorId: jest.fn(),
  actualizar: jest.fn(async (id, d) => ({ id_rol: id, ...d })),
  permisosDeRol: jest.fn(async () => []),
  reemplazarPermisos: jest.fn(async () => true),
  contarUsuarios: jest.fn(async () => 0),
  eliminar: jest.fn(),
  crear: jest.fn(async (d) => d),
}));
const Rol = require('../src/models/rol.model');
const roles = require('../src/services/rol.service');
const { esRolAdmin } = require('../src/utils/rolAdmin');

beforeEach(() => jest.clearAllMocks());

test('reconoce el rol de administrador en sus variantes, y solo esas', () => {
  for (const n of ['ADMINISTRADOR', 'Administradoras', ' administradora ', 'ADMINISTRADORES']) expect(esRolAdmin(n)).toBe(true);
  for (const n of ['EMPLEADO', 'ADMIN', 'ADMINISTRADOR DE TIENDA', 'SUBADMINISTRADOR']) expect(esRolAdmin(n)).toBe(false);
});

test('el rol ADMINISTRADORAS no se edita, desactiva, cambia de permisos ni elimina', async () => {
  Rol.obtenerPorId.mockResolvedValue({ id_rol: 11, nombre_rol: 'ADMINISTRADORAS', estado: 'INACTIVO' });
  await expect(roles.actualizar(11, { estado: 'INACTIVO' })).rejects.toMatchObject({ statusCode: 403 });
  await expect(roles.reemplazarPermisos(11, { permisos: [] })).rejects.toMatchObject({ statusCode: 403 });
  await expect(roles.eliminar(11)).rejects.toMatchObject({ statusCode: 403 });
  expect(Rol.actualizar).not.toHaveBeenCalled();
  expect(Rol.reemplazarPermisos).not.toHaveBeenCalled();
  expect(Rol.eliminar).not.toHaveBeenCalled();
});

test('otro rol no puede llamarse como el de administrador; los demás roles sí se editan', async () => {
  await expect(roles.crear({ nombre_rol: 'ADMINISTRADORA' })).rejects.toMatchObject({ statusCode: 409 });
  Rol.obtenerPorId.mockResolvedValue({ id_rol: 12, nombre_rol: 'EMPLEADO', estado: 'ACTIVO' });
  await expect(roles.actualizar(12, { nombre_rol: 'ADMINISTRADORES' })).rejects.toMatchObject({ statusCode: 409 });
  await expect(roles.actualizar(12, { nombre_rol: 'EMPLEADOS' })).resolves.toMatchObject({ nombre_rol: 'EMPLEADOS' });
});
