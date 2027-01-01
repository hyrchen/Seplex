import sodium from 'libsodium-wrappers-sumo';
import { bytesToBase64, base64ToBytes, concatBytes, randomBytes, utf8 } from './bytes.js';
export const CHUNK_SIZE = 1 << 20;
type Input = Uint8Array | Blob | ReadableStream<Uint8Array>;
// 32 字节头：SX01、块长 u32、总长度 u64、随机前缀 16 字节，整数均为大端。
// 每块附 16 字节认证标签，nonce = 前缀 || u64(index)，每个文件使用新密钥。
function chunks(size: number) {
  if (!Number.isSafeInteger(size) || size <= 0) throw new RangeError('附件为空或长度非法');
  return Math.ceil(size / CHUNK_SIZE);
}
function framing(header: Uint8Array, id: string, size: number, index: number) {
  const nonce = new Uint8Array(24);
  nonce.set(header.subarray(16));
  new DataView(nonce.buffer).setBigUint64(16, BigInt(index));
  // AAD 为完整头 + UTF-8 JSON 数组，避免拼接歧义。
  const aad = concatBytes(header, utf8.encode(JSON.stringify([id, index, chunks(size)])));
  return { nonce, aad };
}
function transform(input: Input, key: Uint8Array, id: string, plainSize?: number) {
  if (!id) throw new Error('缺少附件标识');
  const stream =
    input instanceof Uint8Array
      ? new Blob([new Uint8Array(input)]).stream()
      : input instanceof Blob
        ? input.stream()
        : input;
  const reader = stream.getReader();
  let pending: Uint8Array = new Uint8Array(),
    ended = false;
  async function exact(length: number) {
    const out = new Uint8Array(length);
    let pos = 0;
    while (pos < length) {
      if (!pending.length) {
        const r = await reader.read();
        if (r.done) throw new Error('附件被截断');
        pending = r.value;
        continue;
      }
      const n = Math.min(length - pos, pending.length);
      out.set(pending.subarray(0, n), pos);
      pos += n;
      pending = pending.subarray(n);
    }
    return out;
  }
  async function* parts() {
    try {
      const encrypt = plainSize !== undefined;
      const header = encrypt ? new Uint8Array(32) : await exact(32);
      const view = new DataView(header.buffer, header.byteOffset, 32);
      if (encrypt) {
        header.set(utf8.encode('SX01'));
        view.setUint32(4, CHUNK_SIZE);
        view.setBigUint64(8, BigInt(plainSize));
        header.set(randomBytes(16), 16);
        yield header.slice();
      }
      if (utf8.decode(header.subarray(0, 4)) !== 'SX01' || view.getUint32(4) !== CHUNK_SIZE)
        throw new Error('附件格式错误');
      const size = Number(view.getBigUint64(8)),
        total = chunks(size);
      for (let i = 0; i < total; i++) {
        const data = await exact(Math.min(CHUNK_SIZE, size - i * CHUNK_SIZE) + (encrypt ? 0 : 16));
        const { nonce, aad } = framing(header, id, size, i);
        const output = encrypt
          ? sodium.crypto_aead_xchacha20poly1305_ietf_encrypt(data, aad, null, nonce, key)
          : sodium.crypto_aead_xchacha20poly1305_ietf_decrypt(null, data, aad, nonce, key);
        if (i === total - 1) {
          if (pending.length) throw new Error('附件长度不符');
          while (!ended) {
            const tail = await reader.read();
            if (tail.value?.length) throw new Error('附件尾部多余');
            ended = tail.done;
          }
        }
        yield output;
      }
    } finally {
      key.fill(0);
      if (!ended) await reader.cancel();
      reader.releaseLock();
    }
  }
  const iterator = parts();
  return new ReadableStream<Uint8Array>({
    async pull(c) {
      const r = await iterator.next();
      if (r.done) c.close();
      else c.enqueue(r.value);
    },
    async cancel() {
      await reader.cancel();
      await iterator.return(undefined);
    },
  });
}
export async function encryptStream(
  input: Input,
  id: string,
  size = input instanceof Uint8Array ? input.length : input instanceof Blob ? input.size : NaN,
) {
  chunks(size);
  await sodium.ready;
  const key = sodium.crypto_aead_xchacha20poly1305_ietf_keygen();
  return { key: bytesToBase64(key), stream: transform(input, key, id, size) };
}
export async function decryptStream(input: Input, id: string, key: string) {
  await sodium.ready;
  return transform(input, base64ToBytes(key), id);
}
async function collect(stream: ReadableStream<Uint8Array>) {
  return new Uint8Array(await new Response(stream).arrayBuffer());
}
export async function encryptAttachment(input: Input, id: string, size?: number) {
  const { key, stream } = await encryptStream(input, id, size);
  return { key, ciphertext: await collect(stream) };
}
export const encryptThumbnail = encryptAttachment;
export async function decryptAttachment(input: Input, id: string, key: string) {
  return collect(await decryptStream(input, id, key));
}
