// Confirmar pedidos y mover órdenes de producción desde el SERVIDOR (lo usa la app móvil; antes solo el panel web
// sabía hacerlo, armando la orden y calculando los insumos en el navegador). Las mismas reglas del panel:
// - Al confirmar un pedido nace su orden de producción, ya «Confirmado», si hay stock para prepararlo.
// - Al pasar a «En cocina» (o saltar más allá) se descuentan una sola vez los insumos de su ficha técnica:
//   lo que el cliente pidió quitar («Sin cebolla») no se descuenta; las salsas de la casa salen por porción y las
//   bebidas/adiciones de reventa por unidad (si ya se compraron).
// - Una orden hecha a mano para preparar un producto de insumo (salsa de la casa) suma lo preparado al terminar.
// - El pedido y su venta siguen a su orden (pedido.service.seguirProduccion).
const AppError = require('../errors/AppError');
const { withTransaction } = require('../../config/db');
const Panel = require('../models/panel.model');
const Pedido = require('../models/pedido.model');
const Stock = require('../models/stock.model');
const Consumo = require('./consumo.service');
const Reglas = require('../utils/reglasPanel');
const cfg = require('../../config/panel.modulos').ordenes_produccion;

const ESTADOS = ['Recibido', 'Confirmado', 'En cocina', 'En camino', 'Entregado'];
const rango = (e) => ESTADOS.indexOf(e);
const fueraDeCocina = (e) => ['En camino', 'Entregado'].includes(e);
const clave = (n) => String(n ?? '').trim().toLowerCase();
const esDePedido = (fila) => /^PED-/i.test(String(fila?.[15] ?? '').trim());
const redondeo = (n) => Math.round(n * 1000) / 1000;
// El motivo de un 409 de `necesidades` (insumo inexistente o unidad sin conversión); otro error se relanza
const comoMotivo = (e) => {
  if (e instanceof AppError) return e.message;
  throw e;
};

// La hora como la guarda el panel (Colombia): fecha AAAA-MM-DD, «16:37» al crear y «4:37:05 PM» al cambiar
const ahora = (d = new Date()) => {
  const zona = { timeZone: 'America/Bogota' };
  const fecha = d.toLocaleDateString('en-CA', zona);
  const hora = d.toLocaleTimeString('en-GB', { ...zona, hour: '2-digit', minute: '2-digit' });
  const [h, m, s] = d.toLocaleTimeString('en-GB', { ...zona, hour12: false }).split(':').map(Number);
  const reloj = `${h % 12 || 12}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')} ${h >= 12 ? 'PM' : 'AM'}`;
  return { fecha, hora, reloj };
};

// «Sin lechuga, cebolla · bien asada» → ['lechuga', 'cebolla'] (lo que no se descuenta)
const sinEnNota = (nota = '') =>
  /^Sin ([^·]+)/.exec(String(nota).trim())?.[1].split(',').map((s) => s.trim().toLowerCase()).filter(Boolean) ?? [];

// Las líneas de un pedido como las arma el panel: cada producto y, debajo, sus adiciones
const lineasDePedido = (pedido, codigo) => {
  const panel = Array.isArray(pedido.datos_panel) ? pedido.datos_panel : null;
  if (panel) {
    // Pedido hecho en el panel: sus líneas ya vienen en [10]
    try {
      const lineas = JSON.parse(String(panel[10] ?? '[]'));
      if (Array.isArray(lineas) && lineas.length) {
        return lineas
          .filter((l) => String(l?.product ?? '').trim() && Number(l?.quantity) > 0)
          .map((l) => ({
            id: String(l.id), name: String(l.product).trim(), quantity: Number(l.quantity), category: String(l.category ?? ''),
            ...(l.parentId ? { parentId: String(l.parentId) } : {}),
            ...(Array.isArray(l.sauces) && l.sauces.length ? { sauces: l.sauces.map(String) } : {}),
            ...(l.note ? { note: String(l.note) } : {}),
          }));
      }
    } catch { /* sin líneas: se usan sus productos de la tienda */ }
  }
  return (pedido.items || []).flatMap((item, i) => {
    const id = `${codigo}-line-${i}`;
    const detalle = item.detalle || {};
    const salsas = detalle.salsas || [];
    return [
      { id, name: item.producto, quantity: Number(item.cantidad), category: item.categoria || '',
        ...(salsas.length ? { sauces: salsas } : {}), ...(detalle.nota ? { note: String(detalle.nota) } : {}) },
      ...(detalle.adiciones || []).map((a, j) => ({
        id: `${id}-addition-${j}`, name: a.nombre, quantity: Number(a.cantidad) * Number(item.cantidad),
        category: 'Adiciones', parentId: id,
      })),
    ];
  });
};

