// Módulos del panel cuya lógica vive en la app: se guarda la fila completa (datos_panel) y, de ella,
// las columnas principales de cada tabla. `columnas(fila, idUsuario)` lee las posiciones de la fila del panel.
const { query } = require('./db');
const Reglas = require('../src/utils/reglasPanel');
const { repreciar } = require('../src/utils/preciosPanel');
const ValidarFila = require('../src/validators/panel.validator');

const hoy = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Bogota' }); // AAAA-MM-DD
const fecha = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v ?? '')) ? String(v) : hoy());
const num = (v) => Number(v) || 0;
const txt = (v, max = 150) => (v == null || v === '' ? null : String(v).slice(0, max));

const idPorNombre = async (nombre) =>
  nombre
    ? (await query('SELECT id_insumo_producto FROM insumos_productos WHERE lower(nombre) = lower($1) LIMIT 1', [nombre]))
      .rows[0]?.id_insumo_producto ?? null
    : null;

// Usuario del personal (no cliente) por su nombre: el vendedor de una venta
const idPersonal = async (nombre) =>
  nombre
    ? (await query(
      "SELECT p.id_usuario FROM personas p WHERE lower(p.nombre) = lower($1) AND p.id_usuario IS NOT NULL AND p.tipo IS DISTINCT FROM 'CLIENTE' LIMIT 1",
      [String(nombre)]
    )).rows[0]?.id_usuario ?? null
    : null;

// Totales que no se aceptan del cliente.
// Venta: con pedido, el total del pedido (subtotal = total, como la arma el panel); sin pedido, la suma de sus
// líneas (11) con los precios de la base. Sin líneas: al editar queda lo guardado; al crear, 0.
// Devolución: el cliente y el total pagado de su venta (se devuelve todo lo vendido).
const normalizarVenta = async (r, db = { query }, anterior) => {
  const pedido = String(r[9] ?? '').trim();
  if (pedido && pedido !== 'Sin pedido') {
    const { rows: [p] } = await db.query(
      `SELECT total::float AS total FROM pedidos
        WHERE COALESCE(codigo, 'PED-' || lpad(id_pedido::text, GREATEST(4, length(id_pedido::text)), '0')) = $1 LIMIT 1`,
      [pedido]
    );
    if (p) {
      r[6] = p.total;
      r[7] = p.total;
      return;
    }
  }
  const lineas = await repreciar(r[11], anterior?.[11], db);
  if (lineas) r[11] = lineas.json;
  r[6] = lineas ? lineas.total : num(anterior?.[6]);
  r[7] = lineas ? lineas.total : num(anterior?.[7]);
};
// Pedido del panel: el total (6) es la suma de sus líneas (10) con los precios de la base
const normalizarPedidoPanel = async (r, db = { query }, anterior) => {
  const lineas = await repreciar(r[10], anterior?.[10], db);
  if (lineas) r[10] = lineas.json;
  r[6] = lineas ? lineas.total : num(anterior?.[6]);
};
const normalizarDevolucion = async (r, db = { query }) => {
  if (!r[1]) return;
  const { rows: [v] } = await db.query('SELECT cliente, total::float AS total FROM ventas WHERE codigo = $1 LIMIT 1', [String(r[1])]);
  if (!v) return;
  r[2] = v.cliente ?? r[2];
  r[8] = v.total;
};

const primerItem = (json) => {
  try {
    return JSON.parse(json || '[]')[0]?.name ?? null;
  } catch {
    return null;
  }
};

