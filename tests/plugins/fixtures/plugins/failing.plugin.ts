import { LifecycleHook } from '../../../../src/lib/hooks';
import type { ExprestoPlugin } from '../../../../src';
import { pluginTestState } from '../plugin-state';

const plugin: ExprestoPlugin = async ctx => {
  pluginTestState.loadOrder.push(ctx.name);

  ctx.registerService('failingPluginService', {
    shutdown: async () => {
      pluginTestState.serviceShutdowns.push('failingPluginService');
    },
  });

  ctx.hooks.on(LifecycleHook.STARTUP, () => {
    pluginTestState.startupHooks.push(`${ctx.name}:unexpected`);
  });

  throw new Error('Plugin setup failed intentionally');
};

export default plugin;
