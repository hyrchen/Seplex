import { z } from 'zod';
import {
  burnPolicySchema,
  retentionPolicySchema,
  type BurnPolicy,
  type RetentionPolicy,
  type GroupDetail,
  type GroupMessageListItem,
  type GroupMessageMeta,
  type MessageEnvelopeInput,
} from '@seplex/shared';
import type { ApiClient, WsEvent } from './api.js';
import { extractAttachmentIds, type Payload, type payloadSchema } from './messaging.js';
import type { OlmDevice } from './olm.js';
import type { Envelope } from './types.js';
import type { Storage, LocalDevice, GroupUpdate } from './storage.js';
import { Megolm, GroupError, memberDevice, type Outbound, type Inbound } from './megolm.js';
import { burnDeadline, resolveRetention, scheduleExpiry } from './policy.js';

export type GroupPayload = Payload;
export interface GroupSend {
  groupId: string;
  senderDeviceId: string;
  payload: Payload;
  burn?: BurnPolicy;
  retention?: RetentionPolicy;
  attachmentIds?: string[];
  replyToId?: string | null;
  clientMessageId?: string;
  silent?: boolean;
}
export function needsRotation(state: {
  createdAt: number;
  messageCount: number;
  membershipChanged: boolean;
  now?: number;
}) {
  return (
    state.membershipChanged ||
    state.messageCount >= 100 ||
    (state.now ?? Date.now()) - state.createdAt >= 7 * 86400000
  );
}
// 包含无设备成员、重入时间及设备身份，不因列表重排或改名轮换。
function membership(group: GroupDetail) {
  return JSON.stringify(
    group.members
      .map((m) =>
        JSON.stringify([
          m.userId,
          m.joinedAt,
          m.devices.map((d) => JSON.stringify([d.id, d.identityKey])).sort(),
        ]),
      )
      .sort(),
  );
}
const keyPayload = z.object({
  type: z.literal('group_session_key'),
  groupId: z.string(),
  sessionId: z.string(),
  sessionKey: z.string().min(1),
});
export async function distributeGroupSessionKey(options: {
  group: GroupDetail;
  senderDeviceId: string;
  sessionId: string;
  sessionKey: string;
  olmEncryptToDevice: (
    device: ReturnType<typeof memberDevice>,
    plaintext: string,
  ) => Envelope | Promise<Envelope>;
  api: Pick<ApiClient, 'postGroupSessionKeys'>;
  beforePost?: () => Promise<void>;
}) {
  const { group, senderDeviceId, sessionId, sessionKey, api } = options;
  memberDevice(group, senderDeviceId);
  const text = JSON.stringify({
    type: 'group_session_key',
    groupId: group.id,
    sessionId,
    sessionKey,
  });
  const envelopes: MessageEnvelopeInput[] = [];
  for (const { userId, devices } of group.members)
    for (const device of devices) {
      if (device.id === senderDeviceId) continue;
      const env = await options.olmEncryptToDevice({ ...device, userId }, text);
      envelopes.push({ recipientDeviceId: device.id, ...env });
    }
  if (!envelopes.length) return { stored: 0 };
  await options.beforePost?.();
  const result = await api.postGroupSessionKeys(group.id, { senderDeviceId, sessionId, envelopes });
  if (result.stored !== envelopes.length) throw new Error('群会话密钥分发不完整');
  return result;
}

