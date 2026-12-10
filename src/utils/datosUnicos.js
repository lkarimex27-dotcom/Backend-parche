const Usuario = require('../models/usuario.model');
const AppError = require('../errors/AppError');

// Correo y documento son únicos: se revisa antes de guardar para dar un mensaje claro
// (los índices UNIQUE de la base siguen respaldándolo si dos guardan a la vez)
const exigirDatosUnicos = async (c, datos) => {
  const uso = await Usuario.datosEnUso(c, datos);
  if (uso.correo) throw AppError.conflict('Ya existe una cuenta con este correo.');
  if (uso.documento) throw AppError.conflict('Ya hay una persona registrada con este número de documento.');
};

module.exports = { exigirDatosUnicos };
