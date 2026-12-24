/**
 * Child-process entry point for tests/integration/shutdown-hygiene.test.ts.
 *
 * Boots a real expresto runtime from the config path given as argv[2]
 * (file logging enabled, WebSocket support per config), registers a SHUTDOWN
 * hook that stands in for the example repo's live-bridge detach, and prints
 * `LISTENING <port>` once the HTTP server is up. The test then sends SIGTERM
 * and inspects stdout, exit code and the application.log file.
 */
import { createServer, hookManager, LifecycleHook } from '../../src/index';

async function main(): Promise<void> {
  const configPath = process.argv[2];
  if (!configPath) {
    console.error('usage: shutdown-runner <config-path>');
    process.exit(2);
  }

  hookManager.on(LifecycleHook.SHUTDOWN, async (ctx) => {
    // Stands in for the example bridge detach hook: proves SHUTDOWN-hook
    // log lines run between scheduler stop and WebSocket shutdown.
    ctx.logger.app.info('test bridge detached');
  });

  const runtime = await createServer(configPath);
  const server = runtime.app.listen(0, '127.0.0.1');
  server.on('listening', () => {
    const address = server.address();
    const port = typeof address === 'object' && address !== null ? address.port : -1;
    console.log(`LISTENING ${port}`);
  });
}

void main().catch((err) => {
  console.error('shutdown-runner failed:', err);
  process.exit(1);
});
