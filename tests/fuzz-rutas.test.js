// Estabilidad ante peticiones armadas a mano (consola del navegador, Postman...): cada ruta del backend recibe
// datos basura y debe responder con un error controlado (4xx), nunca con un 500. La base se simula: nada se escribe.
process.env.JWT_SECRET = 'secreto_de_pruebas_secreto_de_pruebas_123';
jest.mock('../config/db', () => {
  // Rechaza lo mismo que Postgres (códigos comprobados contra Neon): texto con el carácter nulo (22021), JSON con
  // \u0000 (22P05) y números que no caben (22003). Lo demás: sin filas, o una fila con el id al insertar
  const pg = async (sql, params = []) => {
    for (const v of params) {
      const error = (code) => Object.assign(new Error(`postgres ${code}`), { code });
      if (typeof v === 'string' && v.includes('\u0000')) throw error('22021');
      if (typeof v === 'string' && v.includes('\\u0000')) throw error('22P05');
      if (typeof v === 'number' && !(Math.abs(v) < 1e10)) throw error('22003');
    }
    if (/^\s*INSERT[\s\S]*RETURNING/i.test(sql)) return { rows: [{ id: 1 }], rowCount: 1 };
    if (/count\(/i.test(sql)) return { rows: [new Proxy({}, { get: () => 0 })], rowCount: 1 };
    return { rows: [], rowCount: 0 };
  };
  return {
    query: jest.fn(pg), withTransaction: jest.fn((fn) => fn({ query: jest.fn(pg) })), pool: { query: jest.fn(pg) },
    testConnection: jest.fn(async () => ({ db: 'prueba' })),
  };
});
jest.mock('../src/models/permiso.model', () => ({
  tienePermiso: jest.fn(async () => true), tieneRol: jest.fn(async () => false), puedeCobrarEnPuerta: jest.fn(async () => false), permisosDeUsuario: jest.fn(async () => []),
}));
jest.mock('../src/utils/mailer', () => ({ enviarCorreo: jest.fn(async () => ({})), adjuntos: () => [] }));

const request = require('supertest');
const jwt = require('jsonwebtoken');
const app = require('../src/app');

const token = `Bearer ${jwt.sign({ correo: 'admin@minifood.com' }, process.env.JWT_SECRET, { subject: '1' })}`;

// El prefijo con el que se montó un router: /^\/pedidos\/?(?=\/|$)/i -> "/pedidos"
const baseDe = (capa) => {
  if (capa.regexp.fast_slash) return '';
  const m = /^\^((?:\\\/[\w-]+)+)/.exec(capa.regexp.source);
  return m ? m[1].replace(/\\\//g, '/') : '';
};
// Todas las rutas montadas: [método, ruta completa]
const rutas = [];
const recorrer = (stack, prefijo) => {
  for (const capa of stack) {
    if (capa.route) {
      for (const m of Object.keys(capa.route.methods)) rutas.push([m, prefijo + capa.route.path]);
    } else if (capa.name === 'router' && capa.handle.stack) {
      recorrer(capa.handle.stack, prefijo + baseDe(capa));
    }
  }
};
recorrer(app._router.stack, '');

const BASURA = [
  {}, [], 'texto', null, 0, true,
  JSON.parse('{"__proto__": {"admin": true}, "constructor": {"prototype": {"x": 1}}}'),
  { id: "1' OR '1'='1", correo: "' OR 1=1 --", nombre: '<script>alert(1)</script>' },
  { cantidad: 1e308, total: -1, precio: 'abc', items: 'no-es-lista', estado: { $ne: null } },
  { items: Array.from({ length: 500 }, () => ({ producto: 'x'.repeat(300), cantidad: -5 })) },
  { datos_panel: Array.from({ length: 40 }, () => 'x'.repeat(1000)) },
  { datos_panel: [{}, [], null] },
  { a: { b: { c: { d: { e: { f: { g: { h: 1 } } } } } } } },
  // Lo que Postgres rechaza: carácter nulo y números que no caben, en campos sueltos y en filas del panel
  { nombre: 'Ana\u0000', correo: 'a@b.co', cantidad: 1e15, precio: 1e15, total: 1e15 },
  { datos_panel: ['X-0001', 'Ana\u0000', 1e15, 99999999999, '2026-01-01', '', '', '', 'Recibido'] },
];
const IDS = ['1', '-1', 'abc', '1e309', '%00', '..%2F..%2Fetc'];

const casos = [];
for (const [metodo, ruta] of rutas) {
  if (/eventos/.test(ruta)) continue; // SSE: la conexión queda abierta
  for (const id of ruta.includes(':') ? IDS : ['']) {
    const url = ruta.replace(/:[a-zA-Z_]+/g, id); // ya trae el /api del montaje
    for (const cuerpo of metodo === 'get' || metodo === 'delete' ? [undefined] : BASURA) casos.push([metodo, url, cuerpo]);
  }
}

describe('Peticiones armadas a mano: ninguna tumba el servidor', () => {
  it('encuentra las rutas del backend', () => expect(rutas.length).toBeGreaterThan(50));

  it('ninguna responde 500', async () => {
    const fallas = [];
    const silencio = jest.spyOn(console, 'error').mockImplementation(() => {});
    for (const [metodo, url, cuerpo] of casos) {
      let r = request(app)[metodo](url).set('Authorization', token);
      if (cuerpo !== undefined) r = r.set('Content-Type', 'application/json').send(JSON.stringify(cuerpo));
      const res = await r;
      if (res.status >= 500) fallas.push(`${metodo.toUpperCase()} ${url} ${String(JSON.stringify(cuerpo)).slice(0, 50)} → ${res.status} ${res.body?.mensaje}`);
    }
    silencio.mockRestore();
    expect(fallas).toEqual([]);
  }, 240_000);
});
