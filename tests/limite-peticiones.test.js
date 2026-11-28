// Límite de peticiones: quien dispara muchas desde la consola o un script recibe 429; los demás siguen entrando
const express = require('express');
const request = require('supertest');
const { limitar } = require('../src/middlewares/limite.middleware');
const { errorHandler } = require('../src/middlewares/error.middleware');

const appCon = (opciones) => {
  const app = express();
  app.set('trust proxy', 1);
  app.use('/api/auth', limitar({ siempre: true, mensaje: 'Demasiados intentos.', ...opciones }));
  app.post('/api/auth/login', (_req, res) => res.json({ ok: true }));
  app.post('/api/auth/recuperar', (_req, res) => res.json({ ok: true }));
  app.use(errorHandler);
  return app;
};
const desde = (app, ip, ruta = '/api/auth/login') => request(app).post(ruta).set('X-Forwarded-For', ip);

describe('Límite de peticiones por IP', () => {
  it('pasado el máximo responde 429 con Retry-After, sin tumbar nada', async () => {
    const app = appCon({ ventanaMs: 60_000, maximo: 3 });
    for (let i = 0; i < 3; i++) expect((await desde(app, '1.1.1.1')).status).toBe(200);
    const r = await desde(app, '1.1.1.1');
    expect(r.status).toBe(429);
    expect(r.headers['retry-after']).toBe('60');
    expect(r.body.mensaje).toBe('Demasiados intentos.');
  });

  it('otra IP no se ve afectada', async () => {
    const app = appCon({ ventanaMs: 60_000, maximo: 1 });
    await desde(app, '1.1.1.1');
    expect((await desde(app, '1.1.1.1')).status).toBe(429);
    expect((await desde(app, '2.2.2.2')).status).toBe(200);
  });

  it('porRuta: agotar el login no bloquea recuperar la contraseña', async () => {
    const app = appCon({ ventanaMs: 60_000, maximo: 1, porRuta: true });
    await desde(app, '1.1.1.1');
    expect((await desde(app, '1.1.1.1')).status).toBe(429);
    expect((await desde(app, '1.1.1.1', '/api/auth/recuperar')).status).toBe(200);
  });

  it('al terminar la ventana se vuelve a permitir', async () => {
    const app = appCon({ ventanaMs: 150, maximo: 1 });
    await desde(app, '1.1.1.1');
    expect((await desde(app, '1.1.1.1')).status).toBe(429);
    await new Promise((r) => setTimeout(r, 250));
    expect((await desde(app, '1.1.1.1')).status).toBe(200);
  });
});
