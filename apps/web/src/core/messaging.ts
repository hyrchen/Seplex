import { z } from 'zod';
import {
  base64Key32Schema,
  burnPolicySchema,
  type PublicUser,
  type BurnPolicy,
  type RetentionPolicy,
  type MessageListItem,
  type MessageMeta,
} from '@seplex/shared';
import { ApiClient, type WsEvent } from './api.js';
import { OlmDevice } from './olm.js';
import { createGroupMessaging } from './group.js';
import { openStorage, type Storage, type LocalDevice } from './storage.js';
import { burnDeadline, resolveRetention, scheduleExpiry } from './policy.js';
import { encryptStream, decryptStream } from './attachments.js';

// 服务端仅在上传成功后返回 attachmentId，aadId 是本端预先分配的逻辑附件 ID。
const ref = z.object({
  attachmentId: z.string().min(1),
  aadId: z.string().min(1),
  key: base64Key32Schema,
  size: z.number().int().positive(),
  mime: z.string().min(1),
  filename: z.string(),
});
const media = ref.extend({
  duration: z.number().finite().nonnegative().optional(),
  thumbnail: ref.optional(),
});
export const payloadSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('text'), text: z.string().min(1) }),
  z.object({ type: z.literal('image'), attachment: media, text: z.string().min(1).optional() }),
  z.object({ type: z.literal('video'), attachment: media, text: z.string().min(1).optional() }),
]);
export type Payload = z.infer<typeof payloadSchema>;
export async function uploadEncrypted(
  api: ApiClient,
  file: Blob,
  filename: string,
  streaming = false,
) {
  const aadId = crypto.randomUUID();
  const { key, stream } = await encryptStream(file, aadId);
  // HTTP/1.1 和部分浏览器不支持 fetch 流式请求，用密文 Blob 兼容。
  const { id } = await api.upload(streaming ? stream : await new Response(stream).blob());
  return {
    attachmentId: id,
    aadId,
    key,
    size: file.size,
    mime: file.type || 'application/octet-stream',
    filename,
  };
}
export async function downloadEncrypted(
  api: ApiClient,
  file: z.infer<typeof ref>,
  signal?: AbortSignal,
) {
  const r = await api.download(file.attachmentId, signal);
  if (!r.body) throw new Error('缺少附件流');
  return decryptStream(r.body, file.aadId, file.key);
}

