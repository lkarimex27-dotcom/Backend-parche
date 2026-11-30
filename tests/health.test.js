const request = require('supertest');
const app = require('../src/app');

describe('GET /api/health', () => {
  it('responde ok', async () => {
    const res = await request(app).get('/api/health');
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
  });

  it('devuelve 404 en rutas inexistentes', async () => {
    const res = await request(app).get('/api/no-existe');
    expect(res.status).toBe(404);
  });
});

describe('GET /api/health/db', () => {
  it('dice si la base responde sin revelar su nombre', async () => {
    const db = require('../config/db');
    const espia = jest.spyOn(db, 'testConnection').mockResolvedValue({ db: 'nombre_secreto', now: '2026-11-29T10:00:00Z' });
    const res = await request(require('../src/app')).get('/api/health/db');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true, horaDB: '2026-11-29T10:00:00Z' });
    espia.mockRestore();
  });
});
