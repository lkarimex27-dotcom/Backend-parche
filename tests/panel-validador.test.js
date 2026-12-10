// Validación por módulo de las filas del panel: cantidades > 0, fechas válidas y estados permitidos
const V = require('../src/validators/panel.validator');

const venta = (cambios = {}) => Object.assign(['VTA-1', 'Admin', 'Ana', '2026-11-30', 'Local', 'Efectivo', 0, 0, 'Activa', 'Sin pedido', '', '[{"product":"Mini","quantity":1}]'], cambios);
const orden = (cambios = {}) => Object.assign(['OP-1', 'Mini', 2, 1, '2026-11-30', '', '', '', 'Recibido'], cambios);
const pedido = (cambios = {}) => Object.assign(['PED-1', 'Ana', '1 Mini', 'Local', 'Efectivo', '', 0, 'Recibido', 'Pendiente', '', '[{"product":"Mini","quantity":1}]'], cambios);

describe('validador de filas del panel', () => {
  it('acepta filas válidas, en mayúsculas o sin tildes, y campos vacíos (el servidor pone el valor por defecto)', () => {
    expect(V.ventas(venta())).toBeNull();
    expect(V.ventas(venta({ 8: 'ANULADA', 3: '' }))).toBeNull();
    expect(V.ordenes_produccion(orden({ 8: 'en cocina' }))).toBeNull();
    expect(V.pedidos_panel(pedido({ 8: 'Pendiente de verificacion' }))).toBeNull();
    expect(V.devoluciones(['DEV-1', 'VTA-1', 'Ana', '', 'Reposicion', '2026-11-30', '[]', '', 0, 'Activa'])).toBeNull();
  });

  it('rechaza estados que no existen', () => {
    expect(V.ventas(venta({ 8: 'Regalada' }))).toMatch(/Estado/);
    expect(V.pedidos_panel(pedido({ 7: 'Volando' }))).toMatch(/Estado/);
    expect(V.pedidos_panel(pedido({ 8: 'Gratis' }))).toMatch(/Estado de pago/);
    expect(V.productos_no_conformes(['PNC-1', 'Mini', '[]', 1, 'Otro', '2026-11-30', '', 'und', 'Borrado'])).toMatch(/Estado/);
  });

  it('rechaza cantidades en 0 o negativas', () => {
    expect(V.ordenes_produccion(orden({ 2: 0 }))).toMatch(/mayor que 0/);
    expect(V.productos_no_conformes(['PNC-1', 'Mini', '[]', -1, 'Otro', '2026-11-30', '', 'und', 'Activo'])).toMatch(/mayor que 0/);
    expect(V.ventas(venta({ 11: '[{"product":"Mini","quantity":0}]' }))).toMatch(/mayor que 0/);
    expect(V.pedidos_panel(pedido({ 10: 'no es json' }))).toMatch(/no es válido/);
  });

  it('rechaza fechas inválidas o futuras', () => {
    expect(V.ventas(venta({ 3: '2026-02-30' }))).toMatch(/no es válida/);
    expect(V.ordenes_produccion(orden({ 4: '30/11/2026' }))).toMatch(/no es válida/);
    expect(V.devoluciones(['DEV-1', 'VTA-1', 'Ana', '', 'Reembolso', '2999-01-01'])).toMatch(/posterior a hoy/);
  });
});
