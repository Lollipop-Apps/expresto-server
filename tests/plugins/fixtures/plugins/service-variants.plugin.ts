import { LifecycleHook } from '../../../../src/lib/hooks';
import type { ExprestoPlugin, ExtRequest, ExtResponse } from '../../../../src';

/**
 * Registers service variants (shutdown/close/plain/throwing), hook and event
 * subscriptions, and a controller so rollback can be verified in detail.
 */
const plugin: ExprestoPlugin = async ctx => {
  const calls: string[] = ctx.options.calls as string[];

  ctx.registerService('svc-shutdown', {
    shutdown: () => {
      calls.push('svc-shutdown');
    },
  });

  ctx.registerService('svc-close', {
    close: async () => {
      calls.push('svc-close');
    },
  });

  ctx.registerService('svc-plain', { data: 'no lifecycle method' });

  ctx.registerService('svc-throwing', {
    shutdown: async () => {
      calls.push('svc-throwing');
      throw new Error('service shutdown exploded');
    },
  });

  ctx.services.get('svc-shutdown');
  ctx.services.has('svc-plain');
  ctx.services.list();

  const hookCallback = () => {
    calls.push('startup-hook');
  };
  ctx.hooks.on(LifecycleHook.STARTUP, hookCallback);
  ctx.hooks.on(LifecycleHook.STARTUP, () => {
    calls.push('startup-hook-removed');
  });
  ctx.hooks.off(LifecycleHook.STARTUP, () => {
    // removing an unknown callback must be a no-op
  });

  const eventHandler = () => {
    calls.push('event');
  };
  const unsubscribe = ctx.eventBus.on('plugin-runtime.test.event', eventHandler);
  ctx.eventBus.on('plugin-runtime.test.event-2', () => {
    calls.push('event-2');
  });
  ctx.eventBus.emit('plugin-runtime.test.event', { source: 'setup' });
  await ctx.eventBus.emitAsync('plugin-runtime.test.event-2', { source: 'setup' });
  unsubscribe();
  ctx.eventBus.off('plugin-runtime.test.event-2', () => {
    // removing an unknown handler must be a no-op
  });

  ctx.registerController({
    route: '/plugin-runtime-test',
    handlers: [
      {
        method: 'get',
        path: '/',
        secure: false,
        handler: (_req: ExtRequest, res: ExtResponse) => {
          res.json({ ok: true });
        },
      },
    ],
  });

  return () => {
    calls.push('cleanup');
  };
};

export default plugin;
