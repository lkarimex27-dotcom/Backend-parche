const { query, withTransaction } = require('../../config/db');
const AppError = require('../errors/AppError');

// Consultas genéricas para los módulos de config/panel.modulos.js (tabla e id vienen de esa config, no del usuario)
const listar = async (cfg) =>
  (await query(
    `SELECT ${cfg.id} AS id, datos_panel FROM ${cfg.tabla} WHERE datos_panel IS NOT NULL ORDER BY ${cfg.id} DESC`
  )).rows;

const crearConCliente = async (client, cfg, columnas, fila) => {
  const keys = Object.keys(columnas);
  return (await client.query(
    `INSERT INTO ${cfg.tabla} (${keys.join(', ')}, datos_panel)
     VALUES (${keys.map((_, i) => `$${i + 1}`).join(', ')}, $${keys.length + 1}) RETURNING ${cfg.id} AS id`,
    [...keys.map((k) => columnas[k]), JSON.stringify(fila)]
  )).rows[0].id;
};

const actualizarConCliente = async (client, cfg, id, columnas, fila) => {
  const keys = Object.keys(columnas);
  return (await client.query(
    `UPDATE ${cfg.tabla} SET ${keys.map((k, i) => `${k} = $${i + 2}`).join(', ')}, datos_panel = $${keys.length + 2}
      WHERE ${cfg.id} = $1`,
    [id, ...keys.map((k) => columnas[k]), JSON.stringify(fila)]
  )).rowCount > 0;
};

const crear = async (cfg, columnas, fila) => {
  const keys = Object.keys(columnas);
  return (await query(
    `INSERT INTO ${cfg.tabla} (${keys.join(', ')}, datos_panel)
     VALUES (${keys.map((_, i) => `$${i + 1}`).join(', ')}, $${keys.length + 1}) RETURNING ${cfg.id} AS id`,
    [...keys.map((k) => columnas[k]), JSON.stringify(fila)]
  )).rows[0].id;
};

const crearPar = async ({ cfgA, filaA, cfgB, filaB, idUsuario, actualizarExistente }) =>
  withTransaction(async (client) => {
    const columnasB = await cfgB.columnas(filaB, idUsuario);
    const idB = await crearConCliente(client, cfgB, columnasB, filaB);
    const columnasA = await cfgA.columnas(filaA, idUsuario, {
      id_orden_produccion: idB,
    });
    const idA = await crearConCliente(client, cfgA, columnasA, filaA);

    if (actualizarExistente) {
      const { cfg, id, fila } = actualizarExistente;
      const { id_usuario, ...columnas } = await cfg.columnas(fila, idUsuario);
      if (!(await actualizarConCliente(client, cfg, id, columnas, fila))) {
        throw AppError.notFound('Orden de producción afectada no encontrada');
      }
    }

    return { idA, idB };
  });

const actualizar = async (cfg, id, columnas, fila) => {
  const keys = Object.keys(columnas);
  return (await query(
    `UPDATE ${cfg.tabla} SET ${keys.map((k, i) => `${k} = $${i + 2}`).join(', ')}, datos_panel = $${keys.length + 2}
      WHERE ${cfg.id} = $1`,
    [id, ...keys.map((k) => columnas[k]), JSON.stringify(fila)]
  )).rowCount > 0;
};

const eliminar = async (cfg, id) =>
  (await query(`DELETE FROM ${cfg.tabla} WHERE ${cfg.id} = $1`, [id])).rowCount > 0;

// La fila guardada (null si no existe); con `bloquear` la reserva hasta el fin de la transacción
const datos = async (cfg, id, client = { query }, bloquear = false) =>
  (await client.query(`SELECT datos_panel FROM ${cfg.tabla} WHERE ${cfg.id} = $1${bloquear ? ' FOR UPDATE' : ''}`, [id])).rows[0]?.datos_panel ?? null;

// Valor de una columna del registro (null si no existe)
const valor = async (cfg, id, columna) =>
  (await query(`SELECT ${columna} AS v FROM ${cfg.tabla} WHERE ${cfg.id} = $1`, [id])).rows[0]?.v ?? null;

// ¿Ya hay un registro con ese valor en la columna?
const existe = async (cfg, columna, v) =>
  (await query(`SELECT 1 FROM ${cfg.tabla} WHERE ${columna} = $1 LIMIT 1`, [v])).rowCount > 0;

// El código lo da el servidor: se respeta el del cliente si tiene un formato aceptado y está libre; si no (o choca con
// uno existente), el siguiente libre con el prefijo. El candado por tabla evita que dos registros simultáneos (o la
// venta automática de un pedido pagado) tomen el mismo número.
const candadoCodigo = (client, tabla) => client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`codigo:${tabla}`]);
const codigoLibre = async (client, cfg, propuesto) => {
  const { prefijo, columna, acepta, ancho = 4 } = cfg.codigo;
  await candadoCodigo(client, cfg.tabla);
  const p = String(propuesto ?? '').trim().toUpperCase();
  if (acepta.test(p)) {
    const usado = await client.query(`SELECT 1 FROM ${cfg.tabla} WHERE upper(${columna}) = $1 LIMIT 1`, [p]);
    if (!usado.rowCount) return p;
  }
  const { rows: [r] } = await client.query(
    `SELECT COALESCE(MAX(substring(${columna} FROM $1)::int), 0) + 1 AS n FROM ${cfg.tabla}`,
    [`^${prefijo}-([0-9]+)$`]
  );
  return `${prefijo}-${String(r?.n ?? 1).padStart(ancho, '0')}`;
};

module.exports = {
  candadoCodigo,
  codigoLibre,
  datos,
  listar,
  crear,
  crearConCliente,
  crearPar,
  actualizar,
  actualizarConCliente,
  eliminar,
  valor,
  existe,
};
