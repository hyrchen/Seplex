import { it, expect } from 'vitest';
import { OlmDevice, createSas } from './olm.js';
import { createDeviceRequestSchema } from '@sepril/shared';

it('多条 PreKey、双向棘轮、乱序、防重放与持久化', async () => {
  const a = await OlmDevice.open(),
    b = await OlmDevice.open();
  const keys = b.registration('手机', 2);
  createDeviceRequestSchema.parse(keys);
  b.published();
  a.outbound(b.identityKey, keys.oneTimeKeys[0]!.key);
  const send = (s: string) => a.encrypt(b.identityKey, s);
  const first = send('你好'),
    second = send('再次');
  expect(first.olmType).toBe(0);
  expect(() => b.decrypt(a.identityKey, { ...first, ciphertext: 'AAAA' })).toThrowError(
    expect.objectContaining({ code: 'DECRYPT_FAILED' }),
  );
  expect(b.decrypt(a.identityKey, first)).toBe('你好');
  expect(b.decrypt(a.identityKey, second)).toBe('再次');
  expect(() => b.decrypt(a.identityKey, first)).toThrow();
  const reply = b.encrypt(a.identityKey, '收到');
  expect(reply.olmType).toBe(1);
  expect(a.decrypt(b.identityKey, reply)).toBe('收到');
  const x = send('x'),
    y = send('y');
  expect(x.olmType).toBe(1);
  const saved = b.snapshot();
  b.free();
  const restored = await OlmDevice.open(saved);
  expect(restored.decrypt(a.identityKey, y)).toBe('y');
  expect(restored.decrypt(a.identityKey, x)).toBe('x');
  expect(() => restored.decrypt(a.identityKey, x)).toThrow();
  const z = send('z');
  expect(() =>
    restored.decrypt(a.identityKey, {
      ...z,
      ciphertext: z.ciphertext.slice(0, 20) + 'AAAA' + z.ciphertext.slice(24),
    }),
  ).toThrow();
  expect(a.decrypt(restored.identityKey, restored.encrypt(a.identityKey, 'ok'))).toBe('ok');
  a.free();
  restored.free();
});
it('SAS 绑定双方身份与临时密钥', async () => {
  const [a, b, c] = (await Promise.all(['a', 'b', 'c'].map((id) => createSas(id)))) as [
    Awaited<ReturnType<typeof createSas>>,
    Awaited<ReturnType<typeof createSas>>,
    Awaited<ReturnType<typeof createSas>>,
  ];
  const code = a.confirm(b.getPubkey(), 'b');
  expect(code).toMatch(/^\d{5}( \d{5}){5}$/);
  expect(b.confirm(a.getPubkey(), 'a')).toBe(code);
  expect(c.confirm(a.getPubkey(), 'a')).not.toBe(code);
  expect(a.calculateMac('test')).toBe(b.calculateMac('test'));
  for (const s of [a, b, c]) s.free();
});
