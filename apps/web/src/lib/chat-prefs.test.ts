import { afterEach, expect, it, vi } from 'vitest';
import {
  clearVerifiedDevice, getUserTrustState, getVerifiedDeviceRecord,
  isSafeWallpaperDataUrl, setVerifiedDevice,
} from './chat-prefs';

afterEach(() => vi.unstubAllGlobals());

it.each([
  ['data:image/jpeg;base64,/9j/4AAQSkZJRg==', true],
  ['data:image/png;base64,iVBORw0KGgo=', true],
  ['data:image/webp;base64,UklGRh4AAABXRUJQ', true],
  ['', false],
  ['https://evil.example/a.png', false],
  ['data:image/svg+xml;base64,PHN2Zz4=', false],
  ['data:image/jpeg;base64,AAAA"); background:url(https://evil)', false],
] as const)('壁纸 Data URL 校验：%s', (url, allowed) => {
  expect(isSafeWallpaperDataUrl(url)).toBe(allowed);
});

it('持久化设备核验状态，公钥变更后提示 changed，撤销后恢复未核验', () => {
  const store = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => store.set(key, String(value)),
    removeItem: (key: string) => store.delete(key),
  });
  vi.stubGlobal('window', { dispatchEvent: vi.fn() });
  const trust = (identityKey = 'KEY_AAA') => getUserTrustState('u1', [{ id: 'dev-1', identityKey }]);
  expect(trust()).toBe('unverified');
  setVerifiedDevice('u1', 'dev-1', 'KEY_AAA');
  expect(getVerifiedDeviceRecord('u1', 'dev-1')?.identityKey).toBe('KEY_AAA');
  expect(trust()).toBe('verified');
  expect(trust('KEY_BBB')).toBe('changed');
  clearVerifiedDevice('u1', 'dev-1');
  expect(trust()).toBe('unverified');
});
