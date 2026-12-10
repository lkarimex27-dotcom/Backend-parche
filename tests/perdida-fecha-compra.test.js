// Una pérdida no puede ser anterior a la compra de la que salió
jest.mock('../config/db', () => ({ withTransaction: jest.fn((fn) => fn({})) }));
jest.mock('../src/models/perdida.model');
jest.mock('../src/models/compra.model');
jest.mock('../src/models/stock.model', () => ({ marcar: jest.fn(), ajustar: jest.fn(async () => true), retirar: jest.fn() }));

const Perdida = require('../src/models/perdida.model');
const Compra = require('../src/models/compra.model');
const service = require('../src/services/perdida.service');

beforeEach(() => {
  jest.clearAllMocks();
  Compra.obtenerPorId.mockResolvedValue({ id_compra: 3, fecha: '2026-12-01' });
  Perdida.crear.mockResolvedValue(8);
  Perdida.obtenerPorId.mockResolvedValue({ id_perdida: 8, estado: 'REGISTRADA', id_compra: 3, fecha: '2026-12-05', cantidad: 1, id_insumo_producto: 9 });
});

describe('fecha de la pérdida frente a la compra', () => {
  const datos = (fecha) => ({ id_insumo_producto: 9, cantidad: 1, motivo: 'Deterioro', fecha, id_compra: 3 });

  it('rechaza una fecha anterior a la compra', async () => {
    await expect(service.crear(datos('2026-11-30'), 1)).rejects.toThrow(/anterior a la de la compra/);
    expect(Perdida.crear).not.toHaveBeenCalled();
  });

  it('acepta el mismo día de la compra', async () => {
    await expect(service.crear(datos('2026-12-01'), 1)).resolves.toBeTruthy();
  });

  it('al editar sin mandar la compra, usa la compra guardada', async () => {
    await expect(service.actualizar(8, { id_insumo_producto: 9, cantidad: 1, motivo: 'Deterioro', fecha: '2026-11-01' })).rejects.toThrow(/anterior/);
  });

  it('una pérdida vieja sin id_compra usa la fecha de su observación', async () => {
    const d = { id_insumo_producto: 9, cantidad: 1, motivo: 'x', fecha: '2026-10-01', observacion: 'Compra a Postobón del 17 de octubre de 2026' };
    await expect(service.crear(d, 1)).rejects.toThrow(/2026-10-17/);
  });
});
