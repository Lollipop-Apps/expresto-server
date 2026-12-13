import { LifecycleHook } from '../../../../src/lib/hooks';
import type { ExprestoPlugin, ExtRequest, ExtResponse } from '../../../../src';
import { pluginTestState } from '../plugin-state';

const plugin: ExprestoPlugin = async ctx => {
  pluginTestState.loadOrder.push(ctx.name);

  ctx.registerService('pluginState', {
    data: pluginTestState,
    shutdown: async () => {
      pluginTestState.serviceShutdowns.push('pluginState');
    },
  });

  ctx.eventBus.on('expresto-server.plugins.test', payload => {
    const label = (payload as { label?: unknown }).label;
    pluginTestState.emittedEvents.push(String(label ?? 'unknown'));
  });

  ctx.hooks.on(LifecycleHook.STARTUP, () => {
    pluginTestState.startupHooks.push(ctx.name);
  });

  ctx.registerController({
    route: '/plugin-alpha',
    handlers: [
      {
        method: 'get',
        path: '/',
        secure: false,
        handler: async (_req: ExtRequest, res: ExtResponse) => {
          await ctx.eventBus.emitAsync('expresto-server.plugins.test', { label: ctx.name });
          res.json({
            plugin: ctx.name,
            order: [...pluginTestState.loadOrder],
            serviceRegistered: ctx.services.has('pluginState'),
            options: ctx.options,
          });
        },
      },
    ],
  });

  return async () => {
    pluginTestState.cleanup.push(`${ctx.name}:cleanup`);
  };
};

export default plugin;
