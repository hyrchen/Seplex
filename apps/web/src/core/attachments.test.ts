import { expect, it } from 'vitest';
import {
  CHUNK_SIZE as N,
  encryptAttachment,
  decryptAttachment,
  encryptThumbnail,
  encryptStream,
} from './attachments.js';
it.each([1048576, 1048599, 2097152])('分块往返与篡改检测 %i', async (size) => {
  const data = Buffer.alloc(size, 3);
  data[size - 1] = 99;
  const { key, ciphertext } = await encryptAttachment(data, 'id');
  expect(
    Buffer.from(await decryptAttachment(new Blob([new Uint8Array(ciphertext)]), 'id', key)).equals(
      data,
    ),
  ).toBe(true);
  await expect(decryptAttachment(ciphertext, 'other', key)).rejects.toThrow();
  for (const index of [50, ciphertext.length - 1]) {
    const bad = ciphertext.slice();
    bad[index] = bad[index]! ^ 1;
    await expect(decryptAttachment(bad, 'id', key)).rejects.toThrow();
  }
  if (size === 2 * N) {
    const cut = 32 + N + 16;
    const swapped = Buffer.concat([
      ciphertext.subarray(0, 32),
      ciphertext.subarray(cut),
      ciphertext.subarray(32, cut),
    ]);
    await expect(decryptAttachment(swapped, 'id', key)).rejects.toThrow();
  }
});
it('空文件、截断与独立缩略图密钥', async () => {
  await expect(encryptAttachment(new Uint8Array(), 'id')).rejects.toThrow();
  const file = new Blob(['abc']);
  const main = await encryptStream(file.stream(), 'id', file.size);
  const thumb = await encryptThumbnail(file, 'thumb');
  expect(thumb.key).not.toBe(main.key);
  expect(await decryptAttachment(thumb.ciphertext, 'thumb', thumb.key)).toEqual(
    new TextEncoder().encode('abc'),
  );
  const bytes = new Uint8Array(await new Response(main.stream).arrayBuffer());
  await expect(decryptAttachment(bytes.slice(0, -1), 'id', main.key)).rejects.toThrow();
});
