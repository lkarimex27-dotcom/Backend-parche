const { query } = require('../../config/db');
const AppError = require('../errors/AppError');

const clave = (s) => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').trim().toLowerCase();
const leer = (json) => {
  try {
    const l = JSON.parse(String(json || '[]'));
    return Array.isArray(l) ? l : [];
  } catch {
    return [];
  }
};

// Líneas de una venta o un pedido del panel con el precio de la base, nunca el que manda el navegador.
// Al editar, un producto que ya estaba en la fila guardada conserva su precio de entonces (un cambio de precio
// en el menú no reescribe ventas viejas). Sin líneas devuelve null.
const repreciar = async (json, anteriorJson, db = { query }) => {
  const lineas = leer(json);
  if (!lineas.length) return null;
  const previos = new Map(leer(anteriorJson).map((l) => [clave(l.product), Number(l.unitPrice) || 0]));
  const { rows } = await db.query('SELECT nombre, COALESCE(precio, 0)::float AS precio, tipo FROM insumos_productos');
  // Un producto y un insumo con el mismo nombre: vale el del producto
  const base = new Map();
  rows.forEach((p) => {
    if (!base.has(clave(p.nombre)) || p.tipo === 'PRODUCTO') base.set(clave(p.nombre), Number(p.precio) || 0);
  });
  let total = 0;
  const conPrecio = lineas.map((l) => {
    const k = clave(l.product);
    const precio = previos.has(k) ? previos.get(k) : base.get(k);
    if (precio === undefined) throw AppError.badRequest(`El producto «${l.product}» no existe en el menú.`);
    total += (Number(l.quantity) || 0) * precio;
    return { ...l, unitPrice: precio };
  });
  return { json: JSON.stringify(conPrecio), total: Math.round(total * 100) / 100 };
};

module.exports = { repreciar };