// «Hamburguesa Mini ×2, Perro + 1 adición» (lo que muestra la lista de órdenes)
const etiqueta = (lineas) => {
  const productos = lineas.filter((l) => !l.parentId);
  const adiciones = lineas.length - productos.length;
  const totales = new Map();
  productos.forEach((l) => totales.set(l.name, (totales.get(l.name) ?? 0) + l.quantity));
  return [...totales].map(([p, n]) => (n > 1 ? `${p} ×${n}` : p)).join(', ') +
    (adiciones ? ` + ${adiciones} ${adiciones === 1 ? 'adición' : 'adiciones'}` : '');
};

// Lo que hay que sacar del stock para preparar la orden: Map clave → { insumo, cantidad, medida }.
// Lanza un 409 si un insumo de la ficha no existe o su unidad no se puede convertir (como el panel).
const necesidades = async (c, fila) => {
  const lineas = Consumo.lineasDe(fila).filter((l) => !l.reuse);
  const nombres = [...new Set(lineas.flatMap((l) => [l.name, ...(l.sauces || []), ...(l.onlySupplies || []).map((p) => p?.name)]).map(clave))];
  const necesita = new Map();
  if (!nombres.length) return necesita;
  const sumar = (insumo, cantidad, medida) => {
    const k = clave(insumo);
    necesita.set(k, { insumo, cantidad: (necesita.get(k)?.cantidad ?? 0) + cantidad, medida });
  };
  const [{ rows: recetas }, { rows: articulos }, { rows: comprados }] = await Promise.all([
    c.query(
      `SELECT lower(trim(p.nombre)) AS producto, i.nombre AS insumo, fi.cantidad::float AS cantidad, fi.medida,
              i.medida AS base, i.unidades_paquete, i.contenido_unidad
         FROM insumos_productos p
         JOIN fichas_tecnicas f ON f.id_insumo_producto = p.id_insumo_producto
         JOIN ficha_tecnica_insumos fi ON fi.id_ficha_tecnica = f.id_ficha_tecnica
         JOIN insumos_productos i ON i.id_insumo_producto = fi.id_insumo_producto
        WHERE lower(trim(p.nombre)) = ANY($1::text[])`, [nombres]),
    c.query(
      `SELECT lower(trim(nombre)) AS clave, nombre, tipo, medida AS base, porcion::float AS porcion, tiene_ficha_tecnica,
              unidades_paquete, contenido_unidad, ${Stock.CON_STOCK} AS con_stock
         FROM insumos_productos WHERE lower(trim(nombre)) = ANY($1::text[])`, [nombres]),
    // Una bebida o adición de reventa solo lleva su stock desde que se compró
    c.query(
      `SELECT DISTINCT lower(trim(i.nombre)) AS clave FROM detalle_compras d
         JOIN insumos_productos i ON i.id_insumo_producto = d.id_insumo_producto
        WHERE lower(trim(i.nombre)) = ANY($1::text[])`, [nombres]),
  ]);
  const articulo = new Map(articulos.map((a) => [a.clave, a]));
  const compradas = new Set(comprados.map((r) => r.clave));
  const paquete = (i) => (Number(i.unidades_paquete) > 0 ? { tamano: Number(i.unidades_paquete), unidad: i.contenido_unidad || 'und' } : undefined);
  // Salsa de la casa (insumo con ficha): en un pedido se sirve hecha, una porción de su stock por cada una
  const deLaCasa = (nombre) => {
    const a = articulo.get(clave(nombre));
    return a && a.tipo === 'INSUMO' && a.tiene_ficha_tecnica ? a : null;
  };
  const servir = (nombre, veces) => {
    const a = deLaCasa(nombre);
    if (a && Number(a.porcion) > 0 && veces > 0) sumar(a.nombre, Number(a.porcion) * veces, a.base);
    return !!a;
  };
  const delPedido = esDePedido(fila);

  for (const l of lineas) {
    if (delPedido) {
      for (const salsa of l.sauces || []) servir(salsa, l.quantity);
      if (servir(l.name, l.quantity)) continue;
    }
    if (l.onlySupplies?.length) {
      for (const parte of l.onlySupplies) {
        const a = articulo.get(clave(parte?.name));
        const cantidad = a ? Consumo.aBase(Number(parte.quantity), parte.unit || a.base, a.base, paquete(a)) : null;
        if (cantidad === null) throw AppError.conflict(`revisa que «${parte?.name}» exista en inventario y su unidad.`);
        sumar(a.nombre, cantidad * l.quantity, a.base);
      }
      continue;
    }
    // Bebida o adición de reventa (producto con su propio stock): una vendida = una que sale, si ya se compró
    const a = articulo.get(clave(l.name));
    if (a && a.tipo === 'PRODUCTO' && a.con_stock) {
      if (compradas.has(clave(l.name))) sumar(a.nombre, l.quantity, 'und');
      continue;
    }
    const quitar = sinEnNota(l.note);
    for (const r of recetas.filter((x) => x.producto === clave(l.name) && !quitar.includes(clave(x.insumo)))) {
      const porUnidad = Consumo.aBase(r.cantidad, r.medida, r.base, paquete(r));
      if (porUnidad === null) {
        throw AppError.conflict(`revisa que «${r.insumo}» exista en inventario y que la unidad de la ficha técnica se pueda pasar a la del insumo.`);
      }
      sumar(r.insumo, porUnidad * l.quantity, r.base);
    }
  }
  return necesita;
};

