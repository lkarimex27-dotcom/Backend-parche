// Confirmar pedidos y mover órdenes de producción desde el servidor (lo usa la app móvil): mismas reglas del panel.
const mockEstado = { pedido: null, ordenes: [], stock: {}, recetas: [], articulos: [], comprados: [], consultas: [] };

jest.mock('../config/db', () => ({
  query: jest.fn(),
  withTransaction: jest.fn((fn) => fn({ query: jest.fn(async (sql, params = []) => mockResponder(sql, params)) })),
}));
jest.mock('../src/models/panel.model', () => ({
  crearConCliente: jest.fn(async () => 99),
  actualizarConCliente: jest.fn(async () => true),
  datos: jest.fn(),
}));
jest.mock('../src/models/pedido.model', () => ({
  obtenerPorId: jest.fn(async () => mockEstado.pedido),
  actualizar: jest.fn(async () => null),
  registrarEstado: jest.fn(async () => null),
  actualizarEstadoProduccion: jest.fn(async (_c, idPedido, est) => {
    mockEstado.pedido.estado = est;
    return { id_pedido: idPedido, id_cliente: 7, estado: est, estado_anterior: 'Confirmado', estado_produccion: est };
  }),
}));
jest.mock('../src/services/ventaPedido.service', () => ({
  reflejarEstado: jest.fn(), asegurarVenta: jest.fn(), actualizarVenta: jest.fn(),
  codigoPedido: (id) => `PED-${String(id).padStart(4, '0')}`,
}));
jest.mock('../src/services/pedidoEventos.service', () => ({ publicarEstadoProduccion: jest.fn(), publicarCambioPanel: jest.fn() }));
jest.mock('../src/services/pedidoCorreos.service', () => ({ avisarCambio: jest.fn() }));

// La base simulada: responde según la consulta
function mockResponder(sql, params) {
  mockEstado.consultas.push({ sql, params });
  const nombres = params[0] || [];
  if (sql.includes('fichas_tecnicas')) return { rows: mockEstado.recetas.filter((r) => nombres.includes(r.producto)) };
  if (sql.includes('AS categoria')) return { rows: [{ clave: 'hamburguesa mini', categoria: 'Hamburguesas' }].filter((r) => nombres.includes(r.clave)) };
  if (sql.includes('detalle_compras')) return { rows: mockEstado.comprados.filter((c) => nombres.includes(c)).map((clave) => ({ clave })) };
  if (sql.includes("tipo = 'INSUMO' AND tiene_ficha_tecnica") && sql.trim().startsWith('SELECT')) {
    return { rows: mockEstado.articulos.filter((a) => nombres.includes(a.clave) && a.tipo === 'INSUMO' && a.tiene_ficha_tecnica)
      .map((a) => ({ clave: a.clave, nombre: a.nombre })) };
  }
  if (sql.includes('porcion::float AS porcion')) return { rows: mockEstado.articulos.filter((a) => nombres.includes(a.clave)) };
  if (sql.includes('stock::float AS stock FROM insumos_productos')) {
    return { rows: Object.entries(mockEstado.stock).filter(([k]) => nombres.includes(k)).map(([clave, stock]) => ({ clave, stock })) };
  }
  if (sql.includes('MAX(substring(numero_orden')) return { rows: [{ codigo: 43, prioridad: 43, salida: 7 }] };
  if (sql.includes('SELECT codigo, datos_panel FROM pedidos')) return { rows: [mockEstado.filaPanel || { codigo: null, datos_panel: null }] };
  if (sql.includes("'[]'::json AS items")) return { rows: mockEstado.pedidoPanel ? [mockEstado.pedidoPanel] : [] };
  if (sql.includes('FROM ordenes_produccion') && sql.includes('datos_panel->>15')) return { rows: mockEstado.ordenes };
  if (sql.includes('SELECT estado FROM pedidos')) return { rows: [{ estado: mockEstado.pedido.estado }] };
  if (sql.includes('stock = stock - ')) return { rowCount: 1, rows: [{ stock: 1 }] };
  return { rows: [], rowCount: 1 };
}

const Panel = require('../src/models/panel.model');
const Pedido = require('../src/models/pedido.model');
const VentaPedido = require('../src/services/ventaPedido.service');
const S = require('../src/services/produccionEstado.service');

const mini = { producto: 'Hamburguesa Mini', cantidad: 2, precio_unitario: 13000,
  detalle: { salsas: ['Salsa de la casa'], nota: 'Sin carne · bien asada', adiciones: [{ nombre: 'Queso extra', cantidad: 1, precio: 3000 }] } };

