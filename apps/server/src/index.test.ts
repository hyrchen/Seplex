import { describe, expect, it } from 'vitest';
import { loadConfig } from './config.js';
import { writeAccessLog } from './logger.js';

describe('服务配置与访问日志', () => {
  it('保留默认配置，允许代理模式和测试端口，忽略旧 TLS 配置', () => {
    expect(loadConfig({})).toMatchObject({
      host: '0.0.0.0',
      port: 8443,
      trustProxy: false,
      maxUploadMb: 100,
      sessionDays: 30,
      burnGraceSeconds: 30,
      expirySweepMs: 20000,
    });
    expect(
      loadConfig({
        SEPLEX_HOST: '127.0.0.1',
        SEPLEX_PORT: '0',
        SEPLEX_TRUST_PROXY: '1',
        SEPLEX_WEB_DIR: 'off',
      }),
    ).toMatchObject({ host: '127.0.0.1', port: 0, trustProxy: true, webDir: null });
    expect(loadConfig({ SEPLEX_TLS: 'no' })).toEqual(loadConfig({}));
  });
  it('访问日志只保留白名单字段并移除查询串', () => {
    let log = '';
    writeAccessLog(
      { write: (s) => (log += s) },
      {
        method: 'GET',
        url: '/api/auth/me?token=secret',
        statusCode: 401,
        durationMs: 1,
        errorCategory: 'UNAUTHORIZED',
      },
    );
    expect(JSON.parse(log)).toEqual({
      method: 'GET',
      path: '/api/auth/me',
      statusCode: 401,
      durationMs: 1,
      errorCategory: 'UNAUTHORIZED',
    });
  });
});
