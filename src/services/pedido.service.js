const Pedido = require('../models/pedido.model');
const InsumoProducto = require('../models/insumoProducto.model');
const Barrio = require('../models/barrio.model');
const { withTransaction } = require('../../config/db');
const { PEDIDO_MONTO_APROBACION } = require('../../config/constants');
const AppError = require('../errors/AppError');
const Estimador = require('./estimador.service');
const VentaPedido = require('./ventaPedido.service');
const Eventos = require('./pedidoEventos.service');
const Correos = require('./pedidoCorreos.service');
const Soporte = require('../utils/soportePago');

const normalizar = (s) => String(s).normalize('NFD').replace(/[̀-ͯ]/g, '').trim().toLowerCase();

const listar = () => Pedido.listar();
// El cliente ve los cambios de su pedido, pero no quién del equipo los hizo
const listarMios = async (idCliente) =>
  (await Pedido.listarDeCliente(idCliente)).map((p) => ({ ...p, historial: p.historial.map(({ estado, fecha }) => ({ estado, fecha })) }));

// Cambios de pago en el historial (la columna admite 30 caracteres)
const PAGO_EN_HISTORIAL = {
  Pagado: 'Pago recibido',
  Rechazado: 'Pago rechazado',
  'Pendiente de verificación': 'Pago por verificar',
  Pendiente: 'Pago pendiente',
};

const { PAGO_PENDIENTE_ENTREGA, FLUJO_PEDIDO, FLUJO_PAGO, EDITABLES, PRODUCTOS_BLOQUEADOS, cobraDomiciliario, COBRO_DOMICILIARIO } = require('../utils/reglasPanel');
const Permiso = require('../models/permiso.model');

const obtener = async (id, c, bloquear = false) => {
  const p = bloquear ? await Pedido.obtenerPorId(id, c, true) : await Pedido.obtenerPorId(id, c);
  if (!p) throw AppError.notFound('Pedido no encontrado');
  return p;
};

// Calcula precios con el menú de la base (el navegador solo dice qué y cuánto pide).
// Las bebidas se pueden pedir solas o como acompañamiento. `gaseosas` trae el stock de bebidas y adiciones.
const cotizar = (items, catalogo, gaseosas = [], tipoEntrega) => {
  const buscar = (nombre, categorias, incluir = true) =>
    catalogo.find((p) => normalizar(p.nombre) === normalizar(nombre) && categorias.includes(p.categoria) === incluir);
  const EXTRAS = ['Adiciones', 'Salsas', 'Bebidas'];
  const unidadesPedidas = (nombre) => {
    const clave = normalizar(nombre);
    return items.reduce((total, item) => total + (normalizar(item.producto) === clave ? item.cantidad : 0) +
      item.cantidad * item.adiciones.filter((extra) => normalizar(extra.nombre) === clave)
        .reduce((cantidad, extra) => cantidad + extra.cantidad, 0), 0);
  };

  return items.map((it) => {
    // Las hamburguesas antes se llamaban solo "Sencilla", "Doble"...: un carrito viejo aún puede traer ese nombre.
    // Una bebida (Hit, Mr. Tea, una gaseosa) también se pide sola, mientras tenga stock comprado
    const producto = buscar(it.producto, EXTRAS, false) || buscar(it.producto, ['Bebidas']) || buscar(`Hamburguesa ${it.producto}`, ['Hamburguesas']);
    if (!producto) throw AppError.badRequest(`El producto «${it.producto}» no está disponible`);
    const comprado = gaseosas.find((g) => normalizar(g.nombre) === normalizar(producto.nombre));
    if (comprado) {
      // Sola y como adición en todo el pedido
      const pedidas = unidadesPedidas(producto.nombre);
      if (comprado.agotada || (comprado.stock != null && pedidas > comprado.stock)) {
        throw AppError.badRequest(comprado.agotada || !comprado.stock
          ? `«${producto.nombre}» se agotó por ahora. Quítalo del carrito o elige otro producto.`
          : `Solo quedan ${comprado.stock} de «${producto.nombre}». Pediste ${pedidas}.`);
      }
    }
    if (tipoEntrega === 'domicilio' && normalizar(producto.categoria) === 'hamburguesas' && it.salsas.length > 4) {
      throw AppError.badRequest(`«${producto.nombre}» admite hasta 4 salsas en pedidos a domicilio.`);
    }
    for (const s of it.salsas) {
      if (!buscar(s, ['Salsas'])) throw AppError.badRequest(`La salsa «${s}» no está disponible`);
    }
    const adiciones = it.adiciones.map((a) => {
      const extra = buscar(a.nombre, ['Adiciones', 'Bebidas']);
      // `gaseosas` trae también las adiciones: las dos llevan stock comprado
      const agotada = gaseosas.some((g) => g.agotada && normalizar(g.nombre) === normalizar(a.nombre));
      if (!extra || agotada) throw AppError.badRequest(`La adición «${a.nombre}» de «${producto.nombre}» no está disponible. Quítala del carrito para continuar.`);
      return { nombre: extra.nombre, cantidad: a.cantidad, precio: extra.precio };
    });
    // No more of each soda or addition than its stock (counting it across every line of the order)
    for (const a of adiciones) {
      const g = gaseosas.find((x) => normalizar(x.nombre) === normalizar(a.nombre));
      const pedidas = unidadesPedidas(a.nombre);
      if (g && g.stock != null && pedidas > g.stock)
        throw AppError.badRequest(`Solo quedan ${g.stock} de «${a.nombre}». Pediste ${pedidas}.`);
    }
    const unitario = producto.precio + adiciones.reduce((s, a) => s + a.cantidad * a.precio, 0);
    return {
      id_insumo_producto: producto.id_insumo_producto,
      producto: producto.nombre,
      categoria: producto.categoria,
      cantidad: it.cantidad,
      precio_unitario: producto.precio,
      subtotal: unitario * it.cantidad,
      detalle: { salsas: it.salsas, adiciones, ...(it.nota ? { nota: it.nota } : {}) },
    };
  });
};

