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

describe('协议常量骨架', () => {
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
