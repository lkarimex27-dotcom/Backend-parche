const { cotizar } = require('../src/services/pedido.service');

const CATALOGO = [
  { id_insumo_producto: 1, nombre: 'Mini', precio: 13000, categoria: 'Hamburguesas' },
  { id_insumo_producto: 2, nombre: 'Queso', precio: 8000, categoria: 'Adiciones' },
  { id_insumo_producto: 3, nombre: 'Tártara', precio: 0, categoria: 'Salsas' },
  // Cada gaseosa es un producto de «Bebidas» con su precio
  { id_insumo_producto: 4, nombre: 'Gaseosa Coca-Cola (Personal)', precio: 3000, categoria: 'Bebidas' },
];

describe('cotizar (precios del pedido calculados en el servidor)', () => {
  const pedirGaseosa = (nombre, gaseosas = []) =>
    cotizar([{ producto: 'Mini', cantidad: 1, salsas: [], adiciones: [{ nombre, cantidad: 1 }] }], CATALOGO, gaseosas);

  it('limita a cuatro salsas solo las hamburguesas a domicilio', () => {
    const salsas = ['BBQ', 'Ajo', 'Tomate', 'Mostaza', 'Mayonesa'];
    const catalogo = [...CATALOGO, { nombre: 'Gran Perro', categoria: 'Perros Calientes', precio: 15000 },
      ...salsas.map((nombre) => ({ nombre, categoria: 'Salsas', precio: 0 }))];
    const linea = { producto: 'Mini', cantidad: 1, salsas, adiciones: [] };

    expect(() => cotizar([linea], catalogo, [], 'domicilio')).toThrow('admite hasta 4 salsas');
    expect(() => cotizar([{ ...linea, salsas: salsas.slice(0, 4) }], catalogo, [], 'domicilio')).not.toThrow();
    expect(() => cotizar([{ ...linea, producto: 'Gran Perro' }], catalogo, [], 'domicilio')).not.toThrow();
    for (const tipo of ['recoger', 'local']) {
      expect(() => cotizar([linea], catalogo, [], tipo)).not.toThrow();
    }
  });

  it('una gaseosa se cobra al precio de su producto', () => {
    expect(pedirGaseosa('Gaseosa Coca-Cola (Personal)')[0].detalle.adiciones[0].precio).toBe(3000);
  });

  it('no vende una gaseosa agotada ni una que no está en el menú (anulada o eliminada)', () => {
    expect(() => pedirGaseosa('Gaseosa Coca-Cola (Personal)', [{ nombre: 'Gaseosa Coca-Cola (Personal)', agotada: true }])).toThrow('no está disponible');
    expect(() => pedirGaseosa('Gaseosa Uva (Personal)')).toThrow('no está disponible');
  });

  it('no deja pedir más gaseosas que su stock, sumando todas las líneas', () => {
    const stock = [{ nombre: 'Gaseosa Coca-Cola (Personal)', agotada: false, stock: 8 }];
    const linea = (cantidad, n) => ({ producto: 'Mini', cantidad, salsas: [], adiciones: [{ nombre: 'Gaseosa Coca-Cola (Personal)', cantidad: n }] });
    expect(() => cotizar([linea(2, 4)], CATALOGO, stock)).not.toThrow();
    expect(() => cotizar([linea(1, 8), linea(1, 1)], CATALOGO, stock)).toThrow('Solo quedan 8');
  });

  it('una adición tampoco pasa de su stock comprado, y agotada no se vende', () => {
    const linea = (cantidad, n) => ({ producto: 'Mini', cantidad, salsas: [], adiciones: [{ nombre: 'Queso', cantidad: n }] });
    const stock = [{ nombre: 'Queso', agotada: false, stock: 16 }];
    expect(() => cotizar([linea(4, 4)], CATALOGO, stock)).not.toThrow();
    expect(() => cotizar([linea(1, 20)], CATALOGO, stock)).toThrow('Solo quedan 16 de «Queso». Pediste 20.');
    expect(() => cotizar([linea(1, 1)], CATALOGO, [{ nombre: 'Queso', agotada: true, stock: 0 }])).toThrow('no está disponible');
  });

  it('una bebida se pide sola mientras tenga stock (la tienda la ofrece así); agotada o sin suficiente, no', () => {
    const sola = (cantidad, gaseosas) => cotizar([{ producto: 'Gaseosa Coca-Cola (Personal)', cantidad, salsas: [], adiciones: [] }], CATALOGO, gaseosas);
    expect(sola(2, [{ nombre: 'Gaseosa Coca-Cola (Personal)', agotada: false, stock: 5 }])[0]).toMatchObject({ producto: 'Gaseosa Coca-Cola (Personal)', subtotal: 6000 });
    expect(() => sola(1, [{ nombre: 'Gaseosa Coca-Cola (Personal)', agotada: true, stock: 0 }])).toThrow('se agotó por ahora');
    expect(() => sola(6, [{ nombre: 'Gaseosa Coca-Cola (Personal)', agotada: false, stock: 5 }])).toThrow('Solo quedan 5');
  });

  it('cotiza cualquier bebida del catálogo como acompañamiento y comparte stock con la bebida suelta', () => {
    const bebidas = ['Jugo Hit', 'Gaseosa Flexi', 'Mr. Tea'].map((nombre, i) => ({
      nombre, id_insumo_producto: 10 + i, precio: 4000 + i * 1000, categoria: 'Bebidas',
    }));
    const catalogo = [...CATALOGO, ...bebidas];
    const comida = { producto: 'Mini', cantidad: 2, salsas: [], adiciones: bebidas.map(({ nombre }) => ({ nombre, cantidad: 1 })) };
    const bebidaSuelta = { producto: 'Mr. Tea', cantidad: 1, salsas: [], adiciones: [] };

    expect(cotizar([comida], catalogo)[0].subtotal).toBe(56000);
    const stock = [{ nombre: 'Mr. Tea', stock: 2, agotada: false }];
    expect(() => cotizar([comida, bebidaSuelta], catalogo, stock)).toThrow('Solo quedan 2');
  });

  it('suma producto, adiciones y bebidas con los precios de la base', () => {
    const [linea] = cotizar(
      [{ producto: 'mini', cantidad: 2, salsas: ['Tartara'], adiciones: [
        { nombre: 'Queso', cantidad: 1 },
        { nombre: 'Gaseosa Coca-Cola (Personal)', cantidad: 2 },
      ] }],
      CATALOGO,
    );
    expect(linea.precio_unitario).toBe(13000);
    expect(linea.subtotal).toBe((13000 + 8000 + 2 * 3000) * 2);
    expect(linea.detalle.adiciones).toEqual([
      { nombre: 'Queso', cantidad: 1, precio: 8000 },
      { nombre: 'Gaseosa Coca-Cola (Personal)', cantidad: 2, precio: 3000 },
    ]);
  });

  it('acepta el nombre viejo de una hamburguesa ("Sencilla" -> "Hamburguesa Sencilla")', () => {
    const catalogo = [...CATALOGO, { id_insumo_producto: 9, nombre: 'Hamburguesa Sencilla', precio: 14500, categoria: 'Hamburguesas' }];
    const [linea] = cotizar([{ producto: 'Sencilla', cantidad: 1, salsas: [], adiciones: [] }], catalogo);
    expect(linea.id_insumo_producto).toBe(9);
    expect(linea.precio_unitario).toBe(14500);
  });

  it('rechaza productos o adiciones que no están en el menú', () => {
    expect(() => cotizar([{ producto: 'Pizza', cantidad: 1, salsas: [], adiciones: [] }], CATALOGO)).toThrow('Pizza');
    expect(() => cotizar([{ producto: 'Mini', cantidad: 1, salsas: [], adiciones: [{ nombre: 'Oro', cantidad: 1 }] }], CATALOGO))
      .toThrow('Oro');
    // Una adición no se puede pedir como producto principal
    expect(() => cotizar([{ producto: 'Queso', cantidad: 1, salsas: [], adiciones: [] }], CATALOGO)).toThrow('Queso');
  });
});