// Con el inventario (menos lo que apartan los pedidos abiertos) se tienen que poder preparar todos los productos
// con ficha técnica; si no, dice cuántos de ese producto se alcanzan a preparar
const revisarStock = async (c, lineas, excluirPedido = 0) => {
  await Pedido.bloquearStock(c);
  const receta = await Pedido.insumosParaPreparar(c, [...new Set(lineas.map((l) => l.id_insumo_producto))], excluirPedido);
  if (!receta?.length) return;
  const cuantos = (producto) => lineas.filter((l) => l.id_insumo_producto === producto).reduce((s, l) => s + l.cantidad, 0);
  for (const r of receta) {
    const libre = r.stock - r.apartado;
    const pide = receta.filter((x) => x.insumo === r.insumo).reduce((s, x) => s + x.necesita * cuantos(x.producto), 0);
    if (r.necesita <= 0 || !cuantos(r.producto) || pide <= libre + 1e-9) continue;
    const otros = pide - r.necesita * cuantos(r.producto);
    const max = Math.max(0, Math.floor((libre - otros) / r.necesita + 1e-9));
    const nombre = lineas.find((l) => l.id_insumo_producto === r.producto).producto;
    throw AppError.badRequest(max > 0
      ? `Por ahora solo podemos preparar ${max} de «${nombre}» (no alcanza el insumo «${r.nombre}»). Pide menos o elige otro producto.`
      : `«${nombre}» se agotó por ahora: no alcanza el insumo «${r.nombre}». Quítalo del pedido o elige otro producto.`);
  }
};

