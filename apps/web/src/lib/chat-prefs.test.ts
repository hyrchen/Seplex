import { beforeEach, describe, expect, it } from 'vitest';
import {
  clearVerifiedDevice,
  getUserTrustState,
  getVerifiedDeviceRecord,
  isSafeWallpaperDataUrl,
  setVerifiedDevice,
} from './chat-prefs';

function mockLocalStorage() {
  const store = new Map<string, string>();
  const storage: Storage = {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(k: string) {
      return store.get(k) ?? null;
    },
    key(index: number) {
      return [...store.keys()][index] ?? null;
    },
    removeItem(k: string) {
      store.delete(k);
    },
    setItem(k: string, v: string) {
      store.set(k, String(v));
    },
  };
  Object.defineProperty(globalThis, 'localStorage', { value: storage, configurable: true });
  if (typeof globalThis.window === 'undefined') {
    Object.defineProperty(globalThis, 'window', {
      value: { dispatchEvent: () => true },
      configurable: true,
    });
  }
}

describe('chat-prefs 安全与信任校验', () => {
  beforeEach(() => {
    mockLocalStorage();
  });

  it('仅放行合法的 PNG/JPEG/WebP Base64 壁纸 Data URL', () => {
    expect(isSafeWallpaperDataUrl('data:image/jpeg;base64,/9j/4AAQSkZJRg==')).toBe(true);
    expect(isSafeWallpaperDataUrl('data:image/png;base64,iVBORw0KGgo=')).toBe(true);
    expect(isSafeWallpaperDataUrl('data:image/webp;base64,UklGRh4AAABXRUJQ')).toBe(true);
    // 拦截 SVG、CSS 注入、外链和空值
    expect(isSafeWallpaperDataUrl('')).toBe(false);
    expect(isSafeWallpaperDataUrl('https://evil.example/a.png')).toBe(false);
    expect(isSafeWallpaperDataUrl('data:image/svg+xml;base64,PHN2Zz4=')).toBe(false);
    expect(
      isSafeWallpaperDataUrl('data:image/jpeg;base64,AAAA"); background:url(https://evil)'),
    ).toBe(false);
  });

  it('持久化设备核验状态并在公钥变更时自动标记为 changed', () => {
    const devices = [{ id: 'dev-1', identityKey: 'KEY_AAA' }];
    expect(getUserTrustState('u1', devices)).toBe('unverified');

    setVerifiedDevice('u1', 'dev-1', 'KEY_AAA');
    expect(getVerifiedDeviceRecord('u1', 'dev-1')?.identityKey).toBe('KEY_AAA');
    expect(getUserTrustState('u1', devices)).toBe('verified');

    // 设备公钥变化后立即变为 changed
    expect(getUserTrustState('u1', [{ id: 'dev-1', identityKey: 'KEY_BBB' }])).toBe('changed');

    // 撤销标记后恢复 unverified
    clearVerifiedDevice('u1', 'dev-1');
    expect(getUserTrustState('u1', devices)).toBe('unverified');
  });
});
