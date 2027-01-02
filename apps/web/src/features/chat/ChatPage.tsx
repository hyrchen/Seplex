import { useEffect, useMemo, useRef, useState } from 'react';
import type { ChatFolder, MemberPermissions, PublicUser } from '@seplex/shared';
import {
  Archive,
  ArchiveRestore,
  ArrowLeft,
  ArrowRight,
  Bell,
  BellOff,
  Bookmark,
  CheckCheck,
  ChevronRight,
  FolderPlus,
  Link2,
  MailOpen,
  MessageCirclePlus,
  MessagesSquare,
  Pencil,
  Pin,
  PinOff,
  RefreshCw,
  Search,
  Trash2,
  Users,
  WifiOff,
  X,
} from 'lucide-react';
import { BrandLogo } from '@/components/ui/brand-logo';
import { Button } from '@/components/ui/button';
import { EntityAvatar } from '@/components/ui/entity-avatar';
import { Input } from '@/components/ui/input';
import { Toast } from '@/components/ui/toast';
import { openMessaging } from '@/core/messaging';
import { connectWebSocket, type WsConnectionStatus } from '@/core/api';
import { api, type Session } from '@/lib/device';
import { deviceName, explain, userDisplayName } from '@/lib/account';
import {
  getDraft,
  getRoomMentions,
  getRoomPreview,
  searchLocalMessages,
  triggerIncomingNotification,
  useLocalRoomMeta,
  type LocalSearchEntry,
} from '@/lib/chat-prefs';
import { cn } from '@/lib/utils';
import { GlobalAudioBar } from './AudioBar';
import { joinByInvite, listGroups } from './groups';
import { filterRooms, roomKey, stamp, type Hub, type Room, type Signal } from './model';
import { Outbox } from './outbox';
import { Panel } from './Panel';
import { People } from './People';
import { Conversation } from './Conversation';

// 快速切换设置页时，先等旧实例释放棘轮，再读最新快照。
let released = Promise.resolve();
type ChatProps = {
  session: Session;
  title: string;
  permissions: MemberPermissions;
  targetRoom?: string;
  targetMessageId?: string;
  joinGroupCode?: string;
  onJoinHandled?: () => void;
  onPermissionsChange?: (perms: MemberPermissions) => void;
  onSelfChange?: (user: PublicUser) => void;
  onUnreadTotalChange?: (count: number) => void;
};

export function ChatPage(props: ChatProps) {
  return <SessionChat key={props.session.deviceId} {...props} />;
}

