// Un pedido del panel no se crea dos veces con el mismo código (el 28/11 un panel reenvió sus filas ~110 veces)
jest.mock('../src/models/panel.model', () => ({
  existe: jest.fn(async () => true),
  crear: jest.fn(async () => 99),
}));
jest.mock('../src/middlewares/auth.middleware', () => ({
  authenticate: (req, _res, next) => { req.user = { id: 5 }; next(); },
  authorize: () => (_req, _res, next) => next(),
}));
jest.mock('../config/db', () => ({ query: jest.fn(async () => ({ rowCount: 0, rows: [] })), withTransaction: jest.fn() }));

const express = require('express');
const request = require('supertest');
const Panel = require('../src/models/panel.model');
const panelRoutes = require('../src/routes/panel.routes');
const { pedidos_panel } = require('../config/panel.modulos');

const app = express();
app.use(express.json());
app.use('/pedidos-panel', panelRoutes(pedidos_panel));
app.use((err, _req, res, _next) => res.status(err.statusCode || 500).json({ mensaje: err.message }));

const fila = (codigo) => [codigo, 'Cliente mostrador', '1 Mini', 'Local', 'Efectivo', 'Contraentrega', 13000, 'Recibido', 'Pendiente', 'Pendiente de confirmar', '[]', '', '', ''];

describe('POST /pedidos-panel', () => {
  beforeEach(() => jest.clearAllMocks());

  it('rechaza un código que ya existe y no lo crea', async () => {
    const res = await request(app).post('/pedidos-panel').send({ datos_panel: fila('PED-0053') });
    expect(res.status).toBe(409);
    expect(res.body.mensaje).toMatch(/ya existe/);
    expect(Panel.existe).toHaveBeenCalledWith(pedidos_panel, 'codigo', 'PED-0053');
    expect(Panel.crear).not.toHaveBeenCalled();
  });

  it('crea uno con un código nuevo', async () => {
    Panel.existe.mockResolvedValueOnce(false);
    const res = await request(app).post('/pedidos-panel').send({ datos_panel: fila('PED-0060') });
    expect(res.status).toBe(201);
    expect(Panel.crear).toHaveBeenCalledTimes(1);
  });
});
