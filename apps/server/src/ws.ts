import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocketServer, WebSocket } from 'ws';
import {
  DEVICE_HEADER,
  SESSION_COOKIE_NAME,
  wsClientFrameSchema,
  type WsEventData,
} from '@seplex/shared';
import type { Db } from './db.js';

interface Connection {
  ws: WebSocket;
  userId: string;
  tokenHash: string;
  deviceId: string | null;
  alive: boolean;
}
export type WsHub = ReturnType<typeof createWsHub>;
export function createWsHub(opts: {
  db: Db;
  now: () => string;
  hashToken: (token: string) => string;
  parseCookies: (header: string) => Record<string, string | undefined>;
}) {
  const { db, now } = opts;
  const wss = new WebSocketServer({ noServer: true, maxPayload: 4096 });
  const clients = new Set<Connection>();
  const session = db.prepare('SELECT user_id FROM sessions WHERE token_hash=? AND expires_at>?');
  const owned = db.prepare('SELECT 1 FROM devices WHERE id=? AND user_id=?');
  const touch = db.prepare('UPDATE devices SET last_seen_at=? WHERE id=? AND user_id=?');
  const active = (c: Connection) => {
    if (c.ws.readyState !== WebSocket.OPEN) return false;
    if (!session.get(c.tokenHash, now()) || (c.deviceId && !owned.get(c.deviceId, c.userId))) {
      c.ws.terminate();
      return false;
    }
    return true;
  };
  function send<K extends keyof WsEventData>(c: Connection, type: K, data: WsEventData[K]) {
    if (active(c)) c.ws.send(JSON.stringify({ type, data }));
  }
  function sendToUser<K extends keyof WsEventData>(uid: string, type: K, data: WsEventData[K]) {
    for (const c of clients) if (c.userId === uid) send(c, type, data);
  }
  function broadcastAll<
    K extends 'presence' | 'device.key_changed' | 'user.updated' | 'system.permissions',
  >(type: K, data: WsEventData[K]) {
    const excludeUserId =
      type === 'presence' || type === 'device.key_changed'
        ? (data as { userId: string }).userId
        : null;
    for (const c of clients) {
      if (excludeUserId && c.userId === excludeUserId) continue;
      send(c, type, data);
    }
  }
  function handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer) {
    const reject = () =>
      socket.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
    let url: URL;
    try {
      url = new URL(req.url ?? '/', 'http://localhost');
      if (req.headers.origin && new URL(req.headers.origin).host !== req.headers.host)
        return reject();
    } catch {
      return reject();
    }
    if (url.pathname !== '/ws') return socket.destroy();
    const header = req.headers[DEVICE_HEADER];
    const deviceId = typeof header === 'string' ? header : url.searchParams.get('deviceId');
    const token = opts.parseCookies(req.headers.cookie ?? '')[SESSION_COOKIE_NAME];
    if (!token) return reject();
    const tokenHash = opts.hashToken(token);
    const user = session.get(tokenHash, now()) as { user_id: string } | undefined;
    if (!user || (deviceId && !owned.get(deviceId, user.user_id))) return reject();
    const userId = user.user_id;
    wss.handleUpgrade(req, socket, head, (ws) => {
      const c = { ws, userId, tokenHash, deviceId, alive: true };
      const online = new Set([...clients].map((x) => x.userId));
      clients.add(c);
      function heartbeat() {
        if (active(c)) {
          c.alive = true;
          if (deviceId) touch.run(now(), deviceId, userId);
        }
      }
      heartbeat();
      ws.on('pong', heartbeat);
      ws.on('error', () => ws.terminate());
      ws.on('close', () => {
        if (clients.delete(c) && ![...clients].some((other) => other.userId === userId))
          broadcastAll('presence', { userId, online: false });
      });
      ws.on('message', (raw, binary) => {
        if (binary || !active(c)) return;
        let json: unknown;
        try {
          json = JSON.parse(String(raw));
        } catch {
          return;
        }
        const result = wsClientFrameSchema.safeParse(json);
        if (!result.success) return;
        if (result.data.type === 'ping') {
          heartbeat();
          send(c, 'pong', {});
          return;
        }
        if (result.data.type === 'typing') {
          const { toUserId } = result.data.data;
          if (toUserId !== userId) sendToUser(toUserId, 'typing', { fromUserId: userId, toUserId });
        } else if (result.data.type === 'group.typing') {
          const { groupId } = result.data.data;
          const inGroup = db
            .prepare('SELECT 1 FROM group_members WHERE group_id=? AND user_id=?')
            .get(groupId, userId);
          if (!inGroup) return;
          const uids = db
            .prepare('SELECT user_id FROM group_members WHERE group_id=?')
            .pluck()
            .all(groupId) as string[];
          for (const uid of uids) {
            if (uid !== userId) sendToUser(uid, 'group.typing', { groupId, fromUserId: userId });
          }
        }
      });
      for (const id of online) if (id !== userId) send(c, 'presence', { userId: id, online: true });
      if (!online.has(userId)) broadcastAll('presence', { userId, online: true });
    });
  }
  const timer = setInterval(() => {
    for (const c of clients) {
      if (!active(c)) continue;
      if (!c.alive) c.ws.terminate();
      else {
        c.alive = false;
        c.ws.ping();
      }
    }
  }, 30000).unref();
  return {
    sendToUser,
    broadcastAll,
    onlineUserIds() {
      return [...new Set([...clients].filter(active).map((c) => c.userId))];
    },
    handleUpgrade,
    disconnect(tokenHash: string) {
      for (const c of clients) if (c.tokenHash === tokenHash) c.ws.terminate();
    },
    close() {
      clearInterval(timer);
      for (const c of clients) c.ws.terminate();
      clients.clear();
      wss.close();
    },
  };
}
