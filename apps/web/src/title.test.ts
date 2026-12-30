import { describe, expect, it } from 'vitest';
import { appTitle, firstBurnPresetSeconds } from './title.js';

describe('占位页面常量', () => {
  it('应用名为 Sepril 且共享包常量可用', () => {
    expect(appTitle).toBe('Sepril');
    expect(firstBurnPresetSeconds).toBe(3);
  });
});