beforeEach(() => {
  jest.clearAllMocks();
  Object.assign(mockEstado, {
    pedido: { id_pedido: 7, id_cliente: 3, estado: 'Recibido', estado_pago: 'Pendiente', observacion: 'Timbre dañado', items: [mini] },
    ordenes: [],
    consultas: [],
    recetas: [
      { producto: 'hamburguesa mini', insumo: 'Pan', cantidad: 1, medida: 'und', base: 'und' },
      { producto: 'hamburguesa mini', insumo: 'Carne', cantidad: 120, medida: 'g', base: 'kg' },
    ],
    articulos: [
      { clave: 'hamburguesa mini', nombre: 'Hamburguesa Mini', tipo: 'PRODUCTO', base: null, con_stock: false },
      { clave: 'salsa de la casa', nombre: 'Salsa de la casa', tipo: 'INSUMO', base: 'ml', porcion: 30, tiene_ficha_tecnica: true, con_stock: true },
      { clave: 'queso extra', nombre: 'Queso extra', tipo: 'PRODUCTO', base: 'und', con_stock: true },
      { clave: 'gaseosa uva (1.5 l)', nombre: 'Gaseosa Uva (1.5 L)', tipo: 'PRODUCTO', base: 'und', con_stock: true },
    ],
    comprados: ['queso extra'],
    stock: { pan: 50, carne: 10, 'salsa de la casa': 1000, 'queso extra': 20 },
  });
});

describe('Lo que una orden saca del inventario', () => {
  const orden = (lineas, pedido = 'PED-0007') => { const f = Array(17).fill(''); f[13] = JSON.stringify(lineas); f[15] = pedido; return f; };

  it('ficha técnica sin lo que el cliente quitó, salsa de la casa por porción y adición comprada por unidad', async () => {
    const lineas = S.lineasDePedido(mockEstado.pedido, 'PED-0007');
    const n = await S.necesidades({ query: jest.fn(async (sql, p) => mockResponder(sql, p)) }, orden(lineas));
    expect(Object.fromEntries([...n].map(([k, v]) => [k, v.cantidad]))).toEqual({
      'salsa de la casa': 60, // 30 ml × 2 hamburguesas
      pan: 2,
      'queso extra': 2, // 1 por hamburguesa × 2
    }); // «Sin carne»: la carne no sale
  });

  it('una bebida de reventa que nunca se compró no descuenta stock', async () => {
    const n = await S.necesidades({ query: jest.fn(async (sql, p) => mockResponder(sql, p)) },
      orden([{ id: 'l0', name: 'Gaseosa Uva (1.5 L)', quantity: 2 }]));
    expect(n.size).toBe(0);
  });

  it('avisa qué insumo no alcanza, con el texto del panel', async () => {
    mockEstado.stock.pan = 1;
    const c = { query: jest.fn(async (sql, p) => mockResponder(sql, p)) };
    const n = await S.necesidades(c, orden(S.lineasDePedido(mockEstado.pedido, 'PED-0007')));
    expect(await S.faltante(c, n)).toBe('stock insuficiente de «Pan». Se necesitan 2 und y hay 1 und.');
  });
});

describe('Fila de la orden al cambiar de estado', () => {
  const base = ['OP-0044', 'Mini', 2, 44, '2026-11-28', '16:37', '2026-11-28', '16:37', 'En cocina', '', 0, 'Sí',
    JSON.stringify([{ status: 'Confirmado' }]), '[]', 'Sí', 'PED-0007', ''];
  const t = { fecha: '2026-11-29', hora: '17:00', reloj: '5:00:00 PM' };

  it('conserva la creación y guarda fecha y hora del cambio', () => {
    const f = S.filaAvanzada(base, 'En camino', { consume: false, salida: 7 }, t);
    expect(f.slice(4, 8)).toEqual(['2026-11-28', '16:37', '2026-11-29', '5:00:00 PM']);
  });

  it('al salir de cocina toma el siguiente número de salida y deja su hora', () => {
    const f = S.filaAvanzada(base, 'En camino', { consume: false, salida: 7 }, t);
    expect(f[8]).toBe('En camino');
    expect(f[9]).toBe('2026-11-29 5:00:00 PM');
    expect(f[10]).toBe(8);
    expect(JSON.parse(f[12]).map((h) => h.status)).toEqual(['Confirmado', 'En camino']);
  });

  it('al entrar a cocina marca los insumos como descontados', () => {
    const confirmada = [...base];
    confirmada[8] = 'Confirmado';
    confirmada[14] = 'No';
    const f = S.filaAvanzada(confirmada, 'En cocina', { consume: true, salida: 0 }, t);
    expect(f[14]).toBe('Sí');
    expect(f[10]).toBe(0);
  });
});