// '' si alcanza todo; si no, cuál falta y cuánto (mismo texto que el panel)
const faltante = async (c, necesita) => {
  if (!necesita.size) return '';
  const { rows } = await c.query(
    `SELECT lower(trim(nombre)) AS clave, stock::float AS stock FROM insumos_productos
      WHERE lower(trim(nombre)) = ANY($1::text[]) AND ${Stock.CON_STOCK}`, [[...necesita.keys()]]);
  const stock = new Map(rows.map((r) => [r.clave, r.stock]));
  for (const [k, { insumo, cantidad, medida }] of necesita) {
    const hay = stock.get(k);
    if (!(hay >= cantidad - 1e-9)) {
      return `stock insuficiente de «${insumo}». Se necesitan ${redondeo(cantidad)} ${medida} y hay ${redondeo(hay ?? 0)} ${medida}.`;
    }
  }
  return '';
};

// Número de salida, prioridad y código siguientes (una orden a la vez: el candado evita códigos repetidos)
const siguientes = async (c) => {
  await c.query("SELECT pg_advisory_xact_lock(hashtext('ordenes-produccion'))");
  return (await c.query(
    `SELECT COALESCE(MAX(substring(numero_orden from '^OP-(\\d+)$')::int), 0) AS codigo,
            COALESCE(MAX(prioridad), 0) AS prioridad,
            COALESCE(MAX(CASE WHEN datos_panel->>10 ~ '^\\d+(\\.\\d+)?$' THEN (datos_panel->>10)::numeric END), 0)::float AS salida
       FROM ordenes_produccion`)).rows[0];
};

