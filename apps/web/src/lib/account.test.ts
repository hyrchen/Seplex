import { expect, it } from 'vitest';
import {
  route,
  authHref,
  authPage,
  postAuthChatPath,
  deviceName,
  formatDateTime,
  policyFromValue,
  retentionOptions,
} from './account';
it('未初始化时优先引导设置，完成后忽略旧设置入口且保留邀请注册', () => {
  expect(authPage('login', true)).toBe('setup');
  expect(authPage('register', true)).toBe('setup');
  expect(authPage('setup', false)).toBe('login');
  expect(authPage('register', false)).toBe('register');
});
it('解析邀请链接并优先使用片段邀请码', () => {
  expect(route('#/register?invite=A%2BB', '?invite=C')).toEqual({
    page: 'register',
    invite: 'A+B',
    join: '',
    room: '',
    msg: '',
  });
  expect(route('', '?invite=abc').page).toBe('register');
  expect(route('#/profile', '').page).toBe('profile');
  expect(route('#/settings', '').page).toBe('profile');
  expect(route('#/admin', '').page).toBe('admin');
  expect(route('#/chat?room=group:1&msg=m2', '')).toEqual({
    page: 'chat',
    invite: '',
    join: '',
    room: 'group:1',
    msg: 'm2',
  });
  expect(route('#/chat?join=grp_invite_123', '')).toEqual({
    page: 'chat',
    invite: '',
    join: 'grp_invite_123',
    room: '',
    msg: '',
  });
  expect(route('#/register?invite=site_1&join=grp_invite_123', '')).toEqual({
    page: 'register',
    invite: 'site_1',
    join: 'grp_invite_123',
    room: '',
    msg: '',
  });
  expect(route('#/unknown', '').page).toBe('login');
});
it('认证页互切与认证后跳转保留群邀请参数', () => {
  expect(authHref('register', { invite: '', join: '' })).toBe('#/register');
  expect(authHref('login', { invite: '', join: '' })).toBe('#/login');
  expect(authHref('register', { invite: '', join: 'grp_123' })).toBe('#/register?join=grp_123');
  expect(authHref('login', { invite: 'A+B', join: 'grp/1' })).toBe(
    '#/login?invite=A%2BB&join=grp%2F1',
  );
  expect(postAuthChatPath({ join: '' })).toBe('chat');
  expect(postAuthChatPath({ join: 'grp+1/2' })).toBe('chat?join=grp%2B1%2F2');
});
it('日期统一显示到分钟，不暴露 ISO 原文', () => {
  const text = formatDateTime('2026-01-02T03:04:05.000Z');
  expect(text).toMatch(/2026/);
  expect(text).not.toContain('T');
  expect(text.length).toBeLessThan(30);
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
