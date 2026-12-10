// Ventas y devoluciones: el código y los totales los pone el servidor, no el cliente
const mockClient = { query: jest.fn() };
jest.mock('../src/models/panel.model', () => ({
  ...jest.requireActual('../src/models/panel.model'),
  existe: jest.fn(async () => false),
  crearConCliente: jest.fn(async () => 77),
}));
jest.mock('../src/middlewares/auth.middleware', () => ({
  authenticate: (req, _res, next) => { req.user = { id: 5 }; next(); },
  authorize: () => (_req, _res, next) => next(),
}));
jest.mock('../config/db', () => ({
  query: jest.fn(async () => ({ rowCount: 0, rows: [] })),
  withTransaction: jest.fn(async (fn) => fn(mockClient)),
}));

const express = require('express');
const request = require('supertest');
const Panel = require('../src/models/panel.model');
const panelRoutes = require('../src/routes/panel.routes');
const { ventas, devoluciones } = require('../config/panel.modulos');

const app = express();
app.use(express.json());
app.use('/ventas', panelRoutes(ventas));
app.use('/devoluciones', panelRoutes(devoluciones));
app.use((err, _req, res, _next) => res.status(err.statusCode || 500).json({ mensaje: err.message }));

// Responde según la consulta: candado, código usado, siguiente número, pedido, venta
const responder = ({ usado = false, siguiente = 8, pedido, venta } = {}) =>
  mockClient.query.mockImplementation(async (sql) => {
    if (sql.includes('pg_advisory_xact_lock')) return { rows: [] };
    if (sql.includes('SELECT 1 FROM')) return { rowCount: usado ? 1 : 0, rows: [] };
    if (sql.includes('MAX(substring')) return { rows: [{ n: siguiente }] };
    if (sql.includes('FROM pedidos')) return { rows: pedido ? [pedido] : [] };
    if (sql.includes('FROM ventas')) return { rows: venta ? [venta] : [] };
    if (sql.includes('FROM insumos_productos')) return { rows: PRECIOS };
    return { rowCount: 0, rows: [] };
  });

// Precios del menú en la base
const PRECIOS = [{ nombre: 'Mini', precio: 6000, tipo: 'PRODUCTO' }, { nombre: 'Queso', precio: 2000, tipo: 'INSUMO' }];

const venta = (codigo, pedido, subtotal, total, lineas = '[]') =>
  [codigo, 'Admin', 'Camila', '2026-11-30', 'Local', 'Efectivo', subtotal, total, 'Pagada', pedido, 'Entregado', lineas];

describe('ventas', () => {
  beforeEach(() => jest.clearAllMocks());

  it('respeta un código libre y toma el total del pedido, no el que manda el cliente', async () => {
    responder({ pedido: { total: 24000 } });
    const res = await request(app).post('/ventas').send({ datos_panel: venta('VTA-0010', 'PED-0005', 1, 1) });
    expect(res.status).toBe(201);
    expect(res.body.data.datos_panel.slice(0, 1)).toEqual(['VTA-0010']);
    expect(res.body.data.datos_panel.slice(6, 8)).toEqual([24000, 24000]);
    const columnas = Panel.crearConCliente.mock.calls[0][2];
    expect(columnas).toMatchObject({ codigo: 'VTA-0010', subtotal: 24000, total: 24000 });
  });

  it('si el código ya existe (dos ventas a la vez) le da el siguiente libre', async () => {
    responder({ usado: true, siguiente: 42 });
    const res = await request(app).post('/ventas').send({ datos_panel: venta('VTA-0010', 'Sin pedido', 0, 0) });
    expect(res.body.data.datos_panel[0]).toBe('VTA-AUTO-42');
  });

  it('sin pedido, el total es la suma de sus líneas con los precios de la base (no los del navegador)', async () => {
    responder();
    const lineas = JSON.stringify([{ product: 'Mini', quantity: 2, unitPrice: 1 }, { product: 'Queso', quantity: 1, unitPrice: 1 }]);
    const res = await request(app).post('/ventas').send({ datos_panel: venta('', 'Sin pedido', 999, 999, lineas) });
    expect(res.body.data.datos_panel[0]).toBe('VTA-AUTO-08');
    expect(res.body.data.datos_panel.slice(6, 8)).toEqual([14000, 14000]);
    expect(JSON.parse(res.body.data.datos_panel[11]).map((l) => l.unitPrice)).toEqual([6000, 2000]);
  });

  it('sin pedido y sin líneas, el total que manda el navegador no se acepta', async () => {
    responder();
    const res = await request(app).post('/ventas').send({ datos_panel: venta('', 'Sin pedido', 999, 999) });
    expect(res.body.data.datos_panel.slice(6, 8)).toEqual([0, 0]);
  });

  it('un producto que no está en la base se rechaza', async () => {
    responder();
    const lineas = JSON.stringify([{ product: 'Inventado', quantity: 1, unitPrice: 1 }]);
    const res = await request(app).post('/ventas').send({ datos_panel: venta('', 'Sin pedido', 1, 1, lineas) });
    expect(res.status).toBe(400);
    expect(res.body.mensaje).toMatch(/Inventado/);
  });
});

describe('devoluciones', () => {
  beforeEach(() => jest.clearAllMocks());

  it('el cliente y el total salen de la venta', async () => {
    responder({ venta: { cliente: 'Camila Ruiz', total: 24000 } });
    const fila = ['DEV-0003', 'VEN-0010', 'otro', 'Llegó fría', 'Reembolso', '2026-11-30', '[]', '', 1, 'Activa', ''];
    const res = await request(app).post('/devoluciones').send({ datos_panel: fila });
    expect(res.status).toBe(201);
    expect(res.body.data.datos_panel[0]).toBe('DEV-0003');
    expect(res.body.data.datos_panel[2]).toBe('Camila Ruiz');
    expect(res.body.data.datos_panel[8]).toBe(24000);
  });
});
