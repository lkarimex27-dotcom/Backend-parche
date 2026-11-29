const service = require('../services/pedido.service');
const eventos = require('../services/pedidoEventos.service');
const asyncHandler = require('../utils/asyncHandler');

const listar = asyncHandler(async (_req, res) => res.json({ ok: true, data: await service.listar() }));
const listarMios = asyncHandler(async (req, res) => res.json({ ok: true, data: await service.listarMios(req.user.id) }));
const eventosMios = (req, res) => {
  res.status(200).set({
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.flushHeaders();
  res.write(': conectado\n\n');

  const detenerEscucha = eventos.alCambiarEstadoProduccion((evento) => {
    if (String(evento.idCliente) !== String(req.user.id)) return;
    res.write(`event: estado-produccion\ndata: ${JSON.stringify({
      id_pedido: evento.idPedido,
      estado: evento.estado,
      estado_produccion: evento.estado_produccion,
    })}\n\n`);
  });
  const heartbeat = setInterval(() => res.write(': keep-alive\n\n'), 25_000);

  req.on('close', () => {
    clearInterval(heartbeat);
    detenerEscucha();
  });
};
const obtener = asyncHandler(async (req, res) => res.json({ ok: true, data: await service.obtener(req.params.id) }));
const crear = asyncHandler(async (req, res) =>
  res.status(201).json({ ok: true, data: await service.crear(req.body, req.user.id) }));
const subirComprobante = asyncHandler(async (req, res) =>
  res.json({ ok: true, data: await service.subirComprobante(req.params.id, req.body, req.user.id) }));
const quitarComprobante = asyncHandler(async (req, res) =>
  res.json({ ok: true, data: await service.quitarComprobante(req.params.id, req.params.indice, req.user.id) }));
const actualizar = asyncHandler(async (req, res) =>
  res.json({ ok: true, data: await service.actualizar(req.params.id, req.body, req.user.id) }));

const imagenComprobante = asyncHandler(async (req, res) =>
  res.set('Cache-Control', 'private, max-age=3600')
    .json({ ok: true, data: await service.imagenComprobante(req.params.id, req.params.indice, req.user.id) }));

const cambiarEstado = asyncHandler(async (req, res) =>
  res.json({ ok: true, data: await require('../services/produccionEstado.service').cambiarEstadoPedido(req.params.id, req.body.estado, req.user.id) }));
const entregar = asyncHandler(async (req, res) =>
  res.json({ ok: true, data: await service.entregar(req.params.id, req.body, req.user.id) }));

const cambiarProductos = asyncHandler(async (req, res) =>
  res.json({ ok: true, data: await service.cambiarProductos(req.params.id, req.body.items, req.user.id) }));

const solicitarDevolucion = asyncHandler(async (req, res) =>
  res.json({ ok: true, data: await service.solicitarDevolucion(req.params.id, req.body, req.user.id) }));

const aprobarCambio = asyncHandler(async (req, res) =>
  res.json({ ok: true, data: await service.aprobarCambio(req.params.id, req.user.id) }));

module.exports = { aprobarCambio, listar, listarMios, eventosMios, obtener, crear, subirComprobante, quitarComprobante, solicitarDevolucion, actualizar, cambiarEstado, cambiarProductos, entregar, imagenComprobante };
