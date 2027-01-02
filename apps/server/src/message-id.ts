import { createHash } from 'node:crypto';

// 使用服务端认证信息限定幂等键的作用域，以 UUIDv8 消息主键持久去重。
export function messageIdForSend(
  kind: 'direct' | 'group',
  userId: string,
  deviceId: string,
  targetId: string,
  clientMessageId: string,
): string {
  const scope = [kind, userId, deviceId, targetId, clientMessageId.toLowerCase()];
  const bytes = createHash('sha256').update(JSON.stringify(scope)).digest();
  bytes[6] = (bytes.readUInt8(6) & 0x0f) | 0x80;
  bytes[8] = (bytes.readUInt8(8) & 0x3f) | 0x80;
  const hex = bytes.toString('hex', 0, 16);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
