const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const morgan = require('morgan');
const env = require('../config/env');
const routes = require('./routes');
const { notFound, errorHandler } = require('./middlewares/error.middleware');
const limite = require('./middlewares/limite.middleware');

const app = express();
// Detrás del proxy del hosting (Render, Railway…) la IP real del cliente viene en X-Forwarded-For. Con 0 se cuenta
// la IP de la conexión; con 1 (por defecto) se confía en un proxy, para que los límites no junten a todos en una IP
app.set('trust proxy', env.trustProxy);

app.use(helmet());
app.use(
  cors({
    origin: env.corsOrigins.length ? env.corsOrigins : true,
    credentials: true,
  })
);
app.use(express.json({ limit: '1mb' }));
if (env.nodeEnv !== 'test') app.use(morgan('dev'));

app.use('/api', limite.general);
app.use(
  ['/api/auth/login', '/api/auth/registro', '/api/auth/recuperar', '/api/auth/restablecer'],
  limite.acceso
);
app.use('/api', routes);

app.use(notFound);
app.use(errorHandler);

module.exports = app;
