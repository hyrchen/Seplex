import { onTestFinished, vi } from 'vitest';
import type { CreateDeviceRequest } from '@seplex/shared';
import { ApiClient } from './api.js';
import { openMessaging } from './messaging.js';
import type { Storage } from './storage.js';
import type { Inbound, Outbound } from './megolm.js';

export const uuid = /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i;
export const now = new Date().toISOString();
export function messageMeta(senderId: string, body: { replyToId?: string | null; attachmentIds?: string[] }) {
  return {
    id: crypto.randomUUID(), senderId, createdAt: now, status: 'active' as const,
    replyToId: body.replyToId ?? null, replyCount: 0, editedAt: null, editCount: 0,
    expiresAt: null, revealedAt: null, destroyedAt: null, recalledAt: null,
    hasAttachments: !!body.attachmentIds?.length, readCount: 1, reactions: [],
  };
}

export function deviceNetwork() {
  const devices = new Map<string, CreateDeviceRequest>();
  async function connect(id: string, userId = id) {
    const api = new ApiClient();
    const user = { id: userId, username: userId, displayName: null, bio: null, role: 'user' as const, avatarId: null };
    vi.spyOn(api, 'createDevice').mockImplementation(async (d) => {
      devices.set(id, d);
      return { device: { id, userId, name: d.name, identityKey: d.identityKey, createdAt: now } };
    });
    vi.spyOn(api, 'claim').mockImplementation(async ({ deviceIds, userId }) => ({
      devices: deviceIds.map((id) => {
        const d = devices.get(id)!;
        return { id, userId, identityKey: d.identityKey, oneTimeKey: d.oneTimeKeys.shift() ?? null };
      }),
    }));
    vi.spyOn(api, 'replenish').mockResolvedValue({ count: 50 });
    const incoming = new Map<string, Inbound>();
    let outbound: Outbound | undefined;
    const db = {
      cleanup: vi.fn(), load: vi.fn(), close: vi.fn(), preference: vi.fn(),
      put: vi.fn(), get: vi.fn(), deleteMessage: vi.fn(),
      save: vi.fn(async (_: unknown, _cache?: unknown, update?: { inbound?: Inbound; outbound?: Outbound }) => {
        if (update?.inbound) incoming.set(update.inbound.sessionId, structuredClone(update.inbound));
        if (update?.outbound) outbound = structuredClone(update.outbound);
      }),
      getInbound: async (_: string, _sender: string, sid: string) => structuredClone(incoming.get(sid)),
      getOutbound: async () => structuredClone(outbound),
    };
    const remove = vi.fn(), error = vi.fn();
    const chat = await openMessaging(api, user, id, remove, error, db as unknown as Storage);
    onTestFinished(() => chat.dispose());
    return { api, chat, db, remove, error, user };
  }
  return { devices, connect };
}
