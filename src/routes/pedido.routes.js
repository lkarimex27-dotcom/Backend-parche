const router = require('express').Router();
const c = require('../controllers/pedido.controller');
const validate = require('../middlewares/validate.middleware');
const { authenticate, authorize, requireActivo } = require('../middlewares/auth.middleware');
const v = require('../validators/pedido.validator');
const estimador = require('../controllers/estimador.controller');
const estimacionValidator = require('../validators/estimador.validator');

const M = 'PEDIDOS';
router.use(authenticate);

// Cliente (cualquier usuario con sesión): hace sus pedidos, los ve y sube el comprobante de pago
router.post('/estimacion', validate(estimacionValidator.estimar), estimador.estimar);
router.post('/', requireActivo, validate(v.crearPedido), c.crear);
router.get('/mios', c.listarMios);
router.get('/mios/eventos', c.eventosMios);
router.patch('/:id/comprobante', validate(v.idParam, 'params'), validate(v.subirComprobante), c.subirComprobante);
router.delete('/:id/comprobantes/:indice', validate(v.quitarComprobante, 'params'), c.quitarComprobante);
// La imagen de un comprobante (las listas no la traen): el cliente dueño o el personal que ve pedidos
router.get('/:id/comprobantes/:indice', validate(v.quitarComprobante, 'params'), c.imagenComprobante);
router.post('/:id/devolucion', validate(v.idParam, 'params'), validate(v.solicitarDevolucion), c.solicitarDevolucion);

// Panel
router.post('/:id/devolucion/aprobar-cambio', authorize(M, 'EDITAR'), authorize('DEVOLUCIONES', 'CREAR'), validate(v.idParam, 'params'), c.aprobarCambio);
router.get('/', authorize(M, 'VER'), c.listar);
router.get('/:id', authorize(M, 'VER'), validate(v.idParam, 'params'), c.obtener);
router.patch('/:id', authorize(M, 'EDITAR'), validate(v.idParam, 'params'), validate(v.actualizarPedido), c.actualizar);
// El domiciliario (app móvil o panel): entrega y cobra. El servicio revisa que sea DOMICILIARIO
router.post('/:id/entrega', authorize(M, 'EDITAR'), validate(v.idParam, 'params'), validate(v.entregar), c.entregar);
// Avanza el pedido (Recibido → Confirmado → En cocina → En camino → Entregado): al confirmarlo crea su orden de
// producción y en cocina descuenta los insumos, todo en el servidor (la app móvil no repite las reglas del panel)
router.post('/:id/estado', authorize(M, 'EDITAR'), validate(v.idParam, 'params'), validate(v.cambiarEstado), c.cambiarEstado);
router.put('/:id/productos', authorize(M, 'EDITAR'), validate(v.idParam, 'params'), validate(v.cambiarProductos), c.cambiarProductos);

module.exports = router;