const crear = async (d, idCliente) => {
  const tipoEntrega = d.tipo_entrega ?? 'domicilio';
  const lineas = cotizar(d.items, await Pedido.catalogoActivo(), await InsumoProducto.gaseosas(), tipoEntrega);
  const subtotal = lineas.reduce((s, l) => s + l.subtotal, 0);
  const id = await withTransaction(async (c) => {
    await revisarStock(c, lineas);
    const esDomicilio = tipoEntrega === 'domicilio';
    const { idBarrio, estimacion: estimacionInicial } = await Estimador.calcular(
      esDomicilio ? d.id_barrio ?? d.nombre_barrio : undefined,
      c,
      d.distancia_km,
      tipoEntrega,
      d.items,
      d.ubicacion,
    );
    const costoDomicilio = esDomicilio ? estimacionInicial.deliveryCost : 0;
    if (esDomicilio && costoDomicilio === null) {
      throw AppError.conflict('Todavía no tenemos la tarifa de domicilio para tu barrio: el costo está por confirmar. Escríbenos por WhatsApp o elige recoger en el local.');
    }
    const total = subtotal + costoDomicilio;
    // $150.000 o más: lo confirma El Parche y se abona el 50% por transferencia (con comprobante); el saldo al recibir
    const conAbono = total >= PEDIDO_MONTO_APROBACION;
    // Mixto: lo transferido queda como «abono» (lo revisa el validador) y el resto se cobra en efectivo al recibir
    const mixto = d.pago_mixto?.transferencia;
    if (mixto && mixto >= total) throw AppError.badRequest('En el pago mixto, la transferencia debe ser menor que el total: el resto se paga en efectivo.');
    if (mixto && conAbono && mixto < Math.ceil(total / 2)) {
      throw AppError.badRequest(`En pedidos de $${PEDIDO_MONTO_APROBACION.toLocaleString('es-CO')} o más, la transferencia debe ser al menos la mitad ($${Math.ceil(total / 2).toLocaleString('es-CO')}).`);
    }
    const abono = mixto || (conAbono ? Math.ceil(total / 2) : null);
    if (conAbono && (d.pago === 'Efectivo' || !d.comprobante)) {
      throw AppError.badRequest('Los pedidos de $150.000 o más se confirman con un abono del 50% por transferencia: sube el comprobante.');
    }
    const estado = conAbono ? 'Por confirmar' : 'Recibido';
    // Validador del comprobante: cubre lo que se debe, su referencia y su imagen no se usaron en otro pedido
    let soporte = null;
    if (d.comprobante) {
      soporte = { referencia: d.referencia_pago, valor: d.valor_pago, hash: Soporte.huella(d.comprobante), dudoso: !!d.comprobante_dudoso };
      const error = Soporte.revisar({
        pedido: { total, abono, estado_pago: 'Pendiente de verificación' },
        ...soporte, otros: await Pedido.soportesDeOtros(c, 0),
      });
      if (error) throw AppError.badRequest(error);
    }
    const idPedido = await Pedido.crear(c, {
      ...d,
      tipo_entrega: tipoEntrega,
      id_barrio: esDomicilio ? idBarrio : null,
      id_cliente: idCliente,
      subtotal,
      costo_domicilio_cop: costoDomicilio,
      total,
      estado,
      estimacion_inicial: estimacionInicial,
      estado_pago: d.pago === 'Efectivo' ? 'Pendiente' : 'Pendiente de verificación',
      abono,
      pago_mixto: !!mixto,
      soporte,
    });
    for (const l of lineas) await Pedido.crearDetalle(c, idPedido, l);
    // La orden de producción no nace aquí: el panel la crea cuando el pedido pasa a «Confirmado»
    await Pedido.registrarEstado(c, idPedido, estado, idCliente);
    return idPedido;
  });
  return obtener(id);
};