function SessionChat({
  session,
  title,
  permissions,
  targetRoom,
  targetMessageId,
  joinGroupCode,
  onJoinHandled,
  onPermissionsChange,
  onSelfChange,
  onUnreadTotalChange,
}: ChatProps) {
  const [hubBase, setHubBase] = useState<
      Omit<Hub, 'onlineIds' | 'typingMap' | 'connectionStatus'>
    >(),
    [attempt, retry] = useState(0),
    [failure, fail] = useState(''),
    [notice, notify] = useState('');
  const [version, update] = useState(0);
  const [onlineIds, setOnlineIds] = useState<Set<string>>(() => new Set());
  const [typingMap, setTypingMap] = useState<Map<string, Set<string>>>(() => new Map());
  const [connectionStatus, setConnectionStatus] = useState<WsConnectionStatus>('connecting');
  const typingTimers = useRef(new Map<string, number>());

  useEffect(() => {
    let live = true;
    void api
      .presence()
      .then(({ onlineUserIds }) => {
        if (live) setOnlineIds(new Set(onlineUserIds));
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [session.deviceId, attempt]);

  useEffect(() => {
    let live = true,
      socket: ReturnType<typeof connectWebSocket> | undefined;
    const outbox = new Outbox();
    const listeners: Hub['listeners'] = new Set();
    const emit = (event: Signal) => {
      if (live) for (const fn of listeners) fn(event);
    };
    const report = (e: unknown) => {
      if (live) notify(explain(e));
    };
    // 发送确认与同一消息的 WebSocket 通知通常相邻，合并它们触发的目录请求。
    let refreshTimer: number | undefined;
    const refresh = () => {
      if (!live || refreshTimer !== undefined) return;
      refreshTimer = window.setTimeout(() => {
        refreshTimer = undefined;
        if (live) update((v) => v + 1);
      }, 100);
    };
    const markTyping = (rk: string, userId: string) => {
      const timerKey = `${rk}|${userId}`;
      const existing = typingTimers.current.get(timerKey);
      if (existing) window.clearTimeout(existing);
      setTypingMap((prev) => {
        const next = new Map(prev);
        const set = new Set(next.get(rk) ?? []);
        set.add(userId);
        next.set(rk, set);
        return next;
      });
      typingTimers.current.set(
        timerKey,
        window.setTimeout(() => {
          typingTimers.current.delete(timerKey);
          setTypingMap((prev) => {
            const cur = prev.get(rk);
            if (!cur || !cur.has(userId)) return prev;
            const next = new Map(prev);
            const updated = new Set(cur);
            updated.delete(userId);
            if (updated.size === 0) next.delete(rk);
            else next.set(rk, updated);
            return next;
          });
        }, 4200),
      );
    };
    const clearTyping = (rk: string, userId: string) => {
      const timerKey = `${rk}|${userId}`;
      const existing = typingTimers.current.get(timerKey);
      if (existing) {
        window.clearTimeout(existing);
        typingTimers.current.delete(timerKey);
      }
      setTypingMap((prev) => {
        const cur = prev.get(rk);
        if (!cur || !cur.has(userId)) return prev;
        const next = new Map(prev);
        const updated = new Set(cur);
        updated.delete(userId);
        if (updated.size === 0) next.delete(rk);
        else next.set(rk, updated);
        return next;
      });
    };

    // Shell 持有连接；只借用存储方法，并在 api 单例上隔离 dispose 写入的 deviceId。
    const client: typeof api = Object.create(api);
    const opening = released
      .then(async () => {
        if (!live) return;
        const chat = await openMessaging(
          client,
          session.user,
          deviceName(navigator.userAgent),
          (id) => emit({ type: 'remove', id }),
          report,
          { ...session.storage, close: () => undefined },
        );
        if (live) {
          setHubBase({
            outbox,
            chat,
            listeners,
            notify,
            refresh,
            sendTyping: (toUserId) => socket?.typing(toUserId),
            sendGroupTyping: (groupId) => socket?.groupTyping(groupId),
          });
          socket = connectWebSocket(
            session.deviceId,
            (event) => {
              void chat.handleEvent(event).catch(report);
              emit(event);
              if (event.type === 'system.permissions') {
                onPermissionsChange?.(event.data);
                return;
              }
              if (event.type === 'user.updated') {
                if (event.data.userId === session.user.id) {
                  onSelfChange?.({
                    id: event.data.userId,
                    username: event.data.username,
                    avatarId: event.data.avatarId,
                    displayName: event.data.displayName,
                    bio: event.data.bio,
                    role: event.data.role,
                  });
                }
                refresh();
                return;
              }
              if (event.type === 'presence') {
                setOnlineIds((prev) => {
                  const next = new Set(prev);
                  if (event.data.online) next.add(event.data.userId);
                  else next.delete(event.data.userId);
                  return next;
                });
                return;
              }
              if (event.type === 'typing') {
                if (event.data.fromUserId !== session.user.id) {
                  markTyping(event.data.fromUserId, event.data.fromUserId);
                }
                return;
              }
              if (event.type === 'group.typing') {
                if (event.data.fromUserId !== session.user.id) {
                  markTyping(`group:${event.data.groupId}`, event.data.fromUserId);
                }
                return;
              }
              if (event.type === 'message.new') {
                clearTyping(event.data.senderId, event.data.senderId);
                refresh();
                return;
              }
              if (event.type === 'group.message.new') {
                clearTyping(`group:${event.data.groupId}`, event.data.senderId);
                refresh();
                return;
              }
              if (event.type === 'group.session_key') {
                const id = event.data.groupId;
                void chat.groups
                  .syncGroupSessionKeys(id)
                  .then(() => emit({ type: 'keys', id }))
                  .catch(report);
              } else if (event.type === 'device.key_changed')
                notify('设备密钥已变化，请与对方重新核验安全码');
              else if (
                event.type !== 'message.reaction' &&
                event.type !== 'group.message.reaction' &&
                event.type !== 'message.edited' &&
                event.type !== 'group.message.edited' &&
                event.type !== 'pin.updated' &&
                event.type !== 'group.event'
              ) {
                refresh();
              }
            },
            () => {
              void api
                .presence()
                .then(({ onlineUserIds }) => {
                  if (live) setOnlineIds(new Set(onlineUserIds));
                })
                .catch(() => undefined);
              refresh();
              emit({ type: 'refresh' });
            },
            (st) => {
              if (live) setConnectionStatus(st);
            },
          );
        }
        return chat;
      })
      .catch((e) => {
        if (live) fail(explain(e));
      });
    return () => {
      live = false;
      window.clearTimeout(refreshTimer);
      outbox.close();
      socket?.close();
      listeners.clear();
      for (const timer of typingTimers.current.values()) window.clearTimeout(timer);
      typingTimers.current.clear();
      released = opening
        .then(async (chat) => {
          if (chat) await chat.dispose();
        })
        .catch(() => {
          console.error('聊天实例释放失败');
        });
    };
  }, [session.deviceId, attempt]);

  const hub: Hub | undefined = useMemo(
    () => (hubBase ? { ...hubBase, onlineIds, typingMap, connectionStatus } : undefined),
    [hubBase, onlineIds, typingMap, connectionStatus],
  );

  if (!hub)
    return (
      <div className="chat-canvas flex flex-1 items-center justify-center p-5" role="status">
        <div className="tg-glass rounded-2xl border border-border/70 px-6 py-4 text-center shadow-md">
          <p className="text-sm font-medium">{failure || '正在打开会话…'}</p>
          {failure && (
            <Button
              variant="link"
              className="mt-1"
              onClick={() => {
                fail('');
                retry((v) => v + 1);
              }}
            >
              重试
            </Button>
          )}
        </div>
      </div>
    );

  return (
    <>
      <Directory
        hub={hub}
        version={version}
        selfUser={session.user}
        title={title}
        permissions={permissions}
        targetRoom={targetRoom}
        targetMessageId={targetMessageId}
        joinGroupCode={joinGroupCode}
        onJoinHandled={onJoinHandled}
        onUnreadTotalChange={onUnreadTotalChange}
      />
      {notice && <Toast key={notice} message={notice} onClose={() => notify('')} />}
    </>
  );
}

type Entry = Room & { count?: number; autoClearDays?: number | null; time: string | null };
type BuiltinTab = 'all' | 'direct' | 'group';

function Directory({
  hub,
  selfUser,
  version,
  title,
  permissions,
  targetRoom,
  targetMessageId,
  joinGroupCode,
  onJoinHandled,
  onUnreadTotalChange,
}: {
  hub: Hub;
  selfUser: PublicUser;
  version: number;
  title: string;
  permissions: MemberPermissions;
  targetRoom?: string;
  targetMessageId?: string;
  joinGroupCode?: string;
  onJoinHandled?: () => void;
  onUnreadTotalChange?: (count: number) => void;
}) {
  const self = selfUser.id;
  const isAdmin = selfUser.role === 'admin';
  const canCreateGroup = isAdmin || permissions.allowGroupCreate;
  const canStartDirect =
    isAdmin || permissions.allowMemberPrivateChat || permissions.allowMemberAdminChat;

  useLocalRoomMeta();

  const searchInputRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState(
    () => new URLSearchParams(location.hash.split('?')[1] ?? '').get('q') ?? '',
  );
  const [tab, setTab] = useState<BuiltinTab | string>('all');
  const [viewingArchive, setViewingArchive] = useState(false);
  const [folders, setFolders] = useState<ChatFolder[]>([]);
  const [editingFolder, setEditingFolder] = useState<ChatFolder | 'new' | null>(null);
  const [folderMenu, setFolderMenu] = useState<{ folder: ChatFolder; x: number; y: number } | null>(
    null,
  );
  const [draggingFolderId, setDraggingFolderId] = useState<string | null>(null);
  const [roomMenu, setRoomMenu] = useState<{ room: Entry; x: number; y: number } | null>(null);

  function search(value: string) {
    setQuery(value);
    const params = new URLSearchParams(location.hash.split('?')[1] ?? '');
    if (value.trim()) params.set('q', value);
    else params.delete('q');
    const next = params.toString();
    history.replaceState(null, '', location.pathname + '#/chat' + (next ? `?${next}` : ''));
  }

  const [items, setItems] = useState<Entry[]>(),
    [room, select] = useState<Room>(),
    [jumpMsgId, setJumpMsgId] = useState<string>(),
    [dialog, show] = useState<'create' | 'direct' | 'join'>(),
    [joinInput, setJoinInput] = useState(''),
    [error, setError] = useState('');
  const handledJoinRef = useRef('');
  const onJoinHandledRef = useRef(onJoinHandled);
  onJoinHandledRef.current = onJoinHandled;

  function extractJoinCode(raw: string): string {
    const trimmed = raw.trim();
    const match = /[?&]join=([^&#\s]+)/i.exec(trimmed);
    return match ? decodeURIComponent(match[1] ?? '').trim() : trimmed;
  }

  // 支持通过群邀请深链接（#/chat?join=<code>）自动加入并打开目标群聊
  useEffect(() => {
    if (!joinGroupCode || handledJoinRef.current === joinGroupCode) return;
    handledJoinRef.current = joinGroupCode;
    const clearJoin = () => {
      if (onJoinHandledRef.current) onJoinHandledRef.current();
      else history.replaceState(null, '', location.pathname + '#/chat');
    };
    void joinByInvite(joinGroupCode)
      .then((group) => {
        hub.notify(`已加入群聊「${group.name}」`);
        clearJoin();
        select({ id: group.id, name: group.name, group: true });
        hub.refresh();
      })
      .catch((e) => {
        hub.notify(explain(e));
        clearJoin();
      });
  }, [joinGroupCode, hub]);
  const [globalHits, setGlobalHits] = useState<LocalSearchEntry[]>([]);

  // 跨会话本地已解密消息搜索（合并 localStorage 群+私聊索引与 IndexedDB 私聊缓存）
  useEffect(() => {
    const q = query.trim();
    if (!q) {
      setGlobalHits([]);
      return;
    }
    let live = true;
    const fromIndex = searchLocalMessages(q, 20);
    const seen = new Set(fromIndex.map((x) => x.id));
    setGlobalHits(fromIndex);
    void hub.chat.store
      .allMessages()
      .then((cached) => {
        if (!live) return;
        const ql = q.toLowerCase();
        const extra: LocalSearchEntry[] = [];
        for (const c of cached) {
          if (seen.has(c.meta.id)) continue;
          const p = c.payload;
          const text =
            p.type === 'file'
              ? `${p.attachment.filename} ${p.text ?? ''}`
              : 'text' in p && p.text
                ? p.text
                : '';
          if (text.toLowerCase().includes(ql)) {
            extra.push({
              id: c.meta.id,
              roomKey: c.peerId,
              sender: c.meta.senderId === self ? '我' : '',
              text: text.slice(0, 140),
              at: c.meta.createdAt,
            });
          }
        }
        if (extra.length > 0) {
          const merged = [...fromIndex, ...extra]
            .sort((a, b) => Date.parse(b.at) - Date.parse(a.at))
            .slice(0, 20);
          setGlobalHits(merged);
        }
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [query, hub.chat.store, self]);

  const activeRoomRef = useRef<Room | undefined>(room);
  activeRoomRef.current = room;
  const itemsRef = useRef<Entry[] | undefined>(items);
  itemsRef.current = items;

  useEffect(() => {
    let live = true;
    void api
      .folders()
      .then(({ folders: list }) => {
        if (live) setFolders(list);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [version]);

  useEffect(() => {
    let live = true;
    Promise.all([listGroups(), api.conversations()])
      .then(([groups, { conversations, selfPreference }]) => {
        if (!live) return;
        setError('');
        const selfConv = conversations.find((c) => c.peer.id === self);
        const savedPref = selfConv ?? selfPreference;
        const savedEntry: Entry = {
          group: false,
          id: self,
          name: '收藏夹',
          displayName: '收藏夹',
          bio: '仅自己可见的端到端加密备忘录',
          avatarId: selfUser.avatarId,
          peerRole: selfUser.role,
          saved: true,
          time: selfConv?.lastMessageAt ?? null,
          unreadCount: 0,
          pinnedAt: savedPref?.pinnedAt ?? null,
          muted: savedPref?.muted ?? false,
          manualUnread: savedPref?.manualUnread ?? false,
          archived: savedPref?.archived ?? false,
        };
        const merged: Entry[] = [
          savedEntry,
          ...groups.map((g) => ({
            group: true,
            id: g.id,
            name: g.name,
            description: g.description,
            announcement: g.announcement,
            announcementUpdatedAt: g.announcementUpdatedAt,
            announcementUpdatedBy: g.announcementUpdatedBy,
            avatarId: g.avatarId,
            count: g.memberCount,
            autoClearDays: g.autoClearDays,
            muteAll: g.muteAll,
            allowMemberMentionAll: g.allowMemberMentionAll,
            allowMemberEditName: g.allowMemberEditName,
            allowMemberEditDescription: g.allowMemberEditDescription,
            time: g.lastMessageAt,
            unreadCount: g.unreadCount,
            pinnedAt: g.pinnedAt,
            muted: g.muted,
            manualUnread: g.manualUnread,
            archived: g.archived,
          })),
          ...conversations
            .filter((c) => c.peer.id !== self)
            .map((c) => ({
              group: false,
              id: c.peer.id,
              name: userDisplayName(c.peer),
              displayName: c.peer.displayName,
              bio: c.peer.bio,
              avatarId: c.peer.avatarId,
              peerRole: c.peer.role,
              time: c.lastMessageAt,
              unreadCount: c.unreadCount,
              pinnedAt: c.pinnedAt,
              muted: c.muted,
              manualUnread: c.manualUnread,
              archived: c.archived,
            })),
        ];
        merged.sort((a, b) => {
          const pa = a.pinnedAt ? Date.parse(a.pinnedAt) : 0;
          const pb = b.pinnedAt ? Date.parse(b.pinnedAt) : 0;
          if (pb !== pa) return pb - pa;
          const ta = a.time ? Date.parse(a.time) : 0;
          const tb = b.time ? Date.parse(b.time) : 0;
          if (tb !== ta) return tb - ta;
          if (a.saved && !b.saved) return -1;
          if (!a.saved && b.saved) return 1;
          return a.name.localeCompare(b.name, 'zh-CN');
        });
        setItems(merged);
        // 同步当前选中会话的最新资料与未读状态
        select((prev) => {
          if (!prev) return prev;
          const found = merged.find((e) => roomKey(e) === roomKey(prev));
          return found
            ? {
                ...prev,
                name: found.name,
                displayName: found.displayName,
                bio: found.bio,
                description: found.description,
                announcement: found.announcement,
                announcementUpdatedAt: found.announcementUpdatedAt,
                announcementUpdatedBy: found.announcementUpdatedBy,
                avatarId: found.avatarId,
                peerRole: found.peerRole,
                saved: found.saved,
                pinnedAt: found.pinnedAt,
                muted: found.muted,
                manualUnread: found.manualUnread,
                archived: found.archived,
                muteAll: found.muteAll,
                allowMemberMentionAll: found.allowMemberMentionAll,
                allowMemberEditName: found.allowMemberEditName,
                allowMemberEditDescription: found.allowMemberEditDescription,
                unreadCount: found.unreadCount,
              }
            : prev;
        });
      })
      .catch((e) => {
        if (live) setError(explain(e));
      });
    return () => {
      live = false;
    };
  }, [version, self, selfUser.avatarId, selfUser.role]);

  // 上报全局未读数用于动态更新浏览器标签标题 `(N) Seplex`（当前正在浏览的活跃会话不重复计入未读）
  useEffect(() => {
    if (!items) return;
    const activeKey = room && document.visibilityState === 'visible' ? roomKey(room) : '';
    let total = 0;
    for (const item of items) {
      if (item.muted || item.archived) continue;
      if (activeKey && roomKey(item) === activeKey) continue;
      const count = item.unreadCount ?? 0;
      total += count > 0 ? count : item.manualUnread ? 1 : 0;
    }
    onUnreadTotalChange?.(total);
  }, [items, room, onUnreadTotalChange]);

  // 收到后台/非当前会话的新消息时播放轻柔提示音并弹出桌面通知
  useEffect(() => {
    const onSignal = (event: Signal) => {
      if (event.type === 'message.new') {
        if (event.data.senderId === self || event.data.silent) return;
        const rk = event.data.senderId;
        const isCurrentFocused =
          activeRoomRef.current &&
          roomKey(activeRoomRef.current) === rk &&
          document.visibilityState === 'visible' &&
          document.hasFocus();
        if (isCurrentFocused) return;
        const entry = itemsRef.current?.find((e) => roomKey(e) === rk);
        triggerIncomingNotification({
          title: entry?.name ?? '新私聊消息',
          body: '收到一条新的加密消息',
          muted: entry?.muted,
          onFocus: () => {
            if (entry) select(entry);
          },
        });
      } else if (event.type === 'group.message.new') {
        if (event.data.senderId === self || event.data.silent) return;
        const rk = `group:${event.data.groupId}`;
        const isCurrentFocused =
          activeRoomRef.current &&
          roomKey(activeRoomRef.current) === rk &&
          document.visibilityState === 'visible' &&
          document.hasFocus();
        if (isCurrentFocused) return;
        const entry = itemsRef.current?.find((e) => roomKey(e) === rk);
        triggerIncomingNotification({
          title: entry?.name ?? '新群聊消息',
          body: '群聊收到一条新的加密消息',
          muted: entry?.muted,
          onFocus: () => {
            if (entry) select(entry);
          },
        });
      }
    };
    hub.listeners.add(onSignal);
    return () => {
      hub.listeners.delete(onSignal);
    };
  }, [hub, self]);

  // 支持通过拷贝的消息链接（#/chat?room=...&msg=...）自动进入目标会话
  useEffect(() => {
    if (!targetRoom || !items) return;
    const hit = items.find((e) => roomKey(e) === targetRoom);
    if (hit) select(hit);
  }, [targetRoom, items]);

  const activeFolder = folders.find((f) => f.id === tab);
  const archivedItems = useMemo(() => items?.filter((i) => !!i.archived) ?? [], [items]);
  const archivedUnreadCount = useMemo(
    () =>
      archivedItems.reduce(
        (acc, item) => acc + ((item.unreadCount ?? 0) > 0 ? item.unreadCount! : item.manualUnread ? 1 : 0),
        0,
      ),
    [archivedItems],
  );
  const matches = items && filterRooms(items, query);
  const visible = useMemo(() => {
    if (!matches) return undefined;
    const searching = query.trim().length > 0;
    if (viewingArchive && !searching) {
      return matches.filter((item) => !!item.archived);
    }
    const base = searching ? matches : matches.filter((item) => !item.archived);
    if (tab === 'all') return base;
    if (tab === 'direct') return base.filter((item) => !item.group);
    if (tab === 'group') return base.filter((item) => item.group);
    if (activeFolder) {
      const set = new Set(activeFolder.roomKeys);
      return matches.filter((item) => set.has(roomKey(item)));
    }
    return base;
  }, [matches, tab, activeFolder, viewingArchive, query]);

  useEffect(() => {
    if (viewingArchive && archivedItems.length === 0) setViewingArchive(false);
  }, [viewingArchive, archivedItems.length]);

  // 全局快捷键：Ctrl/Cmd+K 聚焦会话搜索，Alt+↑/↓ 切换会话
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        searchInputRef.current?.focus();
        searchInputRef.current?.select();
        return;
      }
      if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
        if (!visible || visible.length === 0) return;
        e.preventDefault();
        const curIdx = room ? visible.findIndex((r) => roomKey(r) === roomKey(room)) : -1;
        const delta = e.key === 'ArrowDown' ? 1 : -1;
        const nextIdx =
          curIdx < 0
            ? delta > 0
              ? 0
              : visible.length - 1
            : (curIdx + delta + visible.length) % visible.length;
        const nextRoom = visible[nextIdx];
        if (nextRoom) select(nextRoom);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [visible, room]);

  // 关闭右键菜单
  useEffect(() => {
    if (!roomMenu && !folderMenu) return;
    const close = () => {
      setRoomMenu(null);
      setFolderMenu(null);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    window.addEventListener('click', close);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('click', close);
      window.removeEventListener('keydown', onKey);
    };
  }, [roomMenu, folderMenu]);

  const nonArchivedItems = items?.filter((i) => !i.archived);
  const directCount = nonArchivedItems?.filter((i) => !i.group).length ?? 0;
  const groupCount = nonArchivedItems?.filter((i) => i.group).length ?? 0;

  function openRoom(r: Entry, targetMsg?: string) {
    select(r);
    setJumpMsgId(targetMsg);
    if ((r.unreadCount ?? 0) > 0 || r.manualUnread) {
      setItems((prev) =>
        prev?.map((item) =>
          roomKey(item) === roomKey(r) ? { ...item, unreadCount: 0, manualUnread: false } : item,
        ),
      );
      if (r.manualUnread) {
        void api.updateRoomPreference(roomKey(r), { manualUnread: false }).catch(() => undefined);
      }
    }
  }

  function enter(r: Room) {
    select(r);
    show(undefined);
    hub.refresh();
  }

  async function togglePinRoom(r: Entry) {
    setRoomMenu(null);
    try {
      await api.updateRoomPreference(roomKey(r), { pinned: !r.pinnedAt });
      hub.notify(r.pinnedAt ? '已取消置顶会话' : '已置顶会话');
      hub.refresh();
    } catch (err) {
      hub.notify(explain(err));
    }
  }

  async function toggleMuteRoom(r: Entry) {
    setRoomMenu(null);
    try {
      await api.updateRoomPreference(roomKey(r), { muted: !r.muted });
      hub.notify(r.muted ? '已恢复消息提醒' : '已开启免打扰');
      hub.refresh();
    } catch (err) {
      hub.notify(explain(err));
    }
  }

  async function toggleArchiveRoom(r: Entry) {
    setRoomMenu(null);
    try {
      await api.updateRoomPreference(roomKey(r), { archived: !r.archived });
      hub.notify(r.archived ? '已从归档移回会话列表' : '已归档该会话');
      hub.refresh();
    } catch (err) {
      hub.notify(explain(err));
    }
  }

  async function persistFolderOrder(nextFolders: ChatFolder[]) {
    const prev = folders;
    setFolders(nextFolders);
    try {
      const res = await api.reorderFolders(nextFolders.map((f) => f.id));
      setFolders(res.folders);
    } catch (err) {
      setFolders(prev);
      hub.notify(explain(err));
    }
  }

  async function moveFolder(folderId: string, delta: -1 | 1) {
    setFolderMenu(null);
    const idx = folders.findIndex((f) => f.id === folderId);
    const targetIdx = idx + delta;
    if (idx < 0 || targetIdx < 0 || targetIdx >= folders.length) return;
    const next = [...folders];
    const [moved] = next.splice(idx, 1);
    next.splice(targetIdx, 0, moved!);
    await persistFolderOrder(next);
  }

  async function deleteFolderDirect(folder: ChatFolder) {
    setFolderMenu(null);
    try {
      await api.deleteFolder(folder.id);
      setFolders((prev) => prev.filter((f) => f.id !== folder.id));
      if (tab === folder.id) setTab('all');
      hub.notify(`已删除分组「${folder.name}」`);
    } catch (err) {
      hub.notify(explain(err));
    }
  }

  async function toggleReadRoom(r: Entry) {
    setRoomMenu(null);
    const hasUnread = (r.unreadCount ?? 0) > 0 || !!r.manualUnread;
    try {
      if (hasUnread) {
        await api.updateRoomPreference(roomKey(r), { manualUnread: false });
        if ((r.unreadCount ?? 0) > 0) {
          if (r.group) {
            const { messages } = await api.groupMessages(r.id, { limit: 1 });
            if (messages[0]) await api.markGroupMessagesRead(r.id, [messages[0].id]);
          } else {
            const { messages } = await api.messages(r.id, { limit: 1 });
            if (messages[0]) await api.markMessagesRead(r.id, [messages[0].id]);
          }
        }
        hub.notify('已标为已读');
      } else {
        await api.updateRoomPreference(roomKey(r), { manualUnread: true });
        hub.notify('已标为未读');
      }
      hub.refresh();
    } catch (err) {
      hub.notify(explain(err));
    }
  }

  return (
    <div className="flex min-h-0 min-w-0 flex-1 overflow-hidden">
      <aside
        className={cn(
          'flex w-full shrink-0 flex-col bg-card md:w-[308px] md:border-r md:border-border/80 lg:w-[340px]',
          room && 'hidden md:flex',
        )}
      >
        {/* 顶栏：标题 + 新建入口（受权限管理开关控制） */}
        <header className="flex h-15 shrink-0 items-center justify-between gap-2 px-4 pt-1">
          <div className="flex min-w-0 items-center gap-2.5">
            <BrandLogo size={28} className="md:hidden" />
            <h1 className="truncate text-[18px] font-semibold tracking-[-0.025em]" title={title}>
              {title}
            </h1>
          </div>
          <div className="flex items-center gap-0.5">
            {canStartDirect && (
              <Button
                variant="ghost"
                className="size-11 min-h-0 min-w-0 rounded-full p-0 text-muted-foreground hover:text-foreground md:size-9"
                aria-label="发起私聊"
                title="发起私聊"
                onClick={() => show('direct')}
              >
                <MessageCirclePlus size={19} />
              </Button>
            )}
            {canCreateGroup && (
              <Button
                variant="ghost"
                className="size-11 min-h-0 min-w-0 rounded-full p-0 text-muted-foreground hover:text-foreground md:size-9"
                aria-label="创建群聊"
                title="创建群聊"
                onClick={() => show('create')}
              >
                <Users size={19} />
              </Button>
            )}
            <Button
              variant="ghost"
              className="size-11 min-h-0 min-w-0 rounded-full p-0 text-muted-foreground hover:text-foreground md:size-9"
              aria-label="通过邀请链接加群"
              title="通过邀请链接加群"
              onClick={() => {
                setJoinInput('');
                show('join');
              }}
            >
              <Link2 size={18} />
            </Button>
            <Button
              variant="ghost"
              className="size-11 min-h-0 min-w-0 rounded-full p-0 text-muted-foreground hover:text-foreground md:size-9"
              aria-label="新建会话分组"
              title="新建会话分组"
              onClick={() => setEditingFolder('new')}
            >
              <FolderPlus size={18} />
            </Button>
          </div>
        </header>

        {/* 网络连接状态条（断网/重连时出现） */}
        {hub.connectionStatus !== 'connected' && (
          <div
            role="status"
            className={cn(
              'mx-3 mb-2 flex items-center gap-2 rounded-xl px-3 py-1.5 text-xs font-medium',
              hub.connectionStatus === 'offline'
                ? 'bg-destructive/12 text-destructive'
                : 'bg-amber-500/14 text-amber-700 dark:text-amber-300',
            )}
          >
            <WifiOff size={13.5} className="shrink-0" />
            <span>
              {hub.connectionStatus === 'offline'
                ? '网络已断开，等待恢复…'
                : hub.connectionStatus === 'reconnecting'
                  ? '连接中断，正在重新连接…'
                  : '正在建立实时连接…'}
            </span>
          </div>
        )}

        {/* 浅灰平涂搜索框 */}
        <div className="px-3 pb-2">
          <div className="flex items-center gap-2 rounded-xl border border-transparent bg-muted/80 px-3 text-muted-foreground transition-all focus-within:border-primary/50 focus-within:bg-background focus-within:ring-2 focus-within:ring-primary/14">
            <Search size={15} className="shrink-0" />
            <input
              ref={searchInputRef}
              aria-label="搜索会话"
              placeholder="搜索会话 (Ctrl+K)"
              className="h-9 min-w-0 flex-1 bg-transparent text-sm text-foreground outline-none placeholder:text-muted-foreground/75"
              value={query}
              onChange={(e) => search(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  search('');
                  e.currentTarget.blur();
                }
              }}
            />
            {query && (
              <button
                type="button"
                className="grid size-6 place-items-center rounded-full text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                aria-label="清除搜索"
                onClick={() => search('')}
              >
                <X size={14} />
              </button>
            )}
          </div>
        </div>

        {/* 分类与自定义分组标签页 */}
        <div
          role="tablist"
          aria-label="会话分类"
          className="no-scrollbar flex shrink-0 items-center gap-1 overflow-x-auto border-b border-border/70 px-3"
        >
          {[
            { id: 'all', label: '全部', count: nonArchivedItems?.length ?? 0 },
            { id: 'direct', label: '私聊', count: directCount },
            { id: 'group', label: '群聊', count: groupCount },
          ].map(({ id, label, count }) => {
            const active = !viewingArchive && tab === id;
            return (
              <button
                key={id}
                role="tab"
                type="button"
                aria-selected={active}
                onClick={() => {
                  setViewingArchive(false);
                  setTab(id);
                }}
                className={cn(
                  'relative flex shrink-0 items-center gap-1.5 px-2.5 py-2.5 text-[13px] font-medium transition-colors',
                  active ? 'text-primary' : 'text-muted-foreground hover:text-foreground',
                )}
              >
                <span>{label}</span>
                {items && count > 0 && (
                  <span
                    className={cn(
                      'text-[11.5px] tabular-nums',
                      active ? 'text-primary/80' : 'text-muted-foreground/75',
                    )}
                  >
                    {count}
                  </span>
                )}
                {active && (
                  <span className="absolute inset-x-2.5 bottom-0 h-[2px] rounded-t-full bg-primary" />
                )}
              </button>
            );
          })}
          {folders.map((folder) => {
            const active = !viewingArchive && tab === folder.id;
            return (
              <div
                key={folder.id}
                draggable
                onDragStart={(e) => {
                  setDraggingFolderId(folder.id);
                  e.dataTransfer.effectAllowed = 'move';
                  e.dataTransfer.setData('text/plain', folder.id);
                }}
                onDragOver={(e) => {
                  if (!draggingFolderId || draggingFolderId === folder.id) return;
                  e.preventDefault();
                  e.dataTransfer.dropEffect = 'move';
                }}
                onDrop={(e) => {
                  e.preventDefault();
                  const sourceId = draggingFolderId ?? e.dataTransfer.getData('text/plain');
                  setDraggingFolderId(null);
                  if (!sourceId || sourceId === folder.id) return;
                  const fromIdx = folders.findIndex((f) => f.id === sourceId);
                  const toIdx = folders.findIndex((f) => f.id === folder.id);
                  if (fromIdx < 0 || toIdx < 0) return;
                  const next = [...folders];
                  const [moved] = next.splice(fromIdx, 1);
                  next.splice(toIdx, 0, moved!);
                  void persistFolderOrder(next);
                }}
                onDragEnd={() => setDraggingFolderId(null)}
                className={cn(
                  'relative flex shrink-0 items-center',
                  draggingFolderId === folder.id && 'opacity-50',
                )}
              >
                <button
                  role="tab"
                  type="button"
                  aria-selected={active}
                  onClick={() => {
                    setViewingArchive(false);
                    setTab(folder.id);
                  }}
                  onDoubleClick={() => setEditingFolder(folder)}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    setRoomMenu(null);
                    const x = Math.min(e.clientX, window.innerWidth - 180);
                    const y = Math.min(e.clientY, window.innerHeight - 176);
                    setFolderMenu({ folder, x: Math.max(8, x), y: Math.max(8, y) });
                  }}
                  title={`${folder.name}（右键管理 · 拖拽排序 · 双击编辑）`}
                  className={cn(
                    'relative flex shrink-0 items-center gap-1.5 px-2.5 py-2.5 text-[13px] font-medium transition-colors',
                    active ? 'text-primary' : 'text-muted-foreground hover:text-foreground',
                  )}
                >
                  <span className="max-w-[96px] truncate">{folder.name}</span>
                  <span
                    className={cn(
                      'text-[11.5px] tabular-nums',
                      active ? 'text-primary/80' : 'text-muted-foreground/75',
                    )}
                  >
                    {folder.roomKeys.length}
                  </span>
                  {active && (
                    <span className="absolute inset-x-2.5 bottom-0 h-[2px] rounded-t-full bg-primary" />
                  )}
                </button>
                {active && (
                  <button
                    type="button"
                    aria-label={`编辑分组 ${folder.name}`}
                    title="编辑分组"
                    onClick={() => setEditingFolder(folder)}
                    className="-ml-1 grid size-5 place-items-center rounded-full text-primary/75 hover:bg-primary/10 hover:text-primary"
                  >
                    <Pencil size={11} />
                  </button>
                )}
              </div>
            );
          })}
        </div>

        {/* 会话列表 */}
        <div
          className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-2 py-2"
          onKeyDown={(e) => {
            if (!['ArrowDown', 'ArrowUp'].includes(e.key)) return;
            const rows = Array.from(
              e.currentTarget.querySelectorAll<HTMLButtonElement>('[data-room]'),
            );
            const i = rows.indexOf(e.target as HTMLButtonElement);
            if (i < 0) return;
            e.preventDefault();
            rows[(i + (e.key === 'ArrowDown' ? 1 : -1) + rows.length) % rows.length]?.focus();
          }}
        >
          {error ? (
            <div
              role="alert"
              className="m-2 rounded-2xl bg-destructive/10 p-3.5 text-sm text-destructive"
            >
              <p>{error}</p>
              <Button variant="link" className="mt-1 px-0" onClick={hub.refresh}>
                <RefreshCw size={14} />
                重试
              </Button>
            </div>
          ) : !items ? (
            <div className="space-y-1.5 p-1" role="status" aria-label="加载会话中…">
              {Array.from({ length: 6 }, (_, i) => (
                <div key={i} className="flex items-center gap-3 rounded-2xl px-2.5 py-2.5">
                  <div className="size-11 shrink-0 animate-pulse rounded-full bg-muted" />
                  <div className="flex-1 space-y-2">
                    <div className="h-3.5 w-28 animate-pulse rounded-full bg-muted" />
                    <div className="h-3 w-40 animate-pulse rounded-full bg-muted/75" />
                  </div>
                </div>
              ))}
            </div>
          ) : visible &&
            visible.length === 0 &&
            globalHits.length === 0 &&
            (viewingArchive || query.trim().length > 0 || tab !== 'all' || archivedItems.length === 0) ? (
            <div className="flex flex-col items-center justify-center px-4 py-12 text-center">
              <div className="grid size-12 place-items-center rounded-2xl bg-muted text-muted-foreground">
                <MessagesSquare size={22} />
              </div>
              <p role="status" className="mt-3 text-sm font-medium text-foreground">
                {query.trim()
                  ? '没有匹配的会话'
                  : activeFolder
                    ? '该分组暂无会话'
                    : tab === 'group'
                      ? '还没有加入群聊'
                      : tab === 'direct'
                        ? '还没有私聊会话'
                        : '暂无会话'}
              </p>
              {activeFolder ? (
                <Button
                  variant="outline"
                  className="mt-4 h-9 rounded-full px-4 text-xs"
                  onClick={() => setEditingFolder(activeFolder)}
                >
                  <Pencil size={14} />
                  管理分组会话
                </Button>
              ) : (
                !query.trim() && (
                  <div className="mt-4 flex flex-wrap justify-center gap-2">
                    {tab !== 'group' && canStartDirect && (
                      <Button
                        variant="outline"
                        className="h-9 rounded-full px-4 text-xs"
                        onClick={() => show('direct')}
                      >
                        <MessageCirclePlus size={15} />
                        发起私聊
                      </Button>
                    )}
                    {tab !== 'direct' && canCreateGroup && (
                      <Button
                        variant="outline"
                        className="h-9 rounded-full px-4 text-xs"
                        onClick={() => show('create')}
                      >
                        <Users size={15} />
                        创建群聊
                      </Button>
                    )}
                  </div>
                )
              )}
            </div>
          ) : (
            <div className="space-y-0.5">
              {/* Telegram 风格已归档会话折叠入口 / 归档视图返回栏 */}
              {!query.trim() && viewingArchive && (
                <div className="mb-1 flex items-center gap-2 rounded-xl bg-muted/60 px-2.5 py-2">
                  <button
                    type="button"
                    aria-label="返回全部会话"
                    onClick={() => setViewingArchive(false)}
                    className="grid size-7 place-items-center rounded-full text-muted-foreground transition-colors hover:bg-card hover:text-foreground"
                  >
                    <ArrowLeft size={16} />
                  </button>
                  <div className="min-w-0 flex-1">
                    <p className="text-[13.5px] font-semibold">已归档会话</p>
                    <p className="text-[11.5px] text-muted-foreground">
                      共 {archivedItems.length} 个会话 · 右键可取消归档
                    </p>
                  </div>
                </div>
              )}

              {!query.trim() && !viewingArchive && tab === 'all' && archivedItems.length > 0 && (
                <button
                  type="button"
                  onClick={() => setViewingArchive(true)}
                  className="mb-1 flex w-full items-center gap-3 rounded-xl px-2.5 py-2 text-left transition-colors hover:bg-[var(--chat-hover)]"
                >
                  <span className="grid size-11 shrink-0 place-items-center rounded-full bg-muted text-muted-foreground">
                    <Archive size={19} />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center justify-between gap-2">
                      <span className="text-[14px] font-semibold text-foreground">
                        已归档会话
                      </span>
                      <span className="flex items-center gap-1 text-[11.5px] text-muted-foreground tabular-nums">
                        {archivedUnreadCount > 0 && (
                          <span className="inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-muted-foreground/30 px-1.5 text-[10.5px] font-semibold text-foreground">
                            {archivedUnreadCount > 99 ? '99+' : archivedUnreadCount}
                          </span>
                        )}
                        <ChevronRight size={14} />
                      </span>
                    </span>
                    <span className="mt-0.5 block truncate text-[12px] text-muted-foreground">
                      {archivedItems
                        .slice(0, 4)
                        .map((item) => item.name)
                        .join('、')}
                      {archivedItems.length > 4 ? ` 等 ${archivedItems.length} 个` : ''}
                    </span>
                  </span>
                </button>
              )}

              {visible?.map((r) => {
                const rk = roomKey(r);
                const active = !!room && roomKey(room) === rk;
                const online = !r.group && !r.saved && hub.onlineIds.has(r.id);
                const typingUsers = hub.typingMap.get(rk);
                const isTyping = !!typingUsers && typingUsers.size > 0;
                const draft = getDraft(rk);
                const preview = getRoomPreview(rk);
                const unread =
                  active && document.visibilityState === 'visible' ? 0 : (r.unreadCount ?? 0);
                const showUnread = unread > 0 || (!!r.manualUnread && !active);

                return (
                  <button
                    data-room
                    type="button"
                    key={rk}
                    aria-current={active ? 'true' : undefined}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      const x = Math.min(e.clientX, window.innerWidth - 196);
                      const y = Math.min(e.clientY, window.innerHeight - 168);
                      setRoomMenu({ room: r, x: Math.max(8, x), y: Math.max(8, y) });
                    }}
                    className={cn(
                      'relative flex w-full items-center gap-3 rounded-xl px-2.5 py-2.5 text-left transition-colors',
                      active
                        ? 'bg-[var(--chat-active)] text-[var(--chat-active-fg)] before:absolute before:top-2.5 before:bottom-2.5 before:left-0 before:w-[3px] before:rounded-r-full before:bg-primary'
                        : 'hover:bg-[var(--chat-hover)]',
                    )}
                    onClick={() => openRoom(r)}
                  >
                    <span className="relative shrink-0">
                      {r.saved ? (
                        <span className="grid size-11 place-items-center rounded-full bg-gradient-to-br from-sky-500 to-blue-600 text-white shadow-xs">
                          <Bookmark size={20} strokeWidth={2.1} />
                        </span>
                      ) : (
                        <EntityAvatar
                          seed={r.id}
                          name={r.name}
                          avatarId={r.avatarId}
                          group={r.group}
                          size="md"
                        />
                      )}
                      {online && (
                        <span
                          aria-label="在线"
                          className="absolute right-0 bottom-0 size-3 rounded-full bg-emerald-500 ring-2 ring-card"
                        />
                      )}
                    </span>

                    <span className="min-w-0 flex-1">
                      <span className="flex items-center justify-between gap-2">
                        <span className="flex min-w-0 items-center gap-1">
                          <span
                            className={cn(
                              'truncate text-[14.5px]',
                              active ? 'font-semibold' : 'font-medium',
                            )}
                          >
                            {r.name}
                          </span>
                          {r.muted && (
                            <BellOff
                              size={12}
                              aria-label="已免打扰"
                              className="shrink-0 text-muted-foreground/75"
                            />
                          )}
                        </span>
                        <span
                          className={cn(
                            'shrink-0 text-[11.5px] tabular-nums',
                            active ? 'text-[var(--chat-active-sub)]' : 'text-muted-foreground/85',
                          )}
                        >
                          {r.time ? stamp(r.time) : ''}
                        </span>
                      </span>

                      <span className="mt-0.5 flex items-center justify-between gap-2">
                        <span
                          className={cn(
                            'min-w-0 flex-1 truncate text-[12.5px]',
                            isTyping
                              ? 'font-medium text-primary'
                              : active
                                ? 'text-[var(--chat-active-sub)]'
                                : 'text-muted-foreground',
                          )}
                        >
                          {isTyping ? (
                            r.group ? '有人正在输入…' : '正在输入…'
                          ) : draft ? (
                            <>
                              <span className="font-medium text-destructive">草稿: </span>
                              <span>{draft}</span>
                            </>
                          ) : preview ? (
                            r.group && preview.sender ? (
                              <>
                                <span className="font-medium text-foreground/80">
                                  {preview.sender}:{' '}
                                </span>
                                <span>{preview.text}</span>
                              </>
                            ) : (
                              preview.text
                            )
                          ) : r.saved ? (
                            '个人加密备忘录'
                          ) : r.group ? (
                            `${r.count ?? 0} 名成员${r.autoClearDays ? ` · ${r.autoClearDays} 天清空` : ''}`
                          ) : r.time ? (
                            '私聊对话'
                          ) : (
                            '暂无消息'
                          )}
                        </span>

                        <span className="flex shrink-0 items-center gap-1">
                          {getRoomMentions(rk).length > 0 && (
                            <span
                              title="有新的 @提及"
                              aria-label="有新的提及"
                              className="inline-flex size-[19px] items-center justify-center rounded-full bg-primary text-[11px] font-bold text-primary-foreground"
                            >
                              @
                            </span>
                          )}
                          {r.pinnedAt && !showUnread && (
                            <Pin
                              size={12}
                              aria-label="已置顶"
                              className="rotate-45 text-muted-foreground/75"
                            />
                          )}
                          {showUnread && (
                            <span
                              className={cn(
                                'inline-flex h-[19px] min-w-[19px] items-center justify-center rounded-full px-1.5 text-[11px] font-semibold tabular-nums',
                                r.muted
                                  ? 'bg-muted-foreground/30 text-muted-foreground'
                                  : 'bg-primary text-primary-foreground',
                              )}
                            >
                              {unread > 0 ? (unread > 99 ? '99+' : unread) : ''}
                            </span>
                          )}
                        </span>
                      </span>
                    </span>
                  </button>
                );
              })}

              {/* 跨会话本地已解密聊天记录搜索结果 */}
              {query.trim() && globalHits.length > 0 && (
                <div className="mt-3 border-t border-border/70 pt-2.5">
                  <p className="px-2.5 pb-1.5 text-[11.5px] font-semibold text-muted-foreground">
                    本地聊天记录（{globalHits.length}）
                  </p>
                  <div className="space-y-0.5">
                    {globalHits.map((hit) => {
                      const targetEntry = items?.find((e) => roomKey(e) === hit.roomKey);
                      return (
                        <button
                          key={`${hit.roomKey}-${hit.id}`}
                          type="button"
                          onClick={() => {
                            if (targetEntry) {
                              openRoom(targetEntry, hit.id);
                            }
                          }}
                          className="flex w-full flex-col gap-0.5 rounded-xl px-2.5 py-2 text-left transition-colors hover:bg-[var(--chat-hover)]"
                        >
                          <span className="flex items-center justify-between gap-2 text-xs">
                            <span className="truncate font-medium text-foreground">
                              {targetEntry?.name ?? '历史会话'}
                            </span>
                            <span className="shrink-0 text-[11px] tabular-nums text-muted-foreground">
                              {stamp(hit.at)}
                            </span>
                          </span>
                          <span className="truncate text-xs text-muted-foreground">
                            {hit.sender ? `${hit.sender}: ` : ''}
                            {hit.text}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      </aside>

      <div className={cn('flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden', !room && 'hidden md:flex')}>
        <GlobalAudioBar
          onLocate={(targetRk, msgId) => {
            const target = items?.find((e) => roomKey(e) === targetRk);
            if (target) openRoom(target, msgId);
          }}
        />
        {room ? (
          <Conversation
            key={roomKey(room)}
            room={room}
            rooms={items ?? []}
            hub={hub}
            selfUser={selfUser}
            permissions={permissions}
            targetMessageId={
              jumpMsgId ?? (targetRoom === roomKey(room) ? targetMessageId : undefined)
            }
            onOpenDirect={(peer) => {
              const existing = items?.find((e) => !e.group && e.id === peer.id);
              if (existing) openRoom(existing);
              else enter({ ...peer, group: false });
            }}
            back={() => select(undefined)}
          />
        ) : (
          <div className="chat-canvas flex min-w-0 flex-1 flex-col items-center justify-center p-8 text-center">
            <div className="tg-glass tg-animate-pop tg-float max-w-sm rounded-[26px] border border-border/60 px-8 py-9">
              <div className="mx-auto grid size-16 place-items-center rounded-[22px] bg-primary/14 text-primary">
                <MessagesSquare size={30} strokeWidth={1.7} />
              </div>
              <h2 className="mt-4 text-lg font-semibold">选择一个会话开始聊天</h2>
              <p className="mt-1.5 text-sm leading-6 text-muted-foreground">
                从左侧选择现有会话、使用快捷键 Ctrl+K 搜索，或发起新的私聊与群聊对话。
              </p>
              <div className="mt-6 flex flex-wrap justify-center gap-2.5">
                {canStartDirect && (
                  <Button className="rounded-full px-5" onClick={() => show('direct')}>
                    <MessageCirclePlus size={17} />
                    发起私聊
                  </Button>
                )}
                {canCreateGroup && (
                  <Button
                    variant="outline"
                    className="rounded-full px-5"
                    onClick={() => show('create')}
                  >
                    <Users size={17} />
                    创建群聊
                  </Button>
                )}
              </div>
            </div>
          </div>
        )}
      </div>

      {/* 会话列表右键菜单 */}
      {roomMenu && (
        <div
          role="menu"
          aria-label="会话操作菜单"
          style={{ left: roomMenu.x, top: roomMenu.y }}
          className="tg-animate-menu tg-menu-shadow fixed z-50 w-46 rounded-2xl border border-border/75 bg-popover/96 p-1.5 backdrop-blur-xl"
          onClick={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            role="menuitem"
            className="flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-[13.5px] transition-colors hover:bg-muted"
            onClick={() => void togglePinRoom(roomMenu.room)}
          >
            {roomMenu.room.pinnedAt ? <PinOff size={15} /> : <Pin size={15} />}
            <span>{roomMenu.room.pinnedAt ? '取消置顶' : '置顶会话'}</span>
          </button>
          <button
            type="button"
            role="menuitem"
            className="flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-[13.5px] transition-colors hover:bg-muted"
            onClick={() => void toggleMuteRoom(roomMenu.room)}
          >
            {roomMenu.room.muted ? <Bell size={15} /> : <BellOff size={15} />}
            <span>{roomMenu.room.muted ? '取消免打扰' : '开启免打扰'}</span>
          </button>
          <button
            type="button"
            role="menuitem"
            className="flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-[13.5px] transition-colors hover:bg-muted"
            onClick={() => void toggleReadRoom(roomMenu.room)}
          >
            {(roomMenu.room.unreadCount ?? 0) > 0 || roomMenu.room.manualUnread ? (
              <>
                <CheckCheck size={15} />
                <span>标为已读</span>
              </>
            ) : (
              <>
                <MailOpen size={15} />
                <span>标为未读</span>
              </>
            )}
          </button>
          <button
            type="button"
            role="menuitem"
            className="flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-[13.5px] transition-colors hover:bg-muted"
            onClick={() => void toggleArchiveRoom(roomMenu.room)}
          >
            {roomMenu.room.archived ? (
              <>
                <ArchiveRestore size={15} />
                <span>取消归档</span>
              </>
            ) : (
              <>
                <Archive size={15} />
                <span>归档会话</span>
              </>
            )}
          </button>
        </div>
      )}

      {/* 自定义分组右键菜单 */}
      {folderMenu && (() => {
        const idx = folders.findIndex((f) => f.id === folderMenu.folder.id);
        return (
          <div
            role="menu"
            aria-label="分组操作菜单"
            style={{ left: folderMenu.x, top: folderMenu.y }}
            className="tg-animate-menu tg-menu-shadow fixed z-50 w-44 rounded-2xl border border-border/75 bg-popover/96 p-1.5 backdrop-blur-xl"
            onClick={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              role="menuitem"
              className="flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-[13.5px] transition-colors hover:bg-muted"
              onClick={() => {
                const target = folderMenu.folder;
                setFolderMenu(null);
                setEditingFolder(target);
              }}
            >
              <Pencil size={15} />
              <span>编辑分组</span>
            </button>
            <button
              type="button"
              role="menuitem"
              disabled={idx <= 0}
              className="flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-[13.5px] transition-colors hover:bg-muted disabled:opacity-40"
              onClick={() => void moveFolder(folderMenu.folder.id, -1)}
            >
              <ArrowLeft size={15} />
              <span>向左移动</span>
            </button>
            <button
              type="button"
              role="menuitem"
              disabled={idx < 0 || idx >= folders.length - 1}
              className="flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-[13.5px] transition-colors hover:bg-muted disabled:opacity-40"
              onClick={() => void moveFolder(folderMenu.folder.id, 1)}
            >
              <ArrowRight size={15} />
              <span>向右移动</span>
            </button>
            <button
              type="button"
              role="menuitem"
              className="flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-[13.5px] text-destructive transition-colors hover:bg-destructive/10"
              onClick={() => void deleteFolderDirect(folderMenu.folder)}
            >
              <Trash2 size={15} />
              <span>删除分组</span>
            </button>
          </div>
        );
      })()}

      {/* 自定义分组弹窗 */}
      {editingFolder && (
        <FolderModal
          folder={editingFolder === 'new' ? undefined : editingFolder}
          rooms={items ?? []}
          onClose={() => setEditingFolder(null)}
          onSaved={(saved) => {
            setEditingFolder(null);
            setFolders((prev) => {
              const exists = prev.some((f) => f.id === saved.id);
              return exists ? prev.map((f) => (f.id === saved.id ? saved : f)) : [...prev, saved];
            });
            setTab(saved.id);
            hub.notify('会话分组已保存');
          }}
          onDeleted={(id) => {
            setEditingFolder(null);
            setFolders((prev) => prev.filter((f) => f.id !== id));
            if (tab === id) setTab('all');
            hub.notify('会话分组已删除');
          }}
        />
      )}

      {(dialog === 'create' || dialog === 'direct') && (
        <People
          mode={dialog}
          self={self}
          selfRole={selfUser.role}
          permissions={permissions}
          close={() => show(undefined)}
          enter={enter}
        />
      )}

      {dialog === 'join' && (
        <Panel
          title="通过邀请链接加入群聊"
          hint="粘贴群主或群管理员分享的完整邀请链接，或直接输入邀请码。"
          label="加入群聊"
          disabled={!extractJoinCode(joinInput)}
          close={() => show(undefined)}
          submit={async () => {
            const code = extractJoinCode(joinInput);
            const group = await joinByInvite(code);
            hub.notify(`已加入群聊「${group.name}」`);
            enter({ id: group.id, name: group.name, group: true });
          }}
        >
          <Input
            aria-label="群邀请链接或邀请码"
            placeholder="例如：https://.../chat?join=... 或邀请码"
            value={joinInput}
            onChange={(e) => setJoinInput(e.target.value)}
            autoFocus
          />
        </Panel>
      )}
    </div>
  );
}

function FolderModal({
  folder,
  rooms,
  onClose,
  onSaved,
  onDeleted,
}: {
  folder?: ChatFolder;
  rooms: Entry[];
  onClose: () => void;
  onSaved: (folder: ChatFolder) => void;
  onDeleted: (id: string) => void;
}) {
  const [name, setName] = useState(folder?.name ?? '');
  const [selected, setSelected] = useState<Set<string>>(() => new Set(folder?.roomKeys ?? []));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  function toggle(rk: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(rk)) next.delete(rk);
      else next.add(rk);
      return next;
    });
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!name.trim() || busy) return;
    setBusy(true);
    setError('');
    try {
      const payload = { name: name.trim(), roomKeys: [...selected] };
      const res = folder
        ? await api.updateFolder(folder.id, payload)
        : await api.createFolder(payload);
      onSaved(res.folder);
    } catch (err) {
      setError(explain(err));
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    if (!folder || busy) return;
    setBusy(true);
    setError('');
    try {
      await api.deleteFolder(folder.id);
      onDeleted(folder.id);
    } catch (err) {
      setError(explain(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={folder ? '编辑会话分组' : '新建会话分组'}
      className="fixed inset-0 z-50 grid place-items-center bg-black/45 p-4 backdrop-blur-[2px]"
      onClick={onClose}
    >
      <form
        onSubmit={(e) => void submit(e)}
        onClick={(e) => e.stopPropagation()}
        className="tg-animate-pop tg-dialog-shadow flex max-h-[82dvh] w-full max-w-md flex-col overflow-hidden rounded-[22px] border border-border/75 bg-card"
      >
        <div className="flex items-center justify-between border-b border-border/75 px-5 py-3.5">
          <h2 className="text-[15.5px] font-semibold">
            {folder ? '编辑会话分组' : '新建会话分组'}
          </h2>
          <Button
            type="button"
            variant="ghost"
            aria-label="关闭"
            className="size-8 min-h-0 min-w-0 rounded-full p-0"
            onClick={onClose}
          >
            <X size={16} />
          </Button>
        </div>

        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-5">
          {error && (
            <p role="alert" className="rounded-xl bg-destructive/10 px-3 py-2 text-xs text-destructive">
              {error}
            </p>
          )}
          <div className="space-y-1.5">
            <label htmlFor="folder-name" className="text-xs font-medium text-muted-foreground">
              分组名称
            </label>
            <Input
              id="folder-name"
              autoFocus
              maxLength={32}
              placeholder="例如：工作、项目、置顶关注"
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </div>

          <div className="space-y-1.5">
            <p className="text-xs font-medium text-muted-foreground">
              包含的会话（已选 {selected.size}）
            </p>
            <div className="max-h-60 space-y-1 overflow-y-auto rounded-xl border border-border/70 p-2">
              {rooms.length === 0 ? (
                <p className="py-6 text-center text-xs text-muted-foreground">暂无可选会话</p>
              ) : (
                rooms.map((r) => {
                  const rk = roomKey(r);
                  const checked = selected.has(rk);
                  return (
                    <label
                      key={rk}
                      className={cn(
                        'flex cursor-pointer items-center gap-2.5 rounded-lg px-2.5 py-2 text-sm transition-colors',
                        checked ? 'bg-accent text-accent-foreground' : 'hover:bg-muted/70',
                      )}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggle(rk)}
                        className="size-4 accent-primary"
                      />
                      <span className="truncate font-medium">{r.name}</span>
                      <span className="ml-auto text-[11px] text-muted-foreground">
                        {r.saved ? '收藏夹' : r.group ? '群聊' : '私聊'}
                      </span>
                    </label>
                  );
                })
              )}
            </div>
          </div>
        </div>

        <div className="flex items-center justify-between gap-2 border-t border-border/75 px-5 py-3">
          {folder ? (
            <Button
              type="button"
              variant="ghost"
              disabled={busy}
              className="h-9 min-h-0 rounded-xl px-3 text-xs text-destructive hover:bg-destructive/10"
              onClick={() => void remove()}
            >
              <Trash2 size={14} />
              删除分组
            </Button>
          ) : (
            <span />
          )}
          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="ghost"
              className="h-9 min-h-0 rounded-xl px-3.5 text-xs"
              onClick={onClose}
            >
              取消
            </Button>
            <Button
              type="submit"
              disabled={busy || !name.trim()}
              className="h-9 min-h-0 rounded-xl px-4 text-xs"
            >
              {busy ? '保存中…' : '保存'}
            </Button>
          </div>
        </div>
      </form>
    </div>
  );
}
