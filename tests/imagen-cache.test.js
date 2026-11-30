jest.mock('../src/models/insumoProducto.model', () => ({ obtenerImagen: jest.fn() }));
const Modelo = require('../src/models/insumoProducto.model');
const { imagen } = require('../src/services/insumoProducto.service');

test('cada foto se lee de la base una sola vez', async () => {
  Modelo.obtenerImagen.mockResolvedValue(`data:image/png;base64,${Buffer.from('foto').toString('base64')}`);
  const a = await imagen(7);
  const b = await imagen('7');
  expect(a.tipo).toBe('image/png');
  expect(b.bytes.toString()).toBe('foto');
  expect(Modelo.obtenerImagen).toHaveBeenCalledTimes(1);
});

test('una imagen que no existe sigue dando 404 y no se guarda', async () => {
  Modelo.obtenerImagen.mockResolvedValue(null);
  await expect(imagen(99)).rejects.toThrow('Imagen no encontrada');
  await expect(imagen(99)).rejects.toThrow('Imagen no encontrada');
  expect(Modelo.obtenerImagen).toHaveBeenCalledWith(99);
});