// Solo el panel: cambia los productos mientras el pedido está «Recibido» (antes de confirmarlo y de su orden de producción). Recalcula el total y, si el
// cliente ya había pagado, `abono` guarda lo recibido: el pago queda «Abonado» (falta cobrar la diferencia) o
// «Pagado» (si sobra, `diferencia` < 0 = lo que hay que devolverle). La venta del pedido sigue el nuevo total.
const fmtPesos = (n) => `$${Math.abs(n).toLocaleString('es-CO')}`;
const cambiarProductos = async (id, items, idUsuario) => {
  let pagado = 0;
  let diferencia = 0;
  await withTransaction(async (c) => {
    const p = await obtener(id, c, true);
    if (!EDITABLES.includes(p.estado) || p.estado_produccion || p.produccion_autorizada) throw AppError.conflict(PRODUCTOS_BLOQUEADOS(p.estado));
    const lineas = cotizar(items, await Pedido.catalogoActivo(), await InsumoProducto.gaseosas(), p.tipo_entrega);
    await revisarStock(c, lineas, p.id_pedido);
    const subtotal = lineas.reduce((s, l) => s + l.subtotal, 0);
    const total = subtotal + (Number(p.costo_domicilio_cop) || 0);
    pagado = p.estado_pago === 'Pagado' ? Math.max(Number(p.total) || 0, Number(p.abono) || 0)
      : p.estado_pago === 'Abonado' ? Number(p.abono) || Math.ceil((Number(p.total) || 0) / 2) : 0;
    diferencia = pagado ? total - pagado : 0;
    const estadoPago = pagado ? (total > pagado ? 'Abonado' : 'Pagado') : p.estado_pago;
    await Pedido.reemplazarDetalle(c, p.id_pedido, lineas);
    await Pedido.actualizar(c, p.id_pedido, { subtotal, total, ...(pagado ? { estado_pago: estadoPago, abono: pagado } : {}) });
    const nota = diferencia > 0 ? `Productos: cobrar ${fmtPesos(diferencia)}` : diferencia < 0 ? `Productos: devolver ${fmtPesos(diferencia)}` : 'Productos cambiados';
    await Pedido.registrarEstado(c, p.id_pedido, nota.slice(0, 30), idUsuario);
    const nuevo = await obtener(id, c);
    if (estadoPago === 'Pagado' && p.estado_pago !== 'Pagado') await VentaPedido.asegurarVenta(c, nuevo, idUsuario);
    else await VentaPedido.actualizarVenta(c, nuevo);
  });
  return { ...(await obtener(id)), pagado, diferencia };
};

// La orden de producción de un pedido cambió de estado (en la misma transacción): el pedido y su venta pasan al mismo
const seguirProduccion = async (c, codigo, estado, idUsuario) => {
  const n = /^PED-0*(\d+)$/i.exec(String(codigo || '').trim());
  if (!n || typeof estado !== 'string') return null;
  const r = await Pedido.actualizarEstadoProduccion(c, Number(n[1]), estado, idUsuario, String(codigo).trim());
  if (r && r.estado !== r.estado_anterior) await VentaPedido.reflejarEstado(c, r.id_pedido, r.estado, r.codigo);
  return r;
};
// Ya guardado: los paneles abiertos recargan pedidos y ventas, y el cliente ve el cambio (y su correo si aplica)
const avisarSeguimiento = async (r) => {
  if (!r) return;
  Eventos.publicarCambioPanel('pedidos');
  if (r.id_cliente == null) return;
  Eventos.publicarEstadoProduccion({ idCliente: r.id_cliente, idPedido: r.id_pedido, estado: r.estado, estado_produccion: r.estado_produccion });
  if (r.estado_anterior && r.estado !== r.estado_anterior) {
    const pedido = await Pedido.obtenerPorId(r.id_pedido).catch(() => null);
    if (pedido) Correos.avisarCambio(r.estado_anterior, pedido);
  }
};

