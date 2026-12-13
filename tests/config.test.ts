import { describe, it, expect } from 'vitest';
import path from 'node:path';
import { loadConfig } from '../src/lib/config';

const validConfigPath = path.resolve(__dirname, './fixtures/valid-config.json');
const invalidConfigPath = path.resolve(__dirname, './fixtures/invalid-config.json');

describe('Configuration Validation', () => {
  it('loads a valid config without error', async () => {
    const config = await loadConfig(validConfigPath);
    expect(config).toBeDefined();
    expect(config.port).toBe(3000);
    expect(config.auth?.jwt?.algorithm).toBe('HS512');
    expect(config.plugins).toEqual([
      {
        name: 'example-plugin',
        module: './plugins/example.plugin.js',
        enabled: true,
        options: {
          sample: true,
        },
      },
    ]);
  });

  it('throws on invalid config', async () => {
    await expect(loadConfig(invalidConfigPath)).rejects.toThrow('Configuration validation failed');
  });
});
