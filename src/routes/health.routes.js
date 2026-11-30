const router = require('express').Router();
const db = require('../../config/db');
const asyncHandler = require('../utils/asyncHandler');

router.get('/', (_req, res) => res.json({ ok: true, servicio: 'parche-backend', hora: new Date() }));

// Público (para revisar que la base responde), sin decir cómo se llama la base
router.get('/db', asyncHandler(async (_req, res) => {
  const info = await db.testConnection();
  res.json({ ok: true, horaDB: info.now });
}));

module.exports = router;