// El domiciliario entrega un pedido a domicilio que va «En camino» y recibe lo que faltaba: el efectivo (cuánto) o
// la foto del comprobante. En una sola transacción queda «Pagado» y «Entregado», con su orden de producción y su
// venta. Sirve igual para la app móvil y para el panel (un pedido de la tienda o uno hecho en el panel).
const entregar = async (id, { efectivo, foto }, idUsuario) => {
  if (!(await Permiso.tieneRol(idUsuario, 'DOMICILIARIO'))) throw AppError.forbidden('Solo el domiciliario confirma la entrega y el cobro.');
  let r;
  let debe = 0;
  await withTransaction(async (c) => {
    r = await Pedido.paraEntrega(c, id);
    if (!r) throw AppError.notFound('Pedido no encontrado');
    const panel = r.datos_panel;
    const tipo = panel ? panel[3] : r.tipo_entrega;
    const estado = (panel ? panel[7] : r.estado) || 'Recibido';
    const pago = (panel ? panel[8] : r.estado_pago) || 'Pendiente';
    const total = Number(panel ? panel[6] : r.total) || 0;
    const abono = Number(panel ? panel[14] : r.abono) || 0;
    if (!/^domicilio$/i.test(String(tipo ?? ''))) throw AppError.conflict('Solo los pedidos a domicilio se entregan así.');
    if (estado !== 'En camino') throw AppError.conflict(`El pedido está «${estado}»: se entrega cuando va «En camino».`);
    debe = pago === 'Pagado' ? 0 : pago === 'Abonado' ? Math.max(0, total - (abono || Math.ceil(total / 2))) : total;
    if (debe > 0 && !foto && !(Number(efectivo) >= debe)) {
      throw AppError.badRequest(`Falta cobrar ${fmtPesos(debe)}: escribe el efectivo recibido o sube la foto del comprobante.`);
    }
    if (foto) await Pedido.agregarComprobante(c, r.id_pedido, { imagen: foto, referencia: 'Entrega', valor: debe, hash: Soporte.huella(foto), dudoso: false });
    await Pedido.marcarEntregado(c, r.id_pedido);
    if (debe > 0) await Pedido.registrarEstado(c, r.id_pedido, foto ? 'Pago recibido (comprobante)' : 'Pago recibido (efectivo)', idUsuario);
    await Pedido.registrarEstado(c, r.id_pedido, 'Entregado', idUsuario);
    // Su orden de producción va en el mismo estado (ya salió de cocina: no descuenta nada)
    const codigo = r.codigo || VentaPedido.codigoPedido(r.id_pedido);
    await Pedido.entregarOrdenProduccion(c, codigo);
    // La venta: la de un pedido de la tienda con sus productos; la de uno del panel con sus líneas
    if (pago !== 'Pagado') {
      await VentaPedido.asegurarVenta(c, panel
        ? { id_pedido: r.id_pedido, total, cliente: panel[1], metodo_pago: panel[4], pago_mixto: panel[5] === 'Mixto', estado: 'Entregado', items: [] }
        : await obtener(r.id_pedido, c), idUsuario, panel ? { codigo, lineas: String(panel[10] ?? '[]') } : {});
    }
    await VentaPedido.reflejarEstado(c, r.id_pedido, 'Entregado', codigo);
  });
  Eventos.publicarCambioPanel('pedidos');
  if (r.id_cliente != null) {
    Eventos.publicarEstadoProduccion({ idCliente: r.id_cliente, idPedido: r.id_pedido, estado: 'Entregado', estado_produccion: 'Entregado' });
    const pedido = await Pedido.obtenerPorId(r.id_pedido).catch(() => null);
    if (pedido) Correos.avisarCambio(r.estado, pedido);
  }
  return { id_pedido: r.id_pedido, estado: 'Entregado', estado_pago: 'Pagado', cobrado: debe };
};

// La imagen de un comprobante (las listas no la traen): la ve el cliente dueño del pedido o quien puede ver pedidos
const imagenComprobante = async (id, indice, idUsuario) => {
  const r = await Pedido.imagenComprobante(id, indice);
  if (!r) throw AppError.notFound('Pedido no encontrado');
  if (r.id_cliente !== idUsuario && !(await Permiso.tienePermiso(idUsuario, 'PEDIDOS', 'VER'))) throw AppError.notFound('Pedido no encontrado');
  if (!r.imagen) throw AppError.notFound('Comprobante no encontrado');
  return { imagen: r.imagen };
};

// El cliente envía otro comprobante (puede mandar varios: el abono y el saldo, o uno nuevo si le rechazaron el anterior).
// Se guardan todos; si se lo habían rechazado, vuelve a revisión.
const MAX_COMPROBANTES = 5;
const subirComprobante = async (id, { comprobante, referencia, valor, dudoso }, idCliente) => {
  await withTransaction(async (c) => {
    const p = await obtener(id, c, true);
    if (p.id_cliente !== idCliente) throw AppError.notFound('Pedido no encontrado');
    if (p.estado_pago === 'Pagado' || ['Cancelado', 'Entregado'].includes(p.estado))
      throw AppError.conflict('Este pedido ya no recibe comprobantes.');
    if (p.pago_mixto && (p.estado_pago === 'Abonado' || p.comprobantes?.length || p.comprobante)) {
      throw AppError.conflict('Este pedido ya tiene un comprobante de transferencia. El saldo se paga en efectivo.');
    }
    if ((p.comprobantes?.length ?? 0) >= MAX_COMPROBANTES)
      throw AppError.conflict(`Ya enviaste ${MAX_COMPROBANTES} comprobantes; quita uno o escríbenos.`);
    const hash = Soporte.huella(comprobante);
    const error = Soporte.revisar({
      pedido: p, referencia, valor, hash, otros: await Pedido.soportesDeOtros(c, p.id_pedido),
      propios: (p.comprobantes || []).map(Soporte.comoSoporte).map((s) => ({ hash: s.hash || Soporte.huella(s.imagen) })),
    });
    if (error) throw AppError.badRequest(error);
    await Pedido.agregarComprobante(c, id, { imagen: comprobante, referencia, valor, hash, dudoso: !!dudoso });
    if (p.estado_pago === 'Rechazado')
      await Pedido.actualizar(c, id, { estado_pago: 'Pendiente de verificación', motivo_rechazo_pago: null });
  });
  return obtener(id);
};

