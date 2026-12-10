// Una regla por módulo del panel para la fila que llega (posiciones en config/panel.modulos.js).
// Cada función devuelve el mensaje del primer error o null. Vacío = el servidor pone su valor por defecto.
const { FLUJO_PEDIDO, FLUJO_PAGO } = require('../utils/reglasPanel');

const hoy = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Bogota' });
const vacio = (v) => v == null || String(v).trim() === '';
const clave = (v) => String(v ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').trim().toLowerCase();

const fecha = (v, campo) => {
  if (vacio(v)) return null;
  const s = String(v).trim();
  const d = new Date(`${s}T12:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== s) {
    return `${campo}: la fecha no es válida (AAAA-MM-DD).`;
  }
  return s > hoy() ? `${campo}: la fecha no puede ser posterior a hoy.` : null;
};
const positivo = (v, campo) => (Number(v) > 0 ? null : `${campo}: la cantidad debe ser mayor que 0.`);
const uno = (v, permitidos, campo) =>
  vacio(v) || permitidos.some((p) => clave(p) === clave(v)) ? null : `${campo}: «${v}» no es un valor permitido.`;
const lineas = (json, campo) => {
  if (vacio(json)) return null;
  let l;
  try {
    l = JSON.parse(String(json));
  } catch {
    return `${campo}: el detalle de productos no es válido.`;
  }
  if (!Array.isArray(l)) return `${campo}: el detalle de productos no es válido.`;
  return l.some((x) => !(Number(x?.quantity) > 0)) ? `${campo}: cada producto debe tener una cantidad mayor que 0.` : null;
};
const primero = (...errores) => errores.find(Boolean) ?? null;

const ANULADO = ['Anulada', 'Anulado'];

module.exports = {
  ventas: (r) => primero(
    fecha(r[3], 'Fecha'),
    uno(r[4], ['Local', 'Domicilio', 'Para recoger', 'Online'], 'Tipo de venta'),
    uno(r[5], ['Efectivo', 'Transferencia', 'Mixto'], 'Método de pago'),
    // La venta guarda su estado o el de su pago, según cómo se registró
    uno(r[8], ['Activa', 'Completada', 'Pagada', 'Pendiente de confirmar', ...FLUJO_PAGO, ...ANULADO], 'Estado'),
    lineas(r[11], 'Productos'),
  ),
  ordenes_produccion: (r) => primero(
    positivo(r[2], 'Cantidad'),
    fecha(r[4], 'Fecha de creación'),
    uno(r[8], ['Recibido', 'Confirmado', 'En cocina', 'En camino', 'Entregado', 'Producto no conforme', 'Finalizada', 'Cancelado', ...ANULADO], 'Estado'),
  ),
  productos_no_conformes: (r) => primero(
    positivo(r[3], 'Cantidad no conforme'),
    fecha(r[5], 'Fecha'),
    uno(r[8], ['Activo', 'Pendiente', ...ANULADO], 'Estado'),
  ),
  pedidos_panel: (r) => primero(
    uno(r[3], ['Local', 'Domicilio', 'Para recoger'], 'Tipo de entrega'),
    uno(r[4], ['Efectivo', 'Transferencia', 'Mixto'], 'Método de pago'),
    uno(r[7], [...FLUJO_PEDIDO, 'Cancelado'], 'Estado'),
    uno(r[8], FLUJO_PAGO, 'Estado de pago'),
    lineas(r[10], 'Productos'),
  ),
  devoluciones: (r) => primero(
    uno(r[4], ['Reembolso', 'Reposición'], 'Motivo'),
    fecha(r[5], 'Fecha'),
    uno(r[9], ['Activa', ...ANULADO], 'Estado'),
  ),
};