// La fila con su nuevo estado: hora, historial, salida de cocina y la marca de «insumos descontados»
const filaAvanzada = (anterior, estado, { consume, salida }, t = ahora()) => {
  const fila = [...anterior];
  while (fila.length < 17) fila.push('');
  fila[6] = t.fecha; // [4]-[5] keep the creation; [6]-[7] are the last change
  fila[7] = t.reloj;
  fila[8] = estado;
  let historial = [];
  try {
    const h = JSON.parse(String(anterior[12] ?? '[]'));
    if (Array.isArray(h)) historial = h;
  } catch { /* sin historial */ }
  fila[12] = JSON.stringify([...historial, { status: estado, date: t.fecha, time: t.reloj }]);
  fila[11] = estado !== 'Recibido' || String(anterior[11]).toLowerCase() === 'sí' ? 'Sí' : 'No';
  if (consume) fila[14] = 'Sí';
  if (fueraDeCocina(estado)) {
    if (!fueraDeCocina(String(anterior[8]))) {
      fila[9] = `${t.fecha} ${t.reloj}`;
      fila[10] = salida + 1;
    }
  } else {
    fila[9] = '';
    fila[10] = 0;
  }
  return fila;
};

// Mueve una orden (ya bloqueada) a `estado` dentro de la transacción `c`. Devuelve lo de seguirProduccion.
const avanzarEnTransaccion = async (c, id, anterior, estado, idUsuario) => {
  const previo = String(anterior[8] || 'Recibido');
  if (previo === estado) return null;
  if (rango(estado) < 0) throw AppError.badRequest(`«${estado}» no es un estado de producción.`);
  const consume = rango(estado) >= rango('En cocina') && String(anterior[14]) !== 'Sí';
  let necesita = new Map();
  if (estado === 'Confirmado' || consume) {
    const motivo = await necesidades(c, anterior).then((n) => { necesita = n; return faltante(c, n); }, comoMotivo);
    if (motivo) throw AppError.conflict(`No se puede pasar a «${estado}»: ${motivo} La orden sigue en «${previo}».`);
  }
  // Una orden hecha a mano para preparar un producto de insumo suma lo preparado al salir de cocina
  const preparado = [];
  if (fueraDeCocina(estado) && !fueraDeCocina(previo) && !esDePedido(anterior)) {
    const lineas = Consumo.lineasDe(anterior).filter((l) => !l.reuse);
    const { rows } = await c.query(
      `SELECT lower(trim(nombre)) AS clave, nombre FROM insumos_productos
        WHERE lower(trim(nombre)) = ANY($1::text[]) AND tipo = 'INSUMO' AND tiene_ficha_tecnica`,
      [lineas.map((l) => clave(l.name))]);
    const deLaCasa = new Map(rows.map((r) => [r.clave, r.nombre]));
    for (const l of lineas) if (deLaCasa.has(clave(l.name))) preparado.push({ insumo: deLaCasa.get(clave(l.name)), cantidad: l.quantity });
  }
  const { salida } = fueraDeCocina(estado) && !fueraDeCocina(previo) ? await siguientes(c) : { salida: 0 };
  const fila = filaAvanzada(anterior, estado, { consume, salida });
  const rechazo = Reglas.revisarProduccion(anterior, fila, { viaAvanzar: true });
  if (rechazo) throw AppError.conflict(rechazo);
  const numero = String(fila[0] ?? '').trim();
  if (consume && necesita.size) {
    await Consumo.descontarCon(c, { numero_orden: numero, insumos: [...necesita.values()].map(({ insumo, cantidad }) => ({ insumo, cantidad })) }, idUsuario);
  }
  if (preparado.length) await Consumo.ingresarCon(c, { numero_orden: numero, productos: preparado }, idUsuario);
  const { id_usuario, ...columnas } = await cfg.columnas(fila, idUsuario);
  await Panel.actualizarConCliente(c, cfg, id, columnas, fila);
  const PedidoService = require('./pedido.service');
  return PedidoService.seguirProduccion(c, anterior[15] || numero, columnas.estado, idUsuario);
};

