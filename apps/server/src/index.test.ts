import { describe, expect, it } from 'vitest';
import { defaultConfig } from './config.js';
import { writeAccessLog } from './logger.js';

describe('服务配置与访问日志', () => {
  it('使用固定默认配置，不依赖环境变量', () => {
    expect(defaultConfig()).toMatchObject({
      host: '0.0.0.0',
      port: 8443,
      trustProxy: false,
      maxUploadMb: 100,
      maxGroupMembers: 50,
      sessionDays: 30,
      burnGraceSeconds: 30,
      expirySweepMs: 20000,
    });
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
