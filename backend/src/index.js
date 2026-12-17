import express from 'express';
import cors from 'cors';

import { config } from './config.js';
import { errorHandler, notFoundHandler } from './lib/errors.js';
import { deviceIngestRouter } from './routes/device-ingest.js';
import { devicesRouter } from './routes/devices.js';
import { syncRouter } from './routes/sync.js';
import { wifiRouter } from './routes/wifi.js';
import { registrySummary } from './store/registry.js';

export function createApp() {
  const app = express();

  app.disable('x-powered-by');
  app.use(
    cors({
      origin:
        config.corsOrigin === '*'
          ? true
          : config.corsOrigin.split(',').map((origin) => origin.trim()),
      methods: ['GET', 'POST', 'PATCH', 'OPTIONS'],
      allowedHeaders: ['Content-Type'],
      maxAge: 600,
    }),
  );
  app.use(express.json({ limit: '1mb' }));

  app.get('/', (req, res) => {
    res.json({
      name: 'Compressor Monitoring Backend',
      role: 'Live data relay and historical synchronization coordinator. No historical sensor database.',
      singleUser: true,
      authentication: 'none (trusted LAN use)',
      version: '2.0.0',
      endpoints: {
        devices: '/api/devices',
        liveIngest: 'POST /api/devices/:deviceId/live',
        heartbeat: 'POST /api/devices/:deviceId/heartbeat',
        sync: '/api/devices/:deviceId/sync/*',
        wifiProvisioning: '/api/devices/:deviceId/wifi',
        wifiConfig: 'GET /api/devices/:deviceId/wifi-config',
        wifiAck: 'POST /api/devices/:deviceId/wifi-ack',
        websocket: config.ws.path,
      },
    });
  });

  app.get('/health', (req, res) => {
    res.json({
      status: 'ok',
      serverTime: new Date().toISOString(),
      uptimeSeconds: Math.floor(process.uptime()),
      registry: registrySummary(),
    });
  });

  app.use('/api/devices', devicesRouter);
  app.use('/api/devices', deviceIngestRouter);
  app.use('/api/devices', syncRouter);
  app.use('/api/devices', wifiRouter);

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}

const app = createApp();

export default app;
