import { createHash, randomUUID } from 'node:crypto';

// 以现有消息主键持久去重。UUIDv8 与旧客户端随机生成的 v4 分隔，作用域来自服务端认证信息。
export function messageIdForSend(
  kind: 'direct' | 'group',
  userId: string,
  deviceId: string,
  targetId: string,
  clientMessageId?: string,
): string {
  if (!clientMessageId) return randomUUID();
  const scope = [kind, userId, deviceId, targetId, clientMessageId.toLowerCase()];
  const bytes = createHash('sha256').update(JSON.stringify(scope)).digest();
  bytes[6] = (bytes.readUInt8(6) & 0x0f) | 0x80;
  bytes[8] = (bytes.readUInt8(8) & 0x3f) | 0x80;
  const hex = bytes.toString('hex', 0, 16);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
