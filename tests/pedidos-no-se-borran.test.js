// Un pedido nunca se borra (se anula: estado «Cancelado»), ni sus datos de entrega
const borrados = (router) =>
  router.stack.filter((capa) => capa.route?.methods.delete).map((capa) => capa.route.path);

test('domicilios no tiene DELETE: sus datos son parte del pedido', () => {
  expect(borrados(require('../src/routes/domicilio.routes'))).toEqual([]);
});

test('pedidos solo permite quitar un comprobante, nunca borrar el pedido', () => {
  expect(borrados(require('../src/routes/pedido.routes'))).toEqual(['/:id/comprobantes/:indice']);
});
