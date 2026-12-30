import { openDB, type DBSchema } from 'idb';
import type { MessageMeta, RetentionPolicy, PublicUser } from '@sepril/shared';
import type { Snapshot } from './olm.js';
import type { Payload } from './messaging.js';
export interface LocalDevice {
  user: PublicUser;
  deviceId: string;
  identityKey: string;
  snapshot: Snapshot;
  revision: number;
}
export interface CachedMessage {
  peerId: string;
  meta: MessageMeta;
  payload: Payload;
}
interface Schema extends DBSchema {
  device: { key: string; value: LocalDevice };
  messages: { key: string; value: CachedMessage; indexes: { peerId: string; expires: string } };
  prefs: { key: string; value: RetentionPolicy };
}
export async function openStorage(userId: string) {
  const db = await openDB<Schema>('sepril:' + userId, 1, {
    upgrade(db) {
      db.createObjectStore('device');
      db.createObjectStore('prefs');
      const store = db.createObjectStore('messages', { keyPath: 'meta.id' });
      store.createIndex('peerId', 'peerId');
      store.createIndex('expires', 'meta.expiresAt');
    },
  });
  function check(m: CachedMessage) {
    if (
      m.meta.burn.mode !== 'off' ||
      m.meta.status !== 'active' ||
      (m.meta.expiresAt && Date.parse(m.meta.expiresAt) <= Date.now())
    )
      throw new Error('禁止缓存阅后即焚或无效消息');
  }
  return {
    load: () => db.get('device', 'current'),
    // 版本冲突时中止，避免两个标签页回滚同一棘轮。收件缓存和会话同步提交。
    async save(d: LocalDevice, m?: CachedMessage) {
      if (m) check(m);
      if (d.user.id !== userId) throw new Error('用户不匹配');
      const tx = db.transaction(['device', 'messages'], 'readwrite');
      const store = tx.objectStore('device');
      const current = await store.get('current');
      if ((current?.revision ?? 0) !== d.revision || (current && current.deviceId !== d.deviceId))
        throw new Error('设备状态已改变，请重新加载');
      await store.put({ ...d, revision: d.revision + 1 }, 'current');
      if (m) await tx.objectStore('messages').put(m);
      await tx.done;
      d.revision++;
    },
    async put(m: CachedMessage) {
      check(m);
      await db.put('messages', m);
    },
    get: (key: string) => db.get('messages', key),
    list: (peerId: string) => db.getAllFromIndex('messages', 'peerId', peerId),
    deleteMessage: (key: string) => db.delete('messages', key),
    async clearPeer(peerId: string) {
      const tx = db.transaction('messages', 'readwrite');
      for (const id of await tx.store.index('peerId').getAllKeys(peerId)) await tx.store.delete(id);
      await tx.done;
    },
    async cleanup(now = Date.now(), removed: string[] = []) {
      const tx = db.transaction('messages', 'readwrite');
      const expired = await tx.store
        .index('expires')
        .getAllKeys(IDBKeyRange.upperBound(new Date(now).toISOString()));
      for (const key of [...expired, ...removed]) await tx.store.delete(key);
      await tx.done;
    },
    preference: (peerId = '') => db.get('prefs', peerId),
    setPreference: (policy: RetentionPolicy | undefined, peerId = '') =>
      policy ? db.put('prefs', policy, peerId) : db.delete('prefs', peerId),
    async clearAll() {
      const tx = db.transaction(['device', 'messages', 'prefs'], 'readwrite');
      for (const name of tx.objectStoreNames) await tx.objectStore(name).clear();
      await tx.done;
    },
    close: () => db.close(),
  };
}
export type Storage = Awaited<ReturnType<typeof openStorage>>;