// 由 openMessaging 注入同一设备、版本检查及串行队列，不能独立打开第二个 Olm 账户。
export async function createGroupMessaging(ctx: {
  api: ApiClient;
  db: Storage;
  self: LocalDevice;
  olm: OlmDevice;
  schema: typeof payloadSchema;
  run: <T>(job: () => Promise<T>, priority?: 'send') => Promise<T>;
  saveGroup: (update?: GroupUpdate) => Promise<void>;
  replenish: () => Promise<void>;
  onError: (e: unknown) => void;
  onRemove: (id: string) => void;
}) {
  const { api, db, self, olm, run, saveGroup, onError } = ctx;
  const megolm = await Megolm.open(self.snapshot.deviceKey);
  const senderDeviceId = self.deviceId;
  const deadlines = new Map<string, number>();
  const prepared = new Set<string>();
  const timers = new Map<string, () => void>(),
    gone = new Set<string>();
  let closed = false;
  function remove(id: string) {
    timers.get(id)?.();
    timers.delete(id);
    deadlines.delete(id);
    prepared.delete(id);
    if (!gone.has(id)) {
      gone.add(id);
      ctx.onRemove(id);
    }
  }
  async function current(groupId: string) {
    const { group } = await api.group(groupId);
    const me = memberDevice(group, senderDeviceId);
    if (group.id !== groupId || me.userId !== self.user.id || me.identityKey !== olm.identityKey)
      throw new GroupError('UNTRUSTED_DEVICE');
    return group;
  }
  async function rotate(group: GroupDetail): Promise<Outbound> {
    const { sessionId, sessionKey, pickle } = megolm.createOutboundSession();
    const inbound = megolm.importInboundSession(sessionKey, {
      group,
      sessionId,
      senderDeviceId,
      identityKey: olm.identityKey,
    });
    const outbound = {
      groupId: group.id,
      senderDeviceId,
      sessionId,
      pickle,
      createdAt: Date.now(),
      messageCount: 0,
      membership: membership(group),
    };
    await distributeGroupSessionKey({
      group,
      senderDeviceId,
      sessionId,
      sessionKey,
      api,
      beforePost: () => saveGroup(),
      async olmEncryptToDevice(device, text) {
        if (!olm.has(device.identityKey)) {
          const { devices } = await api.claim({ userId: device.userId, deviceIds: [device.id] });
          const target = devices.find((d) => d.id === device.id && d.userId === device.userId);
          if (!target?.oneTimeKey || target.identityKey !== device.identityKey)
            throw new GroupError('UNTRUSTED_DEVICE');
          olm.outbound(device.identityKey, target.oneTimeKey.key);
        }
        return olm.encrypt(device.identityKey, text);
      },
    });
    // 分发失败不激活此会话；成功后同时保留本机从索引 0 开始的历史读取能力。
    await saveGroup({ outbound, inbound });
    return outbound;
  }
  async function sync(groupId: string) {
    const group = await current(groupId);
    const { sessionKeys } = await api.groupSessionKeys(groupId);
    let imported = 0;
    for (const env of sessionKeys) {
      const { sessionId, senderDeviceId: sender } = env;
      if (await db.getInbound(groupId, sender, sessionId)) continue;
      let inbound: Inbound;
      try {
        if (sender === senderDeviceId) throw new GroupError('UNTRUSTED_DEVICE');
        const { identityKey } = memberDevice(group, sender);
        const payload = keyPayload.parse(JSON.parse(olm.decrypt(identityKey, env)));
        if (payload.groupId !== groupId || payload.sessionId !== sessionId)
          throw new GroupError('INVALID_SESSION');
        inbound = megolm.importInboundSession(payload.sessionKey, {
          group,
          senderDeviceId: sender,
          identityKey,
          sessionId,
        });
      } catch (e) {
        onError(e instanceof GroupError ? e : new GroupError('INVALID_SESSION'));
        continue;
      }
      await saveGroup({ inbound });
      imported++;
    }
    if (olm.replenishCount) await ctx.replenish().catch(onError);
    return imported;
  }
  async function send(input: GroupSend) {
    const start = performance.now();
    const { groupId } = input;
    if (input.senderDeviceId !== senderDeviceId) throw new GroupError('UNTRUSTED_DEVICE');
    const payload = ctx.schema.parse(input.payload),
      burn = burnPolicySchema.parse(input.burn ?? { mode: 'off' });
    const global = (await db.preference()) ?? { mode: 'forever' },
      pref = await db.preference('group:' + groupId);
    resolveRetention(global, pref, input.retention);
    const attachmentIds = extractAttachmentIds(payload);
    if (
      input.attachmentIds &&
      JSON.stringify([...input.attachmentIds].sort()) !== JSON.stringify([...attachmentIds].sort())
    )
      throw new GroupError('INVALID_PAYLOAD');
    const group = await current(groupId);
    let out = await db.getOutbound(groupId, senderDeviceId);
    if (
      !out ||
      needsRotation({ ...out, membershipChanged: out.membership !== membership(group) })
    ) {
      out = await rotate(group);
      if (out.membership !== membership(await current(groupId)))
        throw new Error('群成员已变化，请重新发送');
    }
    const retention = resolveRetention(global, pref, input.retention);
    // 同私聊将策略放入认证密文，防止把阅后即焚降级为普通消息。
    const { ciphertext, sessionId, pickle, messageIndex } = megolm.encrypt(
      out,
      JSON.stringify({ payload, burn, retention, groupId, senderDeviceId }),
    );
    await saveGroup({ outbound: { ...out, pickle, messageCount: messageIndex + 1 } });
    performance.measure('seplex:group-encrypt', { start });
    const posted = performance.now();
    const { message } = await api.sendGroupMessage(groupId, {
      senderDeviceId,
      sessionId,
      ciphertext,
      burn,
      retention,
      attachmentIds,
      ...(input.replyToId ? { replyToId: input.replyToId } : {}),
      ...(input.clientMessageId !== undefined ? { clientMessageId: input.clientMessageId } : {}),
      ...(input.silent ? { silent: true } : {}),
    });
    performance.measure('seplex:group-post', { start: posted });
    return message;
  }
  async function editMessage(m: GroupMessageMeta, input: Payload) {
    if (m.burn.mode !== 'off' || m.status !== 'active') throw new Error('该消息不支持编辑');
    const payload = ctx.schema.parse(input);
    const group = await current(m.groupId);
    let out = await db.getOutbound(m.groupId, senderDeviceId);
    if (
      !out ||
      needsRotation({ ...out, membershipChanged: out.membership !== membership(group) })
    ) {
      out = await rotate(group);
      if (out.membership !== membership(await current(m.groupId)))
        throw new Error('群成员已变化，请重新编辑');
    }
    const { ciphertext, sessionId, pickle, messageIndex } = megolm.encrypt(
      out,
      JSON.stringify({
        payload,
        burn: m.burn,
        retention: m.retention,
        groupId: m.groupId,
        senderDeviceId,
      }),
    );
    await saveGroup({ outbound: { ...out, pickle, messageCount: messageIndex + 1 } });
    return (
      await api.editGroupMessage(m.groupId, m.id, {
        senderDeviceId,
        sessionId,
        ciphertext,
      })
    ).message;
  }
  async function editHistory(m: GroupMessageMeta) {
    const { edits } = await api.groupMessageEdits(m.groupId, m.id);
    const results: Array<{ version: number; editedAt: string; payload: Payload | null }> = [];
    for (const item of edits) {
      let payload: Payload | null = null;
      try {
        const inbound = await db.getInbound(m.groupId, item.senderDeviceId, item.sessionId);
        if (inbound && inbound.senderId === m.senderId) {
          const { plaintext, session } = megolm.decrypt(inbound, item.ciphertext, m.id);
          const decoded = content.parse(JSON.parse(plaintext));
          if (decoded.groupId === m.groupId && decoded.senderDeviceId === item.senderDeviceId) {
            payload = decoded.payload;
            await saveGroup({ inbound: session });
          }
        }
      } catch {
        payload = null;
      }
      results.push({ version: item.version, editedAt: item.editedAt, payload });
    }
    return results;
  }
  const content = z.object({
    payload: ctx.schema,
    burn: burnPolicySchema,
    retention: retentionPolicySchema,
    groupId: z.string(),
    senderDeviceId: z.string(),
  });
  async function decrypt(m: GroupMessageListItem) {
    const { id, groupId, sessionId, senderDeviceId: sender } = m;
    const burn = m.burn.mode !== 'off';
    let end = m.expiresAt ? Date.parse(m.expiresAt) : Infinity;
    let started = false;
    function check() {
      if (
        closed ||
        gone.has(id) ||
        end <= Date.now() ||
        m.status === 'destroyed' ||
        m.status === 'recalled'
      ) {
        remove(id);
        throw new GroupError('MESSAGE_GONE');
      }
    }
    check();
    const inbound = await db.getInbound(groupId, sender, sessionId);
    if (!inbound) throw new GroupError('NO_SESSION');
    if (
      inbound.senderId !== m.senderId ||
      inbound.groupId !== groupId ||
      inbound.senderDeviceId !== sender ||
      inbound.sessionId !== sessionId
    )
      throw new GroupError('UNTRUSTED_DEVICE');
    let ciphertext = m.ciphertext;
    check();
    if (burn) {
      const result = await api.prepareGroupMessage(groupId, id);
      if (result.sessionId !== sessionId || JSON.stringify(result.burn) !== JSON.stringify(m.burn))
        throw new GroupError('INVALID_PAYLOAD');
      ciphertext = result.ciphertext;
      const limit = burnDeadline(m, result, deadlines.get(id));
      started = limit !== null;
      end = limit ?? end;
      check();
    }
    if (!ciphertext) throw new GroupError('DECRYPT_FAILED');
    // 每次查看仍先向服务器验证权限；只允许同一消息 ID 重试，不允许跨消息重放。
    const { plaintext, session } = megolm.decrypt(inbound, ciphertext, id);
    const decoded = content.parse(JSON.parse(plaintext));
    if (
      decoded.groupId !== groupId ||
      decoded.senderDeviceId !== sender ||
      JSON.stringify(decoded.burn) !== JSON.stringify(m.burn) ||
      JSON.stringify(decoded.retention) !== JSON.stringify(m.retention)
    )
      throw new GroupError('INVALID_PAYLOAD');
    await saveGroup({ inbound: session });
    check();
    if (burn) prepared.add(id);
    if (!burn || started) watch(m, end);
    return decoded.payload;
  }
  function watch(m: GroupMessageListItem, end: number) {
    const { id, groupId } = m;
    if (!Number.isFinite(end)) return;
    timers.get(id)?.();
    deadlines.set(id, end);
    timers.set(
      id,
      scheduleExpiry(end, () => {
        remove(id);
        if (m.burn.mode === 'seconds') api.destroyGroupMessage(groupId, id).catch(onError);
      }),
    );
  }
  async function confirmGroupMessage(m: GroupMessageListItem) {
    const { id, groupId } = m;
    if (closed || !prepared.has(id)) throw new GroupError('MESSAGE_GONE');
    const result = await api.revealGroupMessage(groupId, id);
    if (closed || gone.has(id)) throw new GroupError('MESSAGE_GONE');
    if (result.sessionId !== m.sessionId || JSON.stringify(result.burn) !== JSON.stringify(m.burn))
      throw new GroupError('INVALID_PAYLOAD');
    const end = burnDeadline(m, result, deadlines.get(id))!;
    watch(m, end);
    if (gone.has(id)) throw new GroupError('MESSAGE_GONE');
    return end;
  }
  return {
    sendGroupMessage: (input: GroupSend) => run(() => send(input), 'send'),
    editGroupMessage: (m: GroupMessageMeta, input: Payload) => run(() => editMessage(m, input)),
    groupMessageEditHistory: (m: GroupMessageMeta) => run(() => editHistory(m)),
    syncGroupSessionKeys: (id: string) => run(() => sync(id)),
    rotateOutboundSession: (id: string) =>
      run(async () => (await rotate(await current(id))).sessionId),
    decryptGroupMessage: (m: GroupMessageListItem) => run(() => decrypt(m)),
    confirmGroupMessage,
    deadline: (id: string) => deadlines.get(id) ?? null,
    removeGroupMessage: remove,
    async destroyGroupMessage(groupId: string, id: string) {
      remove(id);
      await api.destroyGroupMessage(groupId, id);
    },
    async recallGroupMessage(groupId: string, id: string) {
      await api.recallGroupMessage(groupId, id);
      remove(id);
    },
    handleEvent(event: WsEvent) {
      if (
        event.type === 'group.message.destroyed' ||
        event.type === 'group.message.expired' ||
        event.type === 'group.message.recalled'
      )
        remove(event.data.messageId);
    },
    close() {
      closed = true;
      for (const cancel of timers.values()) cancel();
      timers.clear();
      deadlines.clear();
      megolm.free();
    },
  };
}
