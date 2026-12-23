import { buildApp } from './app.js';
import { loadConfig } from './config/env.js';

try {
  process.loadEnvFile();
} catch {
  // Environment variables may already be injected by the runtime.
}

const config = loadConfig();
const app = await buildApp();

const shutdown = async (signal: string): Promise<void> => {
  app.log.info({ signal }, 'Shutting down');
  await app.close();
  process.exit(0);
};

process.on('SIGINT', () => {
  void shutdown('SIGINT');
});

process.on('SIGTERM', () => {
  void shutdown('SIGTERM');
});

try {
  await app.listen({ host: config.host, port: config.port });
} catch (error) {
  app.log.error({ err: error }, 'Failed to start server');
  process.exit(1);
}
