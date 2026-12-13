import type { ExprestoPlugin } from '../../../../src';

/**
 * Returns a non-function default export to exercise the plugin setup guard.
 */
const plugin = { notAFunction: true };

export default plugin;