// POST /ordenes-produccion/:id/estado — la orden pasa a `estado` (y su pedido con ella)
const cambiarEstadoOrden = async (id, estado, idUsuario, { soloDePedido = false } = {}) => {
  const seguimiento = await withTransaction(async (c) => {
    const anterior = await Panel.datos(cfg, id, c, true);
    if (!anterior) throw AppError.notFound('Orden de producción no encontrada');
    if (soloDePedido && !esDePedido(anterior)) {
      throw AppError.forbidden('Con el permiso de pedidos solo puedes mover la orden de producción de un pedido.');
    }
    return avanzarEnTransaccion(c, id, anterior, estado, idUsuario);
  });
  await require('./pedido.service').avisarSeguimiento(seguimiento);
  return { id: Number(id), estado };
};

// POST /pedidos/:id/estado — el pedido avanza (Recibido → Confirmado → En cocina → En camino → Entregado).
// Al confirmarlo nace su orden de producción; de ahí en adelante se mueve su orden y el pedido la sigue.
const cambiarEstadoPedido = async (idPedido, estado, idUsuario) => {
  const PedidoService = require('./pedido.service');
  const FLUJO = Reglas.FLUJO_PEDIDO;
  if (!FLUJO.includes(estado)) throw AppError.badRequest(`«${estado}» no es un estado del pedido.`);
  let antes;
  const seguimientos = [];
  await withTransaction(async (c) => {
    // Un pedido hecho en el panel no tiene cliente con cuenta (obtenerPorId lo pide): se lee de la tabla; sus
    // productos están en su fila del panel
    const p = (await Pedido.obtenerPorId(idPedido, c, true)) || (await c.query(
      `SELECT id_pedido, id_cliente, estado, estado_pago, observacion, '[]'::json AS items
         FROM pedidos WHERE id_pedido = $1 FOR UPDATE`, [idPedido])).rows[0];
    if (!p) throw AppError.notFound('Pedido no encontrado');
    antes = p.estado;
    // El código y la fila del panel (los pedidos hechos en el panel traen ahí sus líneas)
    const extra = (await c.query('SELECT codigo, datos_panel FROM pedidos WHERE id_pedido = $1', [p.id_pedido])).rows[0] || {};
    p.datos_panel = extra.datos_panel;
    const codigo = extra.codigo || require('./ventaPedido.service').codigoPedido(p.id_pedido);
    if (['Entregado', 'Cancelado'].includes(p.estado)) throw AppError.conflict(`El pedido ya está ${p.estado}; no se puede cambiar su estado.`);
    if (FLUJO.indexOf(estado) < FLUJO.indexOf(p.estado || 'Recibido')) {
      throw AppError.conflict(`El pedido ya está «${p.estado}»; no puede volver a «${estado}». Recarga.`);
    }
    if (estado === 'Entregado' && p.estado_pago !== 'Pagado') throw AppError.conflict(Reglas.PAGO_PENDIENTE_ENTREGA);

    if (rango(estado) >= rango('Confirmado')) {
      const ordenes = (await c.query(
        `SELECT id_orden_produccion AS id, datos_panel FROM ordenes_produccion
          WHERE datos_panel->>15 = $1 ORDER BY id_orden_produccion FOR UPDATE`, [codigo])).rows;
      if (!ordenes.length) {
        // Su orden de producción nace aquí, ya «Confirmado»: de ahí en adelante ninguno de los dos se edita
        if (estado !== 'Confirmado') throw AppError.conflict('Primero pasa el pedido a «Confirmado»: ahí se crea su orden de producción.');
        const lineas = lineasDePedido(p, codigo);
        if (!lineas.length) throw AppError.conflict('Este pedido no tiene productos para enviar a producción.');
        // Los productos de la tienda no traen su categoría: la orden la muestra, como las que arma el panel
        const sinCategoria = [...new Set(lineas.filter((l) => !l.category).map((l) => clave(l.name)))];
        if (sinCategoria.length) {
          const { rows } = await c.query(
            `SELECT lower(trim(ip.nombre)) AS clave, cat.nombre_categoria AS categoria
               FROM insumos_productos ip JOIN categorias cat ON cat.id_categoria = ip.id_categoria
              WHERE lower(trim(ip.nombre)) = ANY($1::text[])`, [sinCategoria]);
          const categoria = new Map(rows.map((r) => [r.clave, r.categoria]));
          for (const l of lineas) if (!l.category) l.category = categoria.get(clave(l.name)) || '';
        }
        const t = ahora();
        const sig = await siguientes(c);
        const fila = [
          `OP-${String(sig.codigo + 1).padStart(4, '0')}`, etiqueta(lineas),
          lineas.filter((l) => !l.parentId).reduce((s, l) => s + l.quantity, 0), sig.prioridad + 1,
          t.fecha, t.hora, t.fecha, t.hora, 'Confirmado', '', 0, 'Sí',
          JSON.stringify([{ status: 'Confirmado', date: t.fecha, time: t.hora }]),
          JSON.stringify(lineas), 'No', codigo, String(p.observacion ?? ''),
        ];
        // Confirmar lo manda a cocina: no sin los insumos para hacerlo
        const motivo = await necesidades(c, fila).then((n) => faltante(c, n), comoMotivo);
        if (motivo) throw AppError.conflict(`No se puede confirmar el pedido ${codigo}: ${motivo} El pedido sigue en «${p.estado || 'Recibido'}».`);
        const { id_usuario, ...columnas } = await cfg.columnas(fila, idUsuario);
        await Panel.crearConCliente(c, cfg, columnas, fila);
        await Pedido.actualizar(c, p.id_pedido, { produccion_autorizada: true, registros_produccion: [fila] });
        // Un pedido hecho en el panel muestra su autorización en su fila ([9])
        await c.query(
          `UPDATE pedidos SET datos_panel = jsonb_set(datos_panel, '{9}', '"Autorizada"')
            WHERE id_pedido = $1 AND datos_panel IS NOT NULL`, [p.id_pedido]);
      } else {
        for (const o of ordenes) {
          const actual = String(o.datos_panel?.[8] || 'Recibido');
          if (actual === 'Producto no conforme' || rango(actual) >= rango(estado)) continue;
          seguimientos.push(await avanzarEnTransaccion(c, o.id, o.datos_panel, estado, idUsuario));
        }
      }
    }
    // El pedido queda en su estado (si su orden ya lo movió, no se repite)
    const ahoraEsta = (await c.query('SELECT estado FROM pedidos WHERE id_pedido = $1', [p.id_pedido])).rows[0]?.estado;
    if (ahoraEsta !== estado) {
      await Pedido.actualizar(c, p.id_pedido, { estado });
      // …y en la fila del panel ([7]), si el pedido se hizo allí
      await c.query(
        `UPDATE pedidos SET datos_panel = jsonb_set(datos_panel, '{7}', to_jsonb($2::text))
          WHERE id_pedido = $1 AND datos_panel IS NOT NULL`, [p.id_pedido, estado]);
      await Pedido.registrarEstado(c, p.id_pedido, estado, idUsuario);
      await require('./ventaPedido.service').reflejarEstado(c, p.id_pedido, estado);
    }
  });
  for (const s of seguimientos) await PedidoService.avisarSeguimiento(s);
  const pedido = await Pedido.obtenerPorId(idPedido);
  const Eventos = require('./pedidoEventos.service');
  Eventos.publicarCambioPanel('pedidos');
  // Correo y aviso solo a un cliente con cuenta (un pedido del panel no tiene)
  if (!pedido) return { id_pedido: Number(idPedido), estado };
  require('./pedidoCorreos.service').avisarCambio(antes, pedido);
  Eventos.publicarEstadoProduccion({
    idCliente: pedido.id_cliente, idPedido: pedido.id_pedido, estado: pedido.estado, estado_produccion: pedido.estado_produccion,
  });
  return pedido;
};

module.exports = { cambiarEstadoPedido, cambiarEstadoOrden, necesidades, faltante, filaAvanzada, lineasDePedido, etiqueta, sinEnNota };