// Panel: cambia estado, pago y autorización de producción (deja historial si cambia el estado).
// Al quedar «Pagado» se crea su venta (una sola), y la venta sigue el estado del pedido.
const actualizar = async (id, { valor_recibido, pagado_en_local, ...d }, idUsuario) => {
  let antes;
  await withTransaction(async (c) => {
    const p = await obtener(id, c, true);
    antes = p.estado;
    if (d.estado === 'Entregado' && d.estado !== p.estado &&
        (p.estado_pago !== 'Pagado' || (d.estado_pago && d.estado_pago !== 'Pagado'))) {
      throw AppError.conflict(PAGO_PENDIENTE_ENTREGA);
    }
    if (valor_recibido != null) {
      if (p.estado_pago !== 'Pendiente de verificación' || !p.comprobantes?.length) {
        throw AppError.conflict('El comprobante ya no está pendiente de revisión.');
      }
      if (valor_recibido < Soporte.valorEsperado(p)) {
        throw AppError.badRequest('El valor recibido no cubre el pago requerido.');
      }
      d.abono = valor_recibido;
      d.estado_pago = valor_recibido >= Number(p.total) ? 'Pagado' : 'Abonado';
    }
    // Contraentrega a domicilio: «Pagado» lo marca el domiciliario al entregar (o «Pagó en el local»)
    const cobroEnPuerta = d.estado_pago === 'Pagado' && p.estado_pago !== 'Pagado' && valor_recibido == null &&
      cobraDomiciliario({ tipo: p.tipo_entrega, metodo: p.metodo_pago, mixto: p.pago_mixto });
    if (cobroEnPuerta && !pagado_en_local && !(await Permiso.tieneRol(idUsuario, 'DOMICILIARIO'))) throw AppError.conflict(COBRO_DOMICILIARIO);
    if (cobroEnPuerta && pagado_en_local) await Pedido.registrarEstado(c, id, 'Pagó en el local', idUsuario);
    // Los pedidos antiguos ya entregados todavía pueden regularizar su estado de pago.
    if (d.estado && d.estado !== p.estado && ['Entregado', 'Cancelado'].includes(p.estado)) {
      throw AppError.conflict(`El pedido ya está ${p.estado}; no se puede cambiar su estado.`);
    }
    // Solo hacia adelante, igual que los pedidos del panel: un panel desactualizado (otra persona ya lo avanzó)
    // no deshace el estado ni el pago. Rechazar un comprobante (y volver a revisarlo) sí se permite.
    if (d.estado && d.estado !== p.estado && d.estado !== 'Cancelado' &&
        FLUJO_PEDIDO.indexOf(d.estado) < FLUJO_PEDIDO.indexOf(p.estado)) {
      throw AppError.conflict(`El pedido ya está «${p.estado}»; no puede volver a «${d.estado}». Recarga el panel.`);
    }
    if (d.estado_pago && d.estado_pago !== p.estado_pago && ![p.estado_pago, d.estado_pago].includes('Rechazado') &&
        FLUJO_PAGO.indexOf(d.estado_pago) < FLUJO_PAGO.indexOf(p.estado_pago)) {
      throw AppError.conflict(`El pago ya está «${p.estado_pago}»; no puede volver a «${d.estado_pago}». Recarga el panel.`);
    }
    await Pedido.actualizar(c, id, d);
    if (d.estado && d.estado !== p.estado) {
      await Pedido.registrarEstado(c, id, d.estado, idUsuario);
      await VentaPedido.reflejarEstado(c, id, d.estado);
    }
    if (d.estado_pago && d.estado_pago !== p.estado_pago && PAGO_EN_HISTORIAL[d.estado_pago]) {
      await Pedido.registrarEstado(c, id, PAGO_EN_HISTORIAL[d.estado_pago], idUsuario);
    }
    if (d.estado_pago === 'Pagado' && p.estado_pago !== 'Pagado') {
      await VentaPedido.asegurarVenta(c, await obtener(id, c), idUsuario);
    }
  });
  const pedido = await obtener(id);
  // Correo al cliente: «ya está en proceso» y «va en camino» (o «listo para recoger»)
  Correos.avisarCambio(antes, pedido);
  // Avisa al cliente para que su detalle del pedido se actualice sin recargar
  Eventos.publicarEstadoProduccion({
    idCliente: pedido.id_cliente, idPedido: pedido.id_pedido, estado: pedido.estado, estado_produccion: pedido.estado_produccion,
  });
  return pedido;
};

