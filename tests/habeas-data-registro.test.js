const { verificarRegistro, verificarCodigo } = require('../src/validators/auth.validator');

describe('Registro: la política de tratamiento de datos es obligatoria (Ley 1581)', () => {
  const base = { correo: 'ana@correo.com', codigo: '123456' };

  it('no crea la cuenta si no la acepta o no la envía', () => {
    expect(verificarRegistro.safeParse(base).success).toBe(false);
    expect(verificarRegistro.safeParse({ ...base, acepta_datos: false }).success).toBe(false);
    expect(verificarRegistro.safeParse({ ...base, acepta_datos: 'true' }).success).toBe(false);
  });

  it('la crea cuando la acepta', () => {
    expect(verificarRegistro.safeParse({ ...base, acepta_datos: true }).success).toBe(true);
  });

  it('recuperar la contraseña no la pide', () => {
    expect(verificarCodigo.safeParse(base).success).toBe(true);
  });
});
