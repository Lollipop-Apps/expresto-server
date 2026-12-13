import type { ExprestoPlugin } from '../../../../src';

/**
 * Drives PluginRuntime branches through ctx.options.mode:
 * cleanup result shapes and controller validation failures.
 */
const plugin: ExprestoPlugin = ctx => {
  const mode = String(ctx.options.mode ?? 'void');

  switch (mode) {
    case 'cleanup-function':
      return () => {
        (ctx.options.calls as string[]).push('cleanup-function');
      };
    case 'cleanup-object':
      return {
        cleanup: () => {
          (ctx.options.calls as string[]).push('cleanup-object');
        },
      };
    case 'cleanup-throws':
      return () => {
        throw new Error('cleanup exploded');
      };
    case 'bad-result':
      return { cleanup: 'not-a-function' } as never;
    case 'invalid-controller-route':
      ctx.registerController({
        route: 'missing-slash',
        handlers: [],
      });
      return;
    case 'empty-handlers':
      ctx.registerController({
        route: '/valid-route',
        handlers: [],
      });
      return;
    default:
      return;
  }
};

export default plugin;