// El cliente quita un comprobante que subió por error, mientras nadie lo haya aprobado
const quitarComprobante = async (id, indice, idCliente) => {
  await withTransaction(async (c) => {
    const p = await obtener(id, c);
    if (p.id_cliente !== idCliente) throw AppError.notFound('Pedido no encontrado');
    if (['Abonado', 'Pagado'].includes(p.estado_pago) || ['Cancelado', 'Entregado'].includes(p.estado))
      throw AppError.conflict('Este comprobante ya se revisó; no se puede quitar.');
    if (indice >= (p.comprobantes?.length ?? 0)) throw AppError.notFound('Comprobante no encontrado');
    const quedan = await Pedido.quitarComprobante(c, id, indice);
    if (!quedan && p.estado_pago === 'Pendiente de verificación') await Pedido.actualizar(c, id, { estado_pago: 'Pendiente' });
  });
  return obtener(id);
};

// El cliente pide la devolución de un pedido entregado, hasta 24 h después de hacerlo; el personal la registra en Devoluciones
const PLAZO_DEVOLUCION_MS = 24 * 60 * 60 * 1000;
const solicitarDevolucion = async (id, { motivo, productos, reemplazo }, idCliente, ahora = Date.now()) => {
  await withTransaction(async (c) => {
    const p = await obtener(id, c, true);
    if (p.id_cliente !== idCliente) throw AppError.notFound('Pedido no encontrado');
    if (p.devolucion) throw AppError.conflict('Ya pediste la devolución de este pedido.');
    if (p.estado !== 'Entregado') throw AppError.conflict('Puedes pedir la devolución cuando el pedido esté entregado.');
    if (ahora - new Date(p.creado_en).getTime() > PLAZO_DEVOLUCION_MS)
      throw AppError.conflict('Ya pasaron más de 24 horas desde que hiciste el pedido; no se puede pedir la devolución.');
    if (!productos?.length) throw AppError.badRequest('Selecciona al menos un producto para devolver.');
    const elegidos = new Set();
    const lineas = new Map(p.items.map((linea) => [Number(linea.id_pedido_detalle), linea]));
    const seleccion = productos.map(({ id_pedido_detalle, cantidad }) => {
      const linea = lineas.get(id_pedido_detalle);
      if (!linea || elegidos.has(id_pedido_detalle) || !Number.isInteger(cantidad) || cantidad < 1 || cantidad > Number(linea.cantidad)) {
        throw AppError.badRequest('Revisa los productos y las cantidades de la devolución.');
      }
      elegidos.add(id_pedido_detalle);
      return { id_pedido_detalle, producto: linea.producto, cantidad, ...(linea.detalle?.nota ? { nota: linea.detalle.nota } : {}) };
    });
    let cambio;
    if (reemplazo) {
      if (p.estado_pago !== 'Pagado') throw AppError.conflict('El pedido debe estar pagado para aplicar el valor de la devolución.');
      const [nuevo] = cotizar(
        [{ producto: reemplazo, cantidad: 1, salsas: [], adiciones: [] }],
        await Pedido.catalogoActivo(), await InsumoProducto.gaseosas(),
      );
      const credito = Math.round(seleccion.reduce((total, item) => {
        const original = lineas.get(item.id_pedido_detalle);
        const adiciones = (original.detalle?.adiciones || []).reduce((sum, extra) => sum + Number(extra.cantidad) * Number(extra.precio), 0);
        return total + item.cantidad * (Number(original.precio_unitario) + adiciones);
      }, 0) * 100) / 100;
      const diferencia = Math.round((nuevo.subtotal - credito) * 100) / 100;
      if (!(credito > 0 && diferencia > 0) || credito > Number(p.total)) {
        throw AppError.badRequest('Elige un producto de mayor valor que los productos que vas a devolver.');
      }
      cambio = { producto: nuevo.producto, id_producto: nuevo.id_insumo_producto, precio: nuevo.subtotal, credito, diferencia };
    }
    if (cambio) await Pedido.solicitarDevolucion(c, id, motivo, seleccion, cambio);
    else await Pedido.solicitarDevolucion(c, id, motivo, seleccion);
  });
  Eventos.publicarCambioPanel('pedidos');
  return obtener(id);
};

