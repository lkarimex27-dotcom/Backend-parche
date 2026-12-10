// Lo que el cliente pidió quitar («Sin cebolla») no se descuenta del inventario al producir
const { necesidades, sinEnNota } = require('../src/services/produccionEstado.service');

const receta = (insumo, cantidad, medida) =>
  ({ producto: 'hamburguesa sencilla', insumo, cantidad, medida, base: medida, unidades_paquete: null, contenido_unidad: null });
const client = {
  query: jest.fn(async (sql) => ({
    rows: /JOIN fichas_tecnicas/.test(sql) ? [receta('Pan', 1, 'und'), receta('Carne', 120, 'g'), receta('Cebolla', 20, 'g'), receta('Tomate', 15, 'g')] : [],
  })),
};
// Fila de una orden de producción: [13] = sus líneas (JSON)
const orden = (nota) => {
  const fila = Array(17).fill('');
  fila[13] = JSON.stringify([{ id: 'l1', name: 'Hamburguesa Sencilla', quantity: 2, ...(nota ? { note: nota } : {}) }]);
  return fila;
};
const cantidades = (m) => Object.fromEntries([...m.values()].map((v) => [v.insumo, v.cantidad]));

test('lee lo que se quitó de la nota de cocina', () => {
  expect(sinEnNota('Sin cebolla, Tomate · bien asada')).toEqual(['cebolla', 'tomate']);
  expect(sinEnNota('bien asada')).toEqual([]);
});

test('sin nota se descuenta toda la receta', async () => {
  expect(cantidades(await necesidades(client, orden()))).toEqual({ Pan: 2, Carne: 240, Cebolla: 40, Tomate: 30 });
});

test('lo que el cliente quitó no se descuenta; lo demás sí', async () => {
  expect(cantidades(await necesidades(client, orden('Sin cebolla, tomate · bien asada')))).toEqual({ Pan: 2, Carne: 240 });
});