describe('POST /pedidos/:id/estado (servicio)', () => {
  it('al confirmar nace su orden de producción, ya «Confirmado», y el pedido queda autorizado', async () => {
    await S.cambiarEstadoPedido(7, 'Confirmado', 5);

    const fila = Panel.crearConCliente.mock.calls[0][3];
    expect(fila.slice(0, 4)).toEqual(['OP-0044', 'Hamburguesa Mini ×2 + 1 adición', 2, 44]);
    expect(fila[8]).toBe('Confirmado');
    expect(fila[15]).toBe('PED-0007');
    expect(fila[16]).toBe('Timbre dañado');
    expect(JSON.parse(fila[13])).toEqual([
      { id: 'PED-0007-line-0', name: 'Hamburguesa Mini', quantity: 2, category: 'Hamburguesas', sauces: ['Salsa de la casa'], note: 'Sin carne · bien asada' },
      { id: 'PED-0007-line-0-addition-0', name: 'Queso extra', quantity: 2, category: 'Adiciones', parentId: 'PED-0007-line-0' },
    ]);
    expect(Pedido.actualizar).toHaveBeenCalledWith(expect.anything(), 7, { produccion_autorizada: true, registros_produccion: [fila] });
    expect(Pedido.actualizar).toHaveBeenCalledWith(expect.anything(), 7, { estado: 'Confirmado' });
    expect(Pedido.registrarEstado).toHaveBeenCalledWith(expect.anything(), 7, 'Confirmado', 5);
    expect(VentaPedido.reflejarEstado).toHaveBeenCalledWith(expect.anything(), 7, 'Confirmado');
    // Confirmar no descuenta: eso pasa en cocina
    expect(mockEstado.consultas.some((q) => q.sql.includes('stock = stock - '))).toBe(false);
  });

  it('en un pedido hecho en el panel también su fila queda «Autorizada» y con el nuevo estado', async () => {
    await S.cambiarEstadoPedido(7, 'Confirmado', 5);
    const fila = mockEstado.consultas.filter((q) => q.sql.includes('jsonb_set(datos_panel'));
    expect(fila.map((q) => [q.sql.match(/'\{(\d+)\}'/)[1], q.params])).toEqual([
      ['9', [7]],
      ['7', [7, 'Confirmado']],
    ]);
    // Solo toca los pedidos que tienen fila del panel
    expect(fila.every((q) => q.sql.includes('datos_panel IS NOT NULL'))).toBe(true);
  });

  it('un pedido hecho en el panel (sin cliente con cuenta) también se confirma, con las líneas de su fila', async () => {
    Pedido.obtenerPorId.mockResolvedValue(null);
    mockEstado.pedidoPanel = { id_pedido: 1041, id_cliente: null, estado: 'Recibido', estado_pago: 'Pagado', observacion: 'Mesa 3', items: [] };
    const lineas = [{ id: 'l0', product: 'Hamburguesa Mini', category: 'Hamburguesas', quantity: 1, unitPrice: 13000, note: 'Sin carne' }];
    mockEstado.filaPanel = { codigo: 'PED-1041', datos_panel: ['PED-1041', 'Cliente mostrador', '', 'Local', 'Efectivo', 'Anticipado', 13000, 'Recibido', 'Pagado', 'Pendiente de confirmar', JSON.stringify(lineas)] };
    mockEstado.pedido.estado = 'Recibido';
    const r = await S.cambiarEstadoPedido(1041, 'Confirmado', 5);
    const fila = Panel.crearConCliente.mock.calls[0][3];
    expect(fila[15]).toBe('PED-1041');
    expect(JSON.parse(fila[13])).toEqual([{ id: 'l0', name: 'Hamburguesa Mini', quantity: 1, category: 'Hamburguesas', note: 'Sin carne' }]);
    expect(r).toEqual({ id_pedido: 1041, estado: 'Confirmado' });
    delete mockEstado.pedidoPanel; delete mockEstado.filaPanel;
    Pedido.obtenerPorId.mockImplementation(async () => mockEstado.pedido);
  });

  it('sin stock no se confirma ni se crea la orden', async () => {
    mockEstado.stock.pan = 1;
    await expect(S.cambiarEstadoPedido(7, 'Confirmado', 5)).rejects.toMatchObject({
      statusCode: 409,
      message: 'No se puede confirmar el pedido PED-0007: stock insuficiente de «Pan». Se necesitan 2 und y hay 1 und. El pedido sigue en «Recibido».',
    });
    expect(Panel.crearConCliente).not.toHaveBeenCalled();
    expect(Pedido.actualizar).not.toHaveBeenCalled();
  });

  it('sin su orden de producción no salta a cocina', async () => {
    await expect(S.cambiarEstadoPedido(7, 'En cocina', 5)).rejects.toMatchObject({
      statusCode: 409, message: expect.stringMatching(/Primero pasa el pedido a «Confirmado»/),
    });
  });

  it('a «En cocina» mueve su orden y descuenta los insumos una vez (sin lo que el cliente quitó)', async () => {
    mockEstado.pedido.estado = 'Confirmado';
    const lineas = S.lineasDePedido(mockEstado.pedido, 'PED-0007');
    const fila = ['OP-0044', 'Mini', 2, 44, '2026-11-28', '16:37', '2026-11-28', '16:37', 'Confirmado', '', 0, 'Sí', '[]',
      JSON.stringify(lineas), 'No', 'PED-0007', ''];
    mockEstado.ordenes = [{ id: 99, datos_panel: fila }];

    await S.cambiarEstadoPedido(7, 'En cocina', 5);

    const descontados = mockEstado.consultas.filter((q) => q.sql.includes('stock = stock - ')).map((q) => [q.params[0], q.params[1]]);
    expect(descontados).toEqual([['Salsa de la casa', 60], ['Pan', 2], ['Queso extra', 2]]);
    const guardada = Panel.actualizarConCliente.mock.calls[0][4];
    expect(guardada[8]).toBe('En cocina');
    expect(guardada[14]).toBe('Sí');
    expect(Pedido.actualizarEstadoProduccion).toHaveBeenCalledWith(expect.anything(), 7, 'En cocina', 5, 'PED-0007');
    // El pedido ya lo movió su orden: no se registra dos veces
    expect(Pedido.registrarEstado).not.toHaveBeenCalled();
  });

  it('no se entrega sin estar pagado, ni vuelve atrás', async () => {
    mockEstado.pedido.estado = 'En camino';
    await expect(S.cambiarEstadoPedido(7, 'Entregado', 5)).rejects.toMatchObject({ statusCode: 409, message: expect.stringMatching(/«Pagado»/) });
    await expect(S.cambiarEstadoPedido(7, 'Confirmado', 5)).rejects.toMatchObject({ statusCode: 409, message: expect.stringMatching(/no puede volver/) });
  });
});

