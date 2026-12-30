import { expect, it } from 'vitest';
import { route, deviceName, policyFromValue, retentionOptions } from './account';
it('解析邀请链接并优先使用片段邀请码', () => {
  expect(route('#/register?invite=A%2BB', '?invite=C')).toEqual({
    page: 'register',
    invite: 'A+B',
  });
  expect(route('', '?invite=abc').page).toBe('register');
  expect(route('#/settings', '').page).toBe('settings');
  expect(route('#/unknown', '').page).toBe('login');
});
it('浏览器名称不包含完整用户代理信息', () => {
  expect(deviceName('Windows NT Chrome/133 Edg/133')).toBe('Edge · Windows');
  expect(deviceName('iPhone Safari/605')).toBe('Safari · iOS');
});
it('仅允许共享预设和永久保留', () => {
  expect(retentionOptions).toHaveLength(8);
  expect(policyFromValue('0')).toEqual({ mode: 'forever' });
  expect(policyFromValue('300')).toEqual({ mode: 'duration', seconds: 300 });
  expect(() => policyFromValue('-1')).toThrow();
});
