const { z } = require('zod');

const idParam = z.object({ id: z.coerce.number().int().positive() });
// Hoy en Colombia (AAAA-MM-DD): una compra no puede tener fecha futura
const hoy = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Bogota' });
const fecha = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'La fecha debe tener formato AAAA-MM-DD')
  .refine((f) => f <= hoy(), 'La fecha de compra no puede ser posterior a hoy');

const itemCompra = z.object({
  id_insumo_producto: z.number().int().positive(),
  cantidad: z.number().int("Va en números enteros (g, ml o und)").positive(),
  costo_unitario: z.number().nonnegative(),
  empaque: z.string().trim().max(1024).nullable().optional(),
}).transform((item, ctx) => {
  if (!item.empaque?.startsWith('Caja surtida:')) return item;
  const match = /^Caja surtida: (\d+) × (\d+) und a \$([\d.]+) · (.+)$/.exec(item.empaque);
  const count = Number(match?.[1]);
  const per = Number(match?.[2]);
  const price = Number(match?.[3]);
  const flavors = match?.[4].split(', ').map((line) => /^(\d+) ([^|;,·\r\n]{1,40})$/.exec(line)) || [];
  const names = flavors.map((flavor) => flavor?.[2].normalize('NFD').replace(/\p{M}/gu, '').trim().toLowerCase());
  if (!Number.isSafeInteger(count) || count < 1 || !Number.isSafeInteger(per) || per < 2 ||
      !Number.isFinite(price) || price <= 0 || price > 999999999 ||
      flavors.length < 2 || flavors.length > 12 || names.some((name) => !name) ||
      new Set(names).size !== names.length ||
      flavors.some((flavor) => Number(flavor?.[1]) < 1) ||
      flavors.reduce((total, flavor) => total + Number(flavor?.[1]), 0) !== per ||
      count * per !== item.cantidad || item.cantidad > 999999999 ||
      Math.round((price / per) * 100) / 100 !== item.costo_unitario ||
      Math.round(count * price * 100) / 100 >= 10000000000) {
    ctx.addIssue({ code: 'custom', path: ['empaque'], message: 'Revisa los sabores, cantidades y precio de la caja surtida.' });
    return z.NEVER;
  }
  return { ...item, subtotal_empaque: Math.round(count * price * 100) / 100 };
});

const compra = z.object({
  id_proveedor: z.number().int().positive(),
  fecha,
  iva: z.number().nonnegative().optional(),
  items: z
    .array(itemCompra)
    .min(1, 'Agrega al menos un insumo'),
});

// Anular exige un motivo (queda en el detalle); una compra anulada no se reactiva
const estado = z.object({ estado: z.literal('ANULADA'), motivo: z.string().trim().min(5, 'Escribe el motivo de la anulación (mínimo 5 caracteres).').max(300) });

module.exports = { idParam, crearCompra: compra, actualizarCompra: compra, estado };