const aprobarCambio = async (id, idUsuario) => {
  const result = await withTransaction(async (c) => {
    const anterior = await obtener(id, c, true);
    const cambio = anterior.devolucion?.cambio;
    if (!cambio || anterior.estado !== 'Entregado' || anterior.estado_pago !== 'Pagado') {
      throw AppError.conflict('Este pedido no tiene un cambio pendiente que se pueda aprobar.');
    }
    if (cambio.id_pedido_nuevo) return { id: cambio.id_pedido_nuevo, cliente: anterior.id_cliente };

    const codigo = VentaPedido.codigoPedido(anterior.id_pedido);
    const registrada = await c.query(
      `SELECT 1 FROM devoluciones d JOIN ventas v ON v.id_venta = d.id_venta
        WHERE v.pedido_asociado = $1 AND lower(coalesce(d.datos_panel->>9, 'activa')) NOT LIKE 'anulad%' LIMIT 1`,
      [codigo],
    );
    if (registrada.rowCount) throw AppError.conflict('La devolución de este pedido ya fue registrada.');

    const [linea] = cotizar(
      [{ producto: cambio.producto, cantidad: 1, salsas: [], adiciones: [] }],
      await Pedido.catalogoActivo(), await InsumoProducto.gaseosas(),
    );
    if (Number(linea.id_insumo_producto) !== Number(cambio.id_producto)) throw AppError.conflict('El producto elegido ya no está disponible.');
    await revisarStock(c, [linea]);
    const idNuevo = await Pedido.crear(c, {
      id_cliente: anterior.id_cliente, estado: 'Recibido', estado_pago: 'Pendiente',
      nombre: anterior.nombre_contacto, telefono: anterior.telefono_contacto,
      tipo_entrega: 'recoger', direccion: 'Recoger en el local', pago: 'Efectivo',
      notas: `Cambio de ${codigo}. Producto: ${fmtPesos(cambio.precio)}. Crédito: ${fmtPesos(cambio.credito)}. Cobrar al recoger: ${fmtPesos(cambio.diferencia)}.`,
      subtotal: cambio.diferencia, total: cambio.diferencia, costo_domicilio_cop: 0, id_barrio: null,
    });
    await Pedido.crearDetalle(c, idNuevo, { ...linea, precio_unitario: cambio.diferencia, subtotal: cambio.diferencia });
    await Pedido.registrarEstado(c, idNuevo, 'Recibido', idUsuario);
    await Pedido.registrarCambioAprobado(c, anterior.id_pedido, idNuevo);
    return { id: idNuevo, cliente: anterior.id_cliente };
  });
  Eventos.publicarCambioPanel('pedidos');
  Eventos.publicarEstadoProduccion({ idCliente: result.cliente, idPedido: result.id, estado: 'Recibido' });
  return { id_pedido: result.id };
};

module.exports = { aprobarCambio, listar, listarMios, obtener, imagenComprobante, crear, cambiarProductos, entregar, seguirProduccion, avisarSeguimiento, subirComprobante, quitarComprobante, solicitarDevolucion, actualizar, cotizar };