export async function openMessaging(
  api: ApiClient,
  user: PublicUser,
  name: string,
  onRemove: (id: string) => void,
  onError: (error: unknown) => void,
  store?: Storage,
) {
  const db = store ?? (await openStorage(user.id));
  await db.cleanup();
  let local = await db.load();
  const olm = await OlmDevice.open(local?.snapshot);
  try {
    if (local) {
      const { devices } = await api.devices();
      if (
        local.user.id !== user.id ||
        !devices.some((d) => d.id === local?.deviceId && d.identityKey === olm.identityKey)
      )
        throw new Error('本机已被吊销或身份不匹配');
    } else {
      const { device } = await api.createDevice(olm.registration(name));
      if (device.identityKey !== olm.identityKey || device.userId !== user.id)
        throw new Error('注册身份不匹配');
      olm.published();
      local = {
        deviceId: device.id,
        user,
        identityKey: olm.identityKey,
        snapshot: olm.snapshot(),
        revision: 0,
      };
      await db.save(local);
    }
    api.deviceId = local.deviceId;
    const self: LocalDevice = local;
    const deadlines = new Map<string, number>();
    const timers = new Map<string, () => void>(),
      gone = new Set<string>(),
      visible = new Map<string, Payload>();
    let stopped = false;
    // 在同一实例内串行推进棘轮；并发标签页由存储层版本检查拦截。
    let queue = Promise.resolve();
    function run<T>(job: () => Promise<T>) {
      const result = queue.then(() => {
        if (stopped) throw new Error('设备已关闭');
        return job();
      });
      queue = result.then(
        () => undefined,
        () => undefined,
      );
      return result;
    }
    async function save(cache?: Parameters<Storage['save']>[1]) {
      self.snapshot = olm.snapshot();
      await db.save(self, cache);
    }
    async function replenish() {
      while (olm.replenishCount) {
        const { oneTimeKeys } = olm.registration(name, Math.min(50, olm.replenishCount));
        await save();
        await api.replenish(self.deviceId, oneTimeKeys);
        olm.published();
        await save();
      }
    }
    await replenish();
    function remove(id: string) {
      gone.add(id);
      visible.delete(id);
      deadlines.delete(id);
      timers.get(id)?.();
      timers.delete(id);
      onRemove(id);
      return db.deleteMessage(id);
    }
    function watch(id: string, end: number | null, burn = false) {
      timers.get(id)?.();
      if (end === null) return;
      deadlines.set(id, end);
      timers.set(
        id,
        scheduleExpiry(end, () => {
          remove(id).catch(onError);
          if (burn) api.destroy(id).catch(onError);
        }),
      );
    }
    function dead(m: MessageMeta) {
      return (
        stopped ||
        gone.has(m.id) ||
        (deadlines.get(m.id) ?? Infinity) <= Date.now() ||
        m.status === 'destroyed' ||
        m.status === 'recalled' ||
        (m.expiresAt !== null && Date.parse(m.expiresAt) <= Date.now())
      );
    }
    async function sender(m: MessageMeta) {
      const { users } = await api.users();
      const device = users
        .find((u) => u.id === m.senderId)
        ?.devices.find((d) => d.id === m.senderDeviceId);
      if (!device || m.recipientId !== user.id) throw new Error('发送设备不存在或收件用户不匹配');
      return device.identityKey;
    }
    async function send(
      peerId: string,
      input: Payload,
      single?: RetentionPolicy,
      policy: BurnPolicy = { mode: 'off' },
    ) {
      const payload = payloadSchema.parse(input),
        burn = burnPolicySchema.parse(policy);
      const global = (await db.preference()) ?? { mode: 'forever' },
        peer = await db.preference(peerId);
      resolveRetention(global, peer, single);
      const devices = (await api.users()).users.find((u) => u.id === peerId)?.devices;
      if (!devices?.length) throw new Error('对方没有活跃设备');
      const missing = devices.filter((d) => !olm.has(d.identityKey));
      if (missing.length) {
        const claimed = await api.claim({ userId: peerId, deviceIds: missing.map((d) => d.id) });
        for (const d of missing) {
          const target = claimed.devices.find((t) => t.id === d.id && t.userId === peerId);
          if (!target?.oneTimeKey || target.identityKey !== d.identityKey)
            throw new Error('设备身份变化或一次性密钥不足');
          olm.outbound(d.identityKey, target.oneTimeKey.key);
        }
      }
      const retention = resolveRetention(global, peer, single);
      const envelopes = devices.map((d) => ({
        recipientDeviceId: d.id,
        ...olm.encrypt(d.identityKey, JSON.stringify({ payload, burn, retention })),
      }));
      // 先提交发送链再交给网络，超时也不能回退重用旧状态。
      await save();
      const attachmentIds =
        payload.type === 'text'
          ? []
          : [
              payload.attachment.attachmentId,
              ...(payload.attachment.thumbnail ? [payload.attachment.thumbnail.attachmentId] : []),
            ];
      const { message } = await api.send({
        senderDeviceId: self.deviceId,
        toUserId: peerId,
        envelopes,
        burn,
        retention,
        attachmentIds,
      });
      if (!dead(message) && burn.mode === 'off') {
        await db.put({ peerId, meta: message, payload });
        watch(message.id, message.expiresAt ? Date.parse(message.expiresAt) : null);
      }
      return message;
    }
    async function receive(m: MessageListItem, reveal: boolean) {
      const { id, envelope, direction, ...rest } = m;
      const meta = { id, ...rest };
      if (dead(m)) {
        await remove(id);
        return null;
      }
      const expiry = m.expiresAt ? Date.parse(m.expiresAt) : null;
      if (m.burn.mode === 'off') {
        if (reveal) throw new Error('普通消息无需查看');
        watch(id, expiry);
        const cached = await db.get(id);
        if (cached) return dead(m) ? null : cached.payload;
        if (direction === 'out' || !envelope) return null;
      } else if (!reveal || direction === 'out') return null;
      let env = envelope;
      if (m.burn.mode !== 'off') {
        const response = await api.prepare(id);
        if (JSON.stringify(response.burn) !== JSON.stringify(m.burn))
          throw new Error('消息策略不匹配');
        env = response.envelope;
        const end = burnDeadline(m, response, deadlines.get(id));
        if (dead(m) || (end !== null && end <= Date.now())) {
          await remove(id);
          return null;
        }
        if (end !== null) watch(id, end, true);
        // Olm 信封只能消费一次，媒体失败重试须先验证服务端授权，再复用内存中的结果。
        if (visible.has(id)) return visible.get(id)!;
      }
      if (!env) return null;
      const identity = await sender(m);
      if (dead(m)) return null;
      const decoded = z
        .object({ payload: payloadSchema, burn: burnPolicySchema, retention: z.unknown() })
        .parse(JSON.parse(olm.decrypt(identity, env)));
      if (
        JSON.stringify(decoded.burn) !== JSON.stringify(m.burn) ||
        JSON.stringify(decoded.retention) !== JSON.stringify(m.retention)
      )
        throw new Error('消息策略与密文不一致');
      const payload = decoded.payload;
      await save(m.burn.mode === 'off' ? { peerId: m.senderId, meta, payload } : undefined);
      if (olm.replenishCount) await replenish().catch(onError);
      if (dead(m)) {
        await remove(id);
        return null;
      }
      if (m.burn.mode !== 'off') visible.set(id, payload);
      return payload;
    }
    const { close: closeGroups, ...groups } = await createGroupMessaging({
      api,
      db,
      self,
      olm,
      schema: payloadSchema,
      run,
      replenish,
      onRemove,
      onError,
      async saveGroup(update) {
        self.snapshot = olm.snapshot();
        await db.save(self, undefined, update);
      },
    });
    async function close() {
      stopped = true;
      for (const cancel of timers.values()) cancel();
      visible.clear();
      await queue;
      closeGroups();
      for (const cancel of timers.values()) cancel();
      olm.free();
      api.deviceId = undefined;
    }
    return {
      deviceId: self.deviceId,
      identityKey: olm.identityKey,
      store: db,
      groups,
      deadline: (id: string) => deadlines.get(id) ?? null,
      send: (...args: Parameters<typeof send>) => run(() => send(...args)),
      receive: (m: MessageListItem) => run(() => receive(m, false)),
      prepare: (m: MessageListItem) => run(() => receive(m, true)),
      async confirm(m: MessageListItem) {
        if (dead(m) || !visible.has(m.id)) return null;
        const result = await api.reveal(m.id);
        if (dead(m)) return null;
        if (JSON.stringify(result.burn) !== JSON.stringify(m.burn))
          throw new Error('消息策略不匹配');
        const end = burnDeadline(m, result, deadlines.get(m.id))!;
        watch(m.id, end, true);
        return dead(m) ? null : end;
      },
      async destroy(id: string) {
        await Promise.all([remove(id), api.destroy(id)]);
      },
      async recall(id: string) {
        await api.recall(id);
        await remove(id);
      },
      async handleEvent(event: WsEvent) {
        groups.handleEvent(event);
        if (
          event.type === 'message.destroyed' ||
          event.type === 'message.expired' ||
          event.type === 'message.recalled'
        )
          await remove(event.data.id);
      },
      async dispose() {
        await close();
        db.close();
      },
      async logout() {
        await close();
        try {
          await api.logout();
        } finally {
          await db.clearAll();
          db.close();
        }
      },
    };
  } catch (e) {
    olm.free();
    db.close();
    throw e;
  }
}
