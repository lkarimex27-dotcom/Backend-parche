const Proveedor = require('../models/proveedor.model');
const AppError = require('../errors/AppError');

const listar = (filtros) => Proveedor.listar(filtros);

const obtener = async (id) => {
  const p = await Proveedor.obtenerPorId(id);
  if (!p) throw AppError.notFound('Proveedor no encontrado');
  return p;
};

const crear = (d) => Proveedor.crear(d);

const actualizar = async (id, d) => {
  const p = await Proveedor.actualizar(id, d);
  if (!p) throw AppError.notFound('Proveedor no encontrado');
  return p;
};

// Se elimina solo si no tiene compras (sus compras lo necesitan); si tiene, se desactiva con PATCH estado
const eliminar = async (id) => {
  const compras = await Proveedor.comprasDe(id);
  if (compras === null) throw AppError.notFound('Proveedor no encontrado');
  if (compras > 0) {
    throw AppError.conflict(`No se puede eliminar: tiene ${compras} ${compras === 1 ? 'compra' : 'compras'}. Puedes desactivarlo.`);
  }
  await Proveedor.eliminar(id);
};

module.exports = { listar, obtener, crear, actualizar, eliminar };
