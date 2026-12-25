import { LifecycleHook } from '../../../../src/lib/hooks';
import type { ExprestoPlugin } from '../../../../src';

/**
 * Registers a service whose `dependsOn` list arrives through the new
 * `registerService(name, instance, options)` passthrough. Also registers a
 * startup hook and an event subscription so rollback can be verified to
 * leave nothing behind.
 */
const plugin: ExprestoPlugin = async ctx => {
  const calls = ctx.options.calls as string[];
  const dependsOn = ctx.options.dependsOn as string[] | undefined;
  const serviceName = (ctx.options.serviceName as string) ?? 'dep-client';

  ctx.registerService(
    serviceName,
    {
      close: () => {
        calls.push(`${serviceName}:close`);
      },
    },
    dependsOn ? { dependsOn } : undefined
  );

  ctx.hooks.on(LifecycleHook.STARTUP, () => {
    calls.push(`${serviceName}:startup`);
  });

  ctx.eventBus.on('expresto-plugin-test.depends-on', () => {
    calls.push(`${serviceName}:event`);
  });

  return () => {
    calls.push(`${serviceName}:cleanup`);
  };
};

export default plugin;
