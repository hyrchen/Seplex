import { describe, expect, it } from 'vitest';
import {
  API_ERROR_CODES,
  BURN_CUSTOM_SECONDS_MAX,
  BURN_CUSTOM_SECONDS_MIN,
  BURN_MODES,
  BURN_PRESET_SECONDS,
  RETENTION_PRESET_SECONDS,
  WS_EVENTS,
} from './index.js';

import {
  adminSettingsSchema,
  burnPolicySchema,
  passwordSchema,
  retentionPolicySchema,
  historyQuerySchema,
  base64Key32Schema,
  wsClientFrameSchema,
} from './index.js';

describe('协议校验', () => {
  it('密码仅要求非空，不限制长度与复杂度', () => {
    expect(passwordSchema.safeParse('').success).toBe(false);
    expect(passwordSchema.safeParse('1').success).toBe(true);
    expect(passwordSchema.safeParse('123456').success).toBe(true);
    expect(passwordSchema.safeParse('a'.repeat(256)).success).toBe(true);
  });
  it('后台系统设置范围校验', () => {
    const perms = {
      allowMemberPrivateChat: true,
      allowMemberAdminChat: true,
      allowGroupCreate: true,
    };
    expect(
      adminSettingsSchema.safeParse({
        ...perms,
        title: 'Seplex',
        trustProxy: true,
        maxUploadMb: 100,
        maxGroupMembers: 50,
        sessionDays: 30,
      }).success,
    ).toBe(true);
    expect(
      adminSettingsSchema.safeParse({
        ...perms,
        title: 'Seplex',
        trustProxy: false,
        maxUploadMb: 0,
        maxGroupMembers: 50,
        sessionDays: 30,
      }).success,
    ).toBe(false);
    expect(
      adminSettingsSchema.safeParse({
        ...perms,
        title: 'Seplex',
        trustProxy: false,
        maxUploadMb: 100,
        maxGroupMembers: 1001,
        sessionDays: 30,
      }).success,
    ).toBe(false);
    expect(
      adminSettingsSchema.safeParse({
        ...perms,
        title: 'Seplex',
        trustProxy: false,
        maxUploadMb: 100,
        maxGroupMembers: 50,
        sessionDays: 0,
      }).success,
    ).toBe(false);
  });
  it('策略与分页边界', () => {
    for (const seconds of [0, -1, 1.5, 86401])
      expect(burnPolicySchema.safeParse({ mode: 'seconds', seconds }).success).toBe(false);
    expect(retentionPolicySchema.safeParse({ mode: 'duration', seconds: 315360001 }).success).toBe(
      false,
    );
    expect(retentionPolicySchema.safeParse({ mode: 'at', at: 'not-iso' }).success).toBe(false);
    expect(historyQuerySchema.parse({}).limit).toBe(50);
    expect(historyQuerySchema.safeParse({ limit: '101' }).success).toBe(false);
  });
  it('兼容 Olm 无填充密钥，拒绝伪造服务端事件', () => {
    expect(base64Key32Schema.safeParse('A'.repeat(43)).success).toBe(true);
    expect(base64Key32Schema.safeParse('A'.repeat(42)).success).toBe(false);
    expect(
      wsClientFrameSchema.safeParse({ type: 'message.new', data: { toUserId: 'x' } }).success,
    ).toBe(false);
  });
  it('WS 事件名与错误码取值不重复', () => {
    const wsValues = Object.values(WS_EVENTS);
    expect(new Set(wsValues).size).toBe(wsValues.length);
    const errValues = Object.values(API_ERROR_CODES);
    expect(new Set(errValues).size).toBe(errValues.length);
  });

  it('阅后即焚与保留预设值合法', () => {
    expect(new Set(BURN_MODES).size).toBe(BURN_MODES.length);
    for (const s of BURN_PRESET_SECONDS) {
      expect(s).toBeGreaterThanOrEqual(BURN_CUSTOM_SECONDS_MIN);
      expect(s).toBeLessThanOrEqual(BURN_CUSTOM_SECONDS_MAX);
    }
    expect(RETENTION_PRESET_SECONDS.every((s) => s > 0)).toBe(true);
  });
});
