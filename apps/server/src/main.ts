// Realtime game server entry point. `pnpm --filter @xianmi/server dev` (or `pnpm dev:server`).
// Configuration: environment variables, see config.ts (PORT=7300 by default).
import { loadConfig } from './config';
import { createLogger } from './log';
import { startServer } from './server';

async function main(): Promise<void> {
  let cfg;
  try {
    cfg = loadConfig();
  } catch (err) {
    process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
    process.exit(2);
  }
  const log = createLogger({ level: cfg.logLevel, base: { srv: cfg.serverId } });
  const server = await startServer(cfg, { log });

  let stopping = false;
  const stop = (signal: string) => {
    if (stopping) return;
    stopping = true;
    log.info('server.stopping', { signal });
    const force = setTimeout(() => process.exit(1), 5000);
    force.unref();
    server.close().then(
      () => process.exit(0),
      (err: unknown) => {
        log.error('server.close_failed', { err });
        process.exit(1);
      },
    );
  };
  process.on('SIGINT', () => stop('SIGINT'));
  process.on('SIGTERM', () => stop('SIGTERM'));
  process.on('uncaughtException', (err) => {
    log.error('process.uncaught_exception', { err });
    process.exit(1);
  });
}

void main();
