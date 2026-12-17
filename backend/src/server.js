import http from 'node:http';

import app from './index.js';
import { config } from './config.js';
import { startStatusSweeper } from './store/runtime.js';
import { registrySummary } from './store/registry.js';
import { attachWebSocketServer, broadcastDeviceStatus, closeWebSocketServer } from './ws/hub.js';

const server = http.createServer(app);
attachWebSocketServer(server);

const stopSweeper = startStatusSweeper((deviceView) => {
  broadcastDeviceStatus(deviceView);
});

server.listen(config.port, () => {
  const summary = registrySummary();
  console.log(`[server] Compressor monitoring backend listening on http://localhost:${config.port}`);
  console.log(`[server] WebSocket endpoint: ws://localhost:${config.port}${config.ws.path}`);
  console.log(
    `[server] Registry: ${summary.devices} device(s). No authentication; trusted LAN use only. No historical readings are stored on the server.`,
  );
});

let shuttingDown = false;

function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[server] ${signal} received. Shutting down.`);
  stopSweeper();
  closeWebSocketServer();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(1), 5000).unref();
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

export { server };
