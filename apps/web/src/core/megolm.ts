import type Olm from '@matrix-org/olm';
import { base64CiphertextSchema, type GroupDetail } from '@seplex/shared';
import { derivePickleKey, initOlm } from './olm.js';

interface Session {
  sessionId: string;
  pickle: string;
}
export interface Outbound extends Session {
  groupId: string;
  senderDeviceId: string;
  createdAt: number;
  messageCount: number;
  membership: string;
}
export interface Inbound extends Session {
  groupId: string;
  senderId: string;
  senderDeviceId: string;
  identityKey: string;
  firstKnownIndex: number;
  seen: Record<number, string>;
}
export class GroupError extends Error {
  constructor(
    readonly code:
      | 'UNTRUSTED_DEVICE'
      | 'INVALID_SESSION'
      | 'NO_SESSION'
      | 'DECRYPT_FAILED'
      | 'REPLAY'
      | 'MESSAGE_GONE'
      | 'INVALID_PAYLOAD',
  ) {
    super(`群消息处理失败：${code}`);
  }
}
export function memberDevice(group: GroupDetail, id: string) {
  for (const member of group.members) {
    const device = member.devices.find((d) => d.id === id);
    if (device) return { ...device, userId: member.userId };
  }
  throw new GroupError('UNTRUSTED_DEVICE');
}
// 短生命周期 WASM 对象：仅成功后返回下一份快照，交给上层与设备版本一起提交。
export class Megolm {
  private constructor(
    private lib: typeof Olm,
    private key: Uint8Array,
  ) {}
  static async open(deviceKey: Uint8Array) {
    return new Megolm(await initOlm(), await derivePickleKey(deviceKey));
  }
  free() {
    this.key.fill(0);
  }
  createOutboundSession() {
    const s = new this.lib.OutboundGroupSession();
    try {
      s.create();
      return {
        sessionId: s.session_id(),
        sessionKey: s.session_key(),
        pickle: s.pickle(this.key.slice()),
      };
    } finally {
      s.free();
    }
  }
  encrypt(state: Session, plaintext: string) {
    const s = new this.lib.OutboundGroupSession();
    try {
      s.unpickle(this.key.slice(), state.pickle);
      if (s.session_id() !== state.sessionId) throw new GroupError('INVALID_SESSION');
      const messageIndex = s.message_index();
      // Olm 返回的已经是无填充 base64，不再二次编码。
      const raw = s.encrypt(plaintext);
      return {
        ciphertext: raw.padEnd(Math.ceil(raw.length / 4) * 4, '='),
        messageIndex,
        sessionId: state.sessionId,
        pickle: s.pickle(this.key.slice()),
      };
    } finally {
      s.free();
    }
  }
  // identityKey 必须来自已成功解密 Olm 信封的对端，或本机刚创建的出站会话。
  importInboundSession(
    sessionKey: string,
    meta: { group: GroupDetail; senderDeviceId: string; identityKey: string; sessionId: string },
  ): Inbound {
    const { group, senderDeviceId, identityKey, sessionId } = meta;
    const sender = memberDevice(group, senderDeviceId);
    if (sender.identityKey !== identityKey) throw new GroupError('UNTRUSTED_DEVICE');
    const s = new this.lib.InboundGroupSession();
    try {
      s.create(sessionKey);
      if (s.session_id() !== sessionId) throw new GroupError('INVALID_SESSION');
      return {
        groupId: group.id,
        senderDeviceId,
        senderId: sender.userId,
        identityKey,
        sessionId,
        firstKnownIndex: s.first_known_index(),
        pickle: s.pickle(this.key.slice()),
        seen: {},
      };
    } catch {
      throw new GroupError('INVALID_SESSION');
    } finally {
      s.free();
    }
  }
  decrypt(state: Inbound, ciphertext: string, historyId?: string) {
    const s = new this.lib.InboundGroupSession();
    try {
      s.unpickle(this.key.slice(), state.pickle);
      if (s.session_id() !== state.sessionId) throw new GroupError('INVALID_SESSION');
      const { plaintext, message_index: messageIndex } = s.decrypt(
        base64CiphertextSchema.parse(ciphertext).replace(/=+$/, ''),
      );
      // Megolm 本身允许重复解密。仅普通历史消息可用已绑定的同一 ID 重读。
      const previous = state.seen[messageIndex];
      if (previous !== undefined && (!historyId || previous !== historyId))
        throw new GroupError('REPLAY');
      const session = {
        ...state,
        pickle: s.pickle(this.key.slice()),
        seen: { ...state.seen, [messageIndex]: historyId ?? '' },
      };
      return { plaintext, messageIndex, session };
    } catch (e) {
      if (e instanceof GroupError) throw e;
      throw new GroupError('DECRYPT_FAILED');
    } finally {
      s.free();
    }
  }
}
