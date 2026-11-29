const { z } = require('zod');

const idParam = z.object({ id: z.coerce.number().int().positive() });
// Comprobante: imagen en data URL (la app la reduce a 1000 px en JPEG)
const comprobante = z.string().regex(/^data:image\/(jpeg|png|webp);base64,/, 'El comprobante debe ser una imagen').max(900_000);
const texto = (max) => z.string().trim().max(max);
const ubicacion = z.object({
  lat: z.number().finite().min(-90).max(90),
  lon: z.number().finite().min(-180).max(180),
});

const items = z
  .array(z.object({
    producto: texto(150).min(1),
    cantidad: z.number().int().positive().max(999),
    salsas: z.array(texto(100)).max(20).default([]),
    nota: texto(200).optional(),
    adiciones: z.array(z.object({ nombre: texto(150).min(1), cantidad: z.number().int().positive().max(999) })).max(30).default([]),
  }))
  .min(1, 'El pedido no tiene productos');

const crearPedido = z.object({
  nombre: texto(150).min(2),
  telefono: texto(30).min(7),
  tipo_entrega: z.enum(['local', 'domicilio', 'recoger']).default('domicilio'),
  direccion: texto(300).min(3),
  id_barrio: z.coerce.number().int().positive().optional(),
  nombre_barrio: texto(120).min(2).optional(),
  distancia_km: z.number().finite().min(0).optional(),
  ubicacion: ubicacion.optional(),
  notas: texto(1000).optional(),
  pago: texto(30).min(1),   // Efectivo, Nequi, Daviplata...
  comprobante: comprobante.optional(),
  // Con comprobante: cuánto se transfirió (lo revisa el validador); la referencia del banco ya no se pide
  referencia_pago: texto(40).optional(),
  // La app no encontró datos de una transferencia en la imagen y el cliente la envió igual (el panel lo avisa)
  comprobante_dudoso: z.boolean().optional(),
  // Parte por transferencia (con comprobante) y el resto en efectivo al recibir
  pago_mixto: z.object({ transferencia: z.number().int().positive().max(10_000_000) }).optional(),
  valor_pago: z.number().int().positive().max(10_000_000).optional(),
  items,
}).refine((d) => d.tipo_entrega !== 'domicilio' || d.id_barrio !== undefined || d.nombre_barrio !== undefined, {
  message: 'Selecciona un barrio válido',
}).refine((d) => !d.pago_mixto || (d.pago !== 'Efectivo' && d.comprobante), {
  message: 'El pago mixto necesita la transferencia con su comprobante',
});

const subirComprobante = z.object({
  comprobante,
  referencia: texto(40).optional(),
  dudoso: z.boolean().optional(),
  valor: z.number().int().positive().max(10_000_000),
});
const quitarComprobante = z.object({ id: z.coerce.number().int().positive(), indice: z.coerce.number().int().min(0).max(20) });

const actualizarPedido = z
  .object({
    estado: texto(30).min(1),
    estado_pago: z.enum(['Pendiente', 'Pendiente de verificación', 'Abonado', 'Pagado', 'Rechazado']),
    motivo_rechazo_pago: texto(500).nullable(),
    valor_recibido: z.number().int().positive().max(10_000_000),
    produccion_autorizada: z.boolean(),
    registros_produccion: z.array(z.array(z.union([z.string(), z.number()]))).max(200),
    // El cliente pagó en el local un pedido de contraentrega a domicilio (el admin lo deja «Pagado»)
    pagado_en_local: z.boolean(),
  })
  .partial()
  .refine((o) => Object.keys(o).length > 0, { message: 'Envía al menos un campo' });

const solicitarDevolucion = z.object({
  motivo: texto(300).min(10, 'Cuéntanos qué pasó (mínimo 10 caracteres).'),
  reemplazo: texto(150).min(1).optional(),
  productos: z.array(z.object({
    id_pedido_detalle: z.number().int().positive(),
    cantidad: z.number().int().positive().max(999),
  })).min(1, 'Selecciona al menos un producto para devolver.'),
});

const cambiarProductos = z.object({ items });
// El domiciliario: cuánto efectivo recibió o la foto del comprobante
const entregar = z.object({ efectivo: z.number().int().min(0).max(10_000_000).optional(), foto: comprobante.optional() });

const { FLUJO_PEDIDO } = require('../utils/reglasPanel');
const cambiarEstado = z.object({ estado: z.enum(FLUJO_PEDIDO) });

module.exports = { idParam, cambiarEstado, crearPedido, cambiarProductos, entregar, subirComprobante, actualizarPedido, quitarComprobante, solicitarDevolucion };
