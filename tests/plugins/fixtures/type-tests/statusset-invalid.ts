import type { ExprestoPluginContext } from '../../../../src';

// Must NOT compile: setStatus only accepts the ServiceStatus vocabulary.
// tests/plugins/plugin-status.test.ts asserts tsc rejects this file (TS2345).
export const write = (ctx: ExprestoPluginContext): void => {
  ctx.services.setStatus('a', 'bogus');
};
