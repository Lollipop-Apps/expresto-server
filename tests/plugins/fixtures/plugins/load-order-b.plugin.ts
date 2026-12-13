import { LifecycleHook } from '../../../../src/lib/hooks';
import type { ExprestoPlugin, ExtRequest, ExtResponse } from '../../../../src';
import { pluginTestState } from '../plugin-state';

const plugin: ExprestoPlugin = async ctx => {
  pluginTestState.loadOrder.push(ctx.name);

  const stateService = ctx.services.get<{ data: typeof pluginTestState }>('pluginState');

  ctx.registerService('pluginMeta', {
    loadedAfter: stateService.data.loadOrder[0],
    shutdown: async () => {
      pluginTestState.serviceShutdowns.push('pluginMeta');
    },
  });

  ctx.hooks.on(LifecycleHook.STARTUP, () => {
    pluginTestState.startupHooks.push(ctx.name);
  });

  ctx.registerController({
    route: '/plugin-beta',
    handlers: [
      {
        method: 'get',
        path: '/',
        secure: false,
        handler: (_req: ExtRequest, res: ExtResponse) => {
          res.json({
            plugin: ctx.name,
            loadedAfter: stateService.data.loadOrder[0],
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
