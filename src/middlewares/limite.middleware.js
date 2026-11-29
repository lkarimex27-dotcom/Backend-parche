const AppError = require('../errors/AppError');
const env = require('../../config/env');

// Límite de peticiones por IP en ventanas fijas: quien dispara cientos de peticiones desde la consola o un script
// recibe 429 y el servidor sigue atendiendo a los demás.
// shortcut: cuenta en la memoria de este proceso; con varios servidores cada uno cuenta aparte (usar Redis entonces)
const limitar = ({ ventanaMs, maximo, porRuta = false, mensaje, siempre = false }) => {
  const golpes = new Map();
  setInterval(() => golpes.clear(), ventanaMs).unref();
  return (req, res, next) => {
    // En las pruebas automáticas cada archivo hace muchas peticiones seguidas: no se limita salvo que se pida
    if (env.nodeEnv === 'test' && !siempre) return next();
    const clave = porRuta ? `${req.ip} ${req.baseUrl}${req.path}` : req.ip;
    const n = (golpes.get(clave) ?? 0) + 1;
    golpes.set(clave, n);
    if (n <= maximo) return next();
    res.set('Retry-After', String(Math.ceil(ventanaMs / 1000)));
    return next(new AppError(mensaje, 429));
  };
};

// Todo el API: de sobra para el panel (unas 30 peticiones al abrir) y la app móvil
const general = limitar({ ventanaMs: 60_000, maximo: 600, mensaje: 'Demasiadas peticiones seguidas. Espera un minuto y vuelve a intentar.' });
// Entrar, registrarse y recuperar la contraseña: probar claves o códigos a la fuerza se frena aquí
const acceso = limitar({
  ventanaMs: 15 * 60_000,
  maximo: 20,
  porRuta: true,
  mensaje: 'Demasiados intentos. Espera 15 minutos y vuelve a intentar.',
});

module.exports = { limitar, general, acceso };
