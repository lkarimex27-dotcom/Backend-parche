// Precios de las líneas del panel: salen de la base; al editar, lo que ya estaba conserva su precio
const { repreciar } = require('../src/utils/preciosPanel');
const { pedidos_panel } = require('../config/panel.modulos');

const db = { query: jest.fn(async () => ({ rows: [{ nombre: 'Mini', precio: 6000, tipo: 'PRODUCTO' }, { nombre: 'Gaseosa', precio: 3000, tipo: 'PRODUCTO' }] })) };
const json = (...l) => JSON.stringify(l);

describe('precios del panel', () => {
  it('reemplaza el precio del navegador por el de la base (sin importar tildes ni mayúsculas)', async () => {
    const r = await repreciar(json({ product: 'míni', quantity: 2, unitPrice: 1 }), null, db);
    expect(r.total).toBe(12000);
    expect(JSON.parse(r.json)[0].unitPrice).toBe(6000);
  });

  it('al editar, un producto que ya estaba conserva su precio guardado y uno nuevo toma el de la base', async () => {
    const r = await repreciar(
      json({ product: 'Mini', quantity: 1, unitPrice: 1 }, { product: 'Gaseosa', quantity: 1, unitPrice: 1 }),
      json({ product: 'Mini', quantity: 1, unitPrice: 5000 }),
      db,
    );
    expect(r.total).toBe(8000);
  });

  it('pedido del panel: el total es la suma de sus líneas, no el que manda el navegador', async () => {
    const fila = ['PED-P-1', 'Camila', '2 Mini', 'Local', 'Efectivo', '', 1, 'Recibido', 'Pendiente', '', json({ product: 'Mini', quantity: 2, unitPrice: 1 }), ''];
    await pedidos_panel.normalizar(fila, db);
    expect(fila[6]).toBe(12000);
  });

  it('pedido del panel sin líneas: al editar queda el total guardado; al crear, 0', async () => {
    const sinLineas = () => ['PED-P-1', 'Camila', '', 'Local', 'Efectivo', '', 99999, 'Recibido', 'Pendiente', '', '[]', ''];
    const editada = sinLineas();
    await pedidos_panel.normalizar(editada, db, [...sinLineas().slice(0, 6), 15000]);
    expect(editada[6]).toBe(15000);
    const nueva = sinLineas();
    await pedidos_panel.normalizar(nueva, db);
    expect(nueva[6]).toBe(0);
  });
});