module.exports = {
  // [0 código, 1 vendedor, 2 cliente, 3 fecha, 4 tipo, 5 método de pago, 6 subtotal, 7 total, 8 estado, 9 pedido, ...]
  ventas: {
    tabla: 'ventas',
    validar: ValidarFila.ventas,
    id: 'id_venta',
    modulo: 'VENTAS',
    // Un pedido tiene una sola venta (posición 9 de la fila = pedido asociado)
    unico: { columna: 'pedido_asociado', posicion: 9, ignorar: ['', 'Sin pedido'], mensaje: 'Ese pedido ya tiene su venta registrada.' },
    revisar: Reglas.revisarVenta,
    // VTA-AUTO-NN (los que arman el panel y la venta automática) o VTA-NNNN (manual)
    codigo: { prefijo: 'VTA-AUTO', columna: 'codigo', acepta: /^VTA(-AUTO)?-\d+$/, ancho: 2 },
    normalizar: normalizarVenta,
    // id_usuario = el vendedor elegido en el panel (si no es del personal, quien la registra); cambia al editar
    usuarioEditable: true,
    columnas: async (r, idUsuario) => ({
      id_usuario: (await idPersonal(r[1])) ?? idUsuario,
      codigo: txt(r[0], 30),
      cliente: txt(r[2]),
      fecha: fecha(r[3]),
      tipo_venta: txt(r[4], 30),
      metodo_pago: txt(r[5], 30),
      subtotal: num(r[6]),
      total: num(r[7]),
      estado: txt(r[8], 30) ?? 'REGISTRADA',
      pedido_asociado: txt(r[9], 30),
    }),
  },
  // [0 código, 1 productos, 2 cantidad, 3 prioridad, 4 fecha creación, 5 hora, 6-7 fecha/hora estado, 8 estado, ...]
  ordenes_produccion: {
    tabla: 'ordenes_produccion',
    validar: ValidarFila.ordenes_produccion,
    id: 'id_orden_produccion',
    modulo: 'ORDENES_PRODUCCION',
    borrar: true,
    // Solo se elimina mientras no ha empezado (estado Recibido)
    borrarSi: { columna: 'estado', valor: 'Recibido', mensaje: 'Solo se puede eliminar una orden de producción en estado Recibido.' },
    revisar: (anterior, nueva) => Reglas.revisarProduccion(anterior, nueva),
    columnas: (r) => ({
      numero_orden: txt(r[0], 50),
      productos: txt(r[1], 2000),
      cantidad: num(r[2]),
      prioridad: Math.trunc(num(r[3])),
      fecha_inicio: fecha(r[4]),
      estado: txt(r[8], 30) ?? 'Recibido',
    }),
  },
  // [0 código, 1 productos, 2 productos (JSON), 3 cantidad, 4 motivo, 5 fecha, 6 observación, 7 unidad, 8 estado]
  productos_no_conformes: {
    tabla: 'producto_no_conforme',
    validar: ValidarFila.productos_no_conformes,
    id: 'id_producto_no_conforme',
    modulo: 'PRODUCTO_NO_CONFORME',
    borrar: true,
    columnas: async (r, idUsuario, relacionados = {}) => ({
      id_usuario: idUsuario,
      codigo: txt(r[0], 30),
      productos: txt(r[1], 2000),
      id_insumo_producto: await idPorNombre(primerItem(r[2])),
      cantidad: num(r[3]),
      motivo: txt(r[4]),
      fecha: fecha(r[5]),
      observacion: txt(r[6], 2000),
      medida: txt(r[7], 50),
      ...(Object.hasOwn(relacionados, 'id_orden_produccion')
        ? { id_orden_produccion: relacionados.id_orden_produccion }
        : {}),
      estado: txt(r[8], 30) ?? 'PENDIENTE',
    }),
  },
  // Pedidos creados en el panel: [0 código, 1 cliente, 2 productos, 3 tipo, 4 método de pago, 5 modalidad, 6 total,
  // 7 estado, 8 estado de pago, 9 autorización de producción, 10 líneas (JSON), 11 motivo de rechazo]
  // (los de la tienda van por /api/pedidos con su cliente y precios calculados en el servidor)
  pedidos_panel: {
    tabla: 'pedidos',
    validar: ValidarFila.pedidos_panel,
    id: 'id_pedido',
    modulo: 'PEDIDOS',
    revisar: Reglas.revisarPedidoPanel,
    normalizar: normalizarPedidoPanel,
    // Un código, un pedido: un panel que reenvía filas viejas (p. ej. tras cambiar el formato de la fila) no las
    // vuelve a crear. El 28/11 así se crearon ~110 copias de cada pedido del panel
    unico: { columna: 'codigo', posicion: 0, ignorar: [''], mensaje: 'Ese pedido ya existe: no se crea otra vez.' },
    columnas: (r) => ({
      codigo: txt(r[0], 30),
      nombre_contacto: txt(r[1]),
      observacion: txt(r[2], 2000),
      metodo_pago: txt(r[4], 30),
      subtotal: num(r[6]),
      total: num(r[6]),
      estado: txt(r[7], 30) ?? 'Recibido',
      estado_pago: txt(r[8], 40) ?? 'Pendiente',
      motivo_rechazo_pago: txt(r[11], 500),
    }),
    // Un pedido de la tienda (PED-<su id>, sin fila del panel) nunca se vuelve a crear como pedido del panel
    rechazarAlCrear: async (r) => {
      const n = /^PED-0*(\d+)$/i.exec(String(r[0] ?? '').trim());
      if (!n) return null;
      const { rowCount } = await query('SELECT 1 FROM pedidos WHERE id_pedido = $1 AND datos_panel IS NULL', [Number(n[1])]);
      return rowCount ? `${r[0]} es un pedido de la tienda: ya existe y no se duplica` : null;
    },
  },
  // [0 código, 1 código de la venta, 2 cliente, 3 cliente (texto libre), 4 motivo, 5 fecha]
  devoluciones: {
    tabla: 'devoluciones',
    validar: ValidarFila.devoluciones,
    id: 'id_devolucion',
    modulo: 'DEVOLUCIONES',
    revisar: Reglas.revisarDevolucion,
    codigo: { prefijo: 'DEV', columna: 'codigo', acepta: /^DEV-\d+$/ },
    normalizar: normalizarDevolucion,
    columnas: async (r, idUsuario) => ({
      id_usuario: idUsuario,
      codigo: txt(r[0], 30),
      codigo_venta: txt(r[1], 30),
      id_venta: r[1]
        ? (await query('SELECT id_venta FROM ventas WHERE codigo = $1 LIMIT 1', [String(r[1])])).rows[0]?.id_venta ?? null
        : null,
      // [2] cliente de la venta; [3] es el comentario de por qué se devuelve
      cliente: txt(r[2]),
      motivo: txt(r[4], 50),
      fecha: fecha(r[5]),
    }),
  },
};
