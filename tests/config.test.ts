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

  it('accepts the documented array form of auth.basic.users', async () => {
    const config = await loadConfig('tests/fixtures/basic-users-array-config.json');
    expect(config.auth?.basic?.users).toEqual([{ username: 'alice', password: 'pw' }]);
  });

  it('accepts a valid websocket.rateLimit configuration', async () => {
    const config = await loadConfig('tests/fixtures/ws-ratelimit-config.json');
    expect(config.websocket?.rateLimit).toEqual({
      enabled: true,
      windowMs: 30000,
      maxMessagesPerSocket: 120,
      maxConnectionsPerIp: 5,
      action: 'drop',
    });
  });

  it('rejects an unknown websocket.rateLimit.action value', async () => {
    await expect(loadConfig('tests/fixtures/ws-ratelimit-invalid-config.json')).rejects.toThrow(
      'Configuration validation failed'
    );
  });

  it('applies PORT and HOST environment overrides over the file values', async () => {
    const originalPort = process.env.PORT;
    const originalHost = process.env.HOST;
    process.env.PORT = '4010';
    process.env.HOST = '0.0.0.0';
    try {
      const config = await loadConfig(validConfigPath);
      expect(config.port).toBe(4010);
      expect(config.host).toBe('0.0.0.0');
    } finally {
      if (originalPort === undefined) delete process.env.PORT; else process.env.PORT = originalPort;
      if (originalHost === undefined) delete process.env.HOST; else process.env.HOST = originalHost;
    }
  });

  it('rejects a non-numeric PORT environment value', async () => {
    const originalPort = process.env.PORT;
    process.env.PORT = 'not-a-port';
    try {
      await expect(loadConfig(validConfigPath)).rejects.toThrow("Invalid PORT environment variable: 'not-a-port'");
    } finally {
      if (originalPort === undefined) delete process.env.PORT; else process.env.PORT = originalPort;
    }
  });
});
