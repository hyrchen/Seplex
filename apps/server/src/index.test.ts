import { describe, expect, it } from 'vitest';
import { buildApp } from './index.js';

describe('占位服务', () => {
  it('GET /healthz 返回 status ok', async () => {
    const app = buildApp();
    const res = await app.inject({ method: 'GET', url: '/healthz' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: 'ok' });
    await app.close();
  });
});
