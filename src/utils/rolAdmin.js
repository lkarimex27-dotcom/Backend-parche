// El rol de administrador siempre tiene todos los permisos y no se edita. Se reconoce por su nombre en sus
// variantes (en la base hoy se llama ADMINISTRADORAS), sin tildes ni mayúsculas.
const PATRON = '^ADMINISTRADOR(A|AS|ES)?$';
const normalizar = (rol) =>
  String(rol ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').trim().replace(/[^a-zA-Z0-9]+/g, '_').toUpperCase();
const esRolAdmin = (rol) => new RegExp(PATRON).test(normalizar(rol));
// Para SQL: upper(r.nombre_rol) ~ ROL_ADMIN_SQL
const ROL_ADMIN_SQL = `'${PATRON}'`;

module.exports = { esRolAdmin, ROL_ADMIN_SQL };
