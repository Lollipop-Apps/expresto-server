import path from 'node:path';
import { createServer, type ExprestoRuntime } from 'expresto-server';
import { CacheService } from './services/cache.service';
import { TaskService } from './services/task.service';

/**
 * Example bootstrap.
 *
 * The framework owns the process lifecycle: `createServer()` registers
 * SIGINT/SIGTERM handlers, so graceful shutdown (scheduler stop, SHUTDOWN
 * hook, service shutdown incl. TaskService.shutdown()) works out of the box.
 */

const configPath =
  process.env.EXPRESTO_CONFIG ?? path.resolve(__dirname, '..', 'middleware.config.json');

interface EventEnvelope {
  context?: { task?: unknown };
}

async function main(): Promise<void> {
  const runtime = await createServer(configPath);

  // Register app services as lifecycle services: the framework calls their
  // shutdown() during graceful shutdown, in reverse dependency order
  // (docs/service-registry.md → "Lifecycle").
  // (Lifecycle hooks like STARTUP already ran inside createServer(); app
  // services are registered directly on the returned runtime.)
  runtime.services.register('cache', new CacheService());
  runtime.services.register('tasks', new TaskService(), { dependsOn: ['cache'] });

  // Lifecycle surface: resolve the startup order, publish readiness, and
  // collect health() results from every lifecycle service.
  const startupOrder = runtime.services.resolveStartupOrder();
  runtime.services.setStatus('cache', 'ready');
  runtime.services.setStatus('tasks', 'ready');
  const health = await runtime.services.healthAll();
  runtime.logger.app.info('Service registry lifecycle ready', { order: startupOrder, health });

  // Health contributors (docs/operations.md → "GET /__health"): any
  // infrastructure component can contribute to the /__health dependency
  // report without being a lifecycle service. Detail strings must stay
  // secret-free.
  runtime.services.addHealthContributor('memory', () => {
    const { heapUsed, heapTotal } = process.memoryUsage();
    const usedRatio = heapTotal > 0 ? heapUsed / heapTotal : 0;
    return { ok: usedRatio < 0.95, detail: `heap ${Math.round(usedRatio * 100)}% used` };
  });

  let io: ReturnType<ExprestoRuntime['getSocketServer']> | undefined;

  const relay = (wsEvent: string) => (payload: unknown) => {
    const task = (payload as EventEnvelope)?.context?.task;
    io?.emit(wsEvent, { task });
  };
  runtime.eventBus.on('task-api.task.created', relay('task:created'));
  runtime.eventBus.on('task-api.task.completed', relay('task:completed'));

  const port = runtime.config.port;
  runtime.app.listen(port, () => {
    runtime.logger.app.info(`example task-api listening on http://127.0.0.1:${port}/api`);

    // Supported WebSocket surface (docs/websocket.md): the Socket.IO server is
    // available on the shared HTTP server once listen() has run. Inbound
    // traffic is governed by websocket.rateLimit (see middleware.config.json:
    // more than maxMessagesPerSocket events per window disconnect the socket
    // and emit expresto-server.websocket.ratelimited).
    io = runtime.getSocketServer();
    io?.on('connection', socket => {
      socket.emit('task-api:hello', {
        message: 'connected to expresto example task-api',
      });
    });
  });
}

void main().catch(err => {
  console.error('task-api startup failed:', err);
  process.exitCode = 1;
});
