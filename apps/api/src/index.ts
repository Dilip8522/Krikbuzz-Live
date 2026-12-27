import { loadConfig } from './config.js';
import { createDatabase } from './db/database.js';
import { createRealtimeBus } from './services/bus.js';
import { HybridGeminiLLMService } from './services/ai.js';
import { createAppRuntime } from './app.js';
import { logger } from './logger.js';

async function main(): Promise<void> {
  const config = loadConfig();

  const db = await createDatabase({
    driver: config.dbDriver,
    databaseUrl: config.databaseUrl,
    pgliteDataDir: config.pgliteDataDir,
  });

  const bus = await createRealtimeBus(config.redisUrl);
  const llm = new HybridGeminiLLMService(config.geminiApiKey, config.geminiModel);

  const runtime = createAppRuntime({ config, db, bus, llm });

  await runtime.auth.seedAdmin();
  await runtime.simulator.ensureDemoMatch();

  runtime.server.listen(config.port, () => {
    logger.info('Krikbuzz Live API & WebSocket server listening', {
      port: config.port,
      wsEndpoint: `ws://localhost:${config.port}/ws?matchId=demo&since=0`,
      dbDriver: db.driver,
      busMode: bus.mode,
      aiMode: config.geminiApiKey ? 'gemini' : 'deterministic-fallback',
    });

    if (config.autoStartSimulator) {
      runtime.simulator.start();
    }
  });

  const shutdown = async (signal: string) => {
    logger.info('Shutting down gracefully', { signal });
    await runtime.close();
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

main().catch((err) => {
  logger.error('Fatal startup error', {
    error: err instanceof Error ? err.message : String(err),
    stack: err instanceof Error ? err.stack : undefined,
  });
  process.exit(1);
});
