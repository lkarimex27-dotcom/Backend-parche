// Un proveedor se elimina solo si no tiene compras; si tiene, se desactiva (PATCH estado)
jest.mock('../src/models/proveedor.model', () => ({ comprasDe: jest.fn(), eliminar: jest.fn(async () => true) }));
const Proveedor = require('../src/models/proveedor.model');
const service = require('../src/services/proveedor.service');

describe('Eliminar proveedor', () => {
  beforeEach(() => jest.clearAllMocks());

  it('sin compras se borra', async () => {
    Proveedor.comprasDe.mockResolvedValue(0);
    await service.eliminar(4);
    expect(Proveedor.eliminar).toHaveBeenCalledWith(4);
  });

  it('con compras no se borra y dice cuántas tiene', async () => {
    Proveedor.comprasDe.mockResolvedValue(3);
    await expect(service.eliminar(4)).rejects.toMatchObject({ statusCode: 409, message: 'No se puede eliminar: tiene 3 compras. Puedes desactivarlo.' });
    expect(Proveedor.eliminar).not.toHaveBeenCalled();
  });

  it('uno que no existe da 404', async () => {
    Proveedor.comprasDe.mockResolvedValue(null);
    await expect(service.eliminar(99)).rejects.toMatchObject({ statusCode: 404 });
  });
});