describe('POST /ordenes-produccion/:id/estado (servicio)', () => {
  const manual = (est, consumida = 'No') => ['OP-0050', 'Salsa de la casa', 2, 50, '2026-11-28', '16:37', '2026-11-28', '16:37', est, '', 0, 'Sí',
    '[]', JSON.stringify([{ id: 'l0', name: 'Salsa de la casa', quantity: 2 }]), consumida, 'Para el fin de semana', ''];

  beforeEach(() => {
    mockEstado.recetas.push({ producto: 'salsa de la casa', insumo: 'Mayonesa', cantidad: 500, medida: 'ml', base: 'ml' });
    mockEstado.stock.mayonesa = 3000;
  });

  it('una orden a mano descuenta su ficha en cocina y suma lo preparado al terminar', async () => {
    Panel.datos.mockResolvedValueOnce(manual('Confirmado'));
    await S.cambiarEstadoOrden(50, 'En cocina', 5);
    const descontado = mockEstado.consultas.filter((q) => q.sql.includes('stock = stock - ')).map((q) => [q.params[0], q.params[1]]);
    expect(descontado).toEqual([['Mayonesa', 1000]]); // a mano no se «sirve» por porción: se prepara con su ficha

    mockEstado.consultas = [];
    Panel.datos.mockResolvedValueOnce(manual('En cocina', 'Sí'));
    await S.cambiarEstadoOrden(50, 'En camino', 5);
    const sumado = mockEstado.consultas.filter((q) => q.sql.includes('stock = stock + ')).map((q) => [q.params[0], q.params[1]]);
    expect(sumado).toEqual([['Salsa de la casa', 2]]);
    expect(mockEstado.consultas.some((q) => q.sql.includes('stock = stock - '))).toBe(false); // no descuenta dos veces
  });

  it('quien entra solo por pedidos no mueve una orden hecha a mano', async () => {
    Panel.datos.mockResolvedValueOnce(manual('Confirmado'));
    await expect(S.cambiarEstadoOrden(50, 'En cocina', 5, { soloDePedido: true })).rejects.toMatchObject({ statusCode: 403 });
  });
});
