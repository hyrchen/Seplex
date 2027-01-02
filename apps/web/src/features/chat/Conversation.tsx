import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  GROUP_ANNOUNCEMENT_MAX,
  type GroupDetail,
  type GroupSystemEvent,
  type MemberPermissions,
  type PinnedMessageInfo,
  type PublicUser,
  type UserRole,
} from '@seplex/shared';
import {
  AlertCircle,
  ArrowDown,
  ArrowLeft,
  AtSign,
  Bookmark,
  Calendar,
  ChevronDown,
  ChevronUp,
  Clock,
  Copy,
  Ellipsis,
  Forward,
  Info,
  List,
  Loader2,
  Megaphone,
  MessageSquare,
  PanelRight,
  Pencil,
  Pin,
  RotateCcw,
  Search,
  ShieldCheck,
  Trash2,
  Undo2,
  WifiOff,
  X,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { EntityAvatar } from '@/components/ui/entity-avatar';
import { Textarea } from '@/components/ui/textarea';
import { api } from '@/lib/device';
import { explain, formatDateTime, userDisplayName } from '@/lib/account';
import {
  addRoomMention,
  clearRoomPreview,
  dismissAnnouncement,
  getDismissedAnnouncement,
  getRoomMentions,
  getUserTrustState,
  indexLocalMessage,
  removeLocalIndexedMessage,
  removeRoomMention,
  setRoomPreview,
  useLocalRoomMeta,
} from '@/lib/chat-prefs';
import { ApiError } from '@/core/api';
import type { Payload, ReplyQuote } from '@/core/messaging';
import { cn } from '@/lib/utils';
import { updateGroup as patchGroup } from './groups';
import {
  HistoryRequests,
  applyReactionEvent,
  canUseMentionAll,
  hasMentionAllText,
  merge,
  payloadPreview,
  roomKey,
  stripMarkdownPreview,
  tombstone,
  terminalEvent,
  type Terminal,
  deadline,
  type Message,
  type Room,
  type Hub,
  type Signal,
} from './model';
import { Markdown } from './Markdown';
import { RoomInfoPanel } from './People';
import { Verify } from './Verify';
import { MessageBubble } from './MessageBubble';
import { Composer } from './Composer';
import {
  Content,
  copyVisualImageToClipboard,
  downloadVisualMedia,
  isRasterImage,
  type ConversationGallery,
  type VisualMedia,
} from './Media';
import { Panel } from './Panel';
import {
  EditHistoryModal,
  ForwardModal,
  MessageContextMenu,
  MessageInfoModal,
  PinnedMessagesModal,
  RepliesModal,
  UserProfileModal,
  type ContextMenuState,
  type ForwardItem,
} from './MessageActions';

function LocalPreview({ file }: { file: File }) {
  const [url, setUrl] = useState('');
  useEffect(() => {
    if (!isRasterImage(file)) return;
    const src = URL.createObjectURL(file);
    setUrl(src);
    return () => URL.revokeObjectURL(src);
  }, [file]);
  return url ? (
    <img src={url} alt={file.name} className="max-h-48 max-w-full rounded-lg object-contain" />
  ) : (
    <span className="break-all">{file.name}</span>
  );
}

function dayKey(iso: string): string {
  const d = new Date(iso);
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
}

function dayLabel(iso: string): string {
  const d = new Date(iso);
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const target = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const diff = Math.round((today - target) / 86400000);
  if (diff === 0) return '今天';
  if (diff === 1) return '昨天';
  if (d.getFullYear() === now.getFullYear()) return `${d.getMonth() + 1} 月 ${d.getDate()} 日`;
  return `${d.getFullYear()} 年 ${d.getMonth() + 1} 月 ${d.getDate()} 日`;
}

function timeOnly(iso: string): string {
  const d = new Date(iso);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`;
}

function isSameCluster(a?: Message, b?: Message): boolean {
  if (!a || !b) return false;
  if (a.status === 'recalled' || a.status === 'destroyed') return false;
  if (b.status === 'recalled' || b.status === 'destroyed') return false;
  if (a.senderId !== b.senderId) return false;
  if (dayKey(a.createdAt) !== dayKey(b.createdAt)) return false;
  return Math.abs(Date.parse(b.createdAt) - Date.parse(a.createdAt)) <= 5 * 60 * 1000;
}

export function Conversation({
  hub,
  selfUser,
  room,
  rooms,
  permissions,
  targetMessageId,
  onOpenDirect,
  back,
}: {
  hub: Hub;
  selfUser: PublicUser;
  room: Room;
  rooms: Room[];
  permissions: MemberPermissions;
  targetMessageId?: string;
  onOpenDirect?: (peer: Omit<Room, 'group'>) => void;
  back: () => void;
}) {
  const { chat } = hub;
  const self = selfUser.id;
  const isAdmin = selfUser.role === 'admin';
  const localMetaTick = useLocalRoomMeta();

  const [group, detail] = useState<GroupDetail>(),
    [messages, set] = useState<Message[]>([]),
    [error, fail] = useState(''),
    [verify, show] = useState(false),
    [infoOpen, setInfoOpen] = useState(false),
    [infoModalOpen, setInfoModalOpen] = useState(false),
    [showJump, setShowJump] = useState(false);
  const [revision, keys] = useState(0),
    [ready, loaded] = useState(false),
    [cursor, older] = useState<string>(),
    [loading, busy] = useState(false),
    [resolvedPayloads, setResolvedPayloads] = useState<Map<string, Payload>>(() => new Map());

  // 头像、昵称、简介、角色与设备列表映射（用于聊天页双方头像、名片弹窗、私聊权限与核验标记）
  const [userDirectory, setUserDirectory] = useState<
    Map<
      string,
      {
        username: string;
        displayName: string | null;
        bio: string | null;
        avatarId: string | null;
        role: UserRole;
        devices: Array<{ id: string; identityKey: string }>;
      }
    >
  >(() => new Map());

  // 置顶消息、群动态时间线、乐观发送队列、会话内搜索、滚动日期浮标、未读分割线、@提及与底部新消息计数
  const [pins, setPins] = useState<PinnedMessageInfo[]>([]),
    [groupEvents, setGroupEvents] = useState<GroupSystemEvent[]>([]),
    [pendingMsgs, setPendingMsgs] = useState(() => hub.outbox.list(roomKey(room))),
    [unreadMentions, setUnreadMentions] = useState<string[]>(() => getRoomMentions(roomKey(room))),
    [detailsTarget, setDetailsTarget] = useState<Message>(),
    [profileUserId, setProfileUserId] = useState<string>(),
    [verifyTarget, setVerifyTarget] = useState<{ id: string; name: string }>(),
    [pinIdx, setPinIdx] = useState(0),
    [pinsModalOpen, setPinsModalOpen] = useState(false),
    [announcementModalOpen, setAnnouncementModalOpen] = useState(false),
    [announcementEditing, setAnnouncementEditing] = useState(false),
    [announcementPreview, setAnnouncementPreview] = useState(false),
    [announcementDraft, setAnnouncementDraft] = useState(''),
    [dismissedAnnouncement, setDismissedAnnouncement] = useState<string | null>(() =>
      getDismissedAnnouncement(roomKey(room)),
    ),
    [searchOpen, setSearchOpen] = useState(false),
    [searchTerm, setSearchTerm] = useState(''),
    [searchSender, setSearchSender] = useState(''),
    [searchIdx, setSearchIdx] = useState(0),
    [loadingOlderForSearch, setLoadingOlderForSearch] = useState(false),
    [dateJumpOpen, setDateJumpOpen] = useState(false),
    [dateJumpValue, setDateJumpValue] = useState(() => new Date().toISOString().slice(0, 10)),
    [stickyDate, setStickyDate] = useState(''),
    [showStickyDate, setShowStickyDate] = useState(false),
    [unreadBelow, setUnreadBelow] = useState(0);
  const initialUnreadRef = useRef(room.unreadCount ?? 0);
  const [firstUnreadId, setFirstUnreadId] = useState('');
  const unreadResolvedRef = useRef(false);
  const stickyTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const searchLoadAbortRef = useRef(false);

  // 回复 / 编辑 / 二级菜单 / 转发 / 多选 / 编辑历史 / 回复抽屉 / 撤回弹窗状态
  const [replyTo, setReplyTo] = useState<ReplyQuote>(),
    [editing, setEditing] = useState<{ message: Message; payload: Payload }>(),
    [menu, setMenu] = useState<ContextMenuState>(),
    [recallTarget, setRecallTarget] = useState<Message>(),
    [editHistoryTarget, setEditHistoryTarget] = useState<{ message: Message; payload?: Payload }>(),
    [forwardItems, setForwardItems] = useState<ForwardItem[]>(),
    [repliesTarget, setRepliesTarget] = useState<{ message: Message; payload?: Payload }>(),
    [selecting, setSelecting] = useState(false),
    [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set()),
    [highlightedId, setHighlightedId] = useState('');
  const lastSelectedIdRef = useRef<string | null>(null);

  const removed = useRef(new Map<string, Terminal>()),
    local = useRef(new Map<string, Payload>()),
    reportedReads = useRef(new Set<string>()),
    active = useRef(true),
    highlightTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const box = useRef<HTMLDivElement>(null),
    list = useRef<HTMLDivElement>(null),
    pinned = useRef(true),
    anchor = useRef<number | null>(null);
  const [history] = useState(() => new HistoryRequests());
  const [historyError, setHistoryError] = useState('');
  const detailVersion = useRef(0);
  const visibleError = historyError || error;
  const syncVersion = useRef(0);
  const cursorRef = useRef<string | undefined>(undefined);
  cursorRef.current = cursor;
  const messagesRef = useRef<Message[]>(messages);
  messagesRef.current = messages;

  const expectedPinRoomKey = room.group
    ? `group:${room.id}`
    : room.id === self
      ? `saved:${self}`
      : `dm:${[self, room.id].sort().join(':')}`;

  const loadDirectory = useCallback(() => {
    void chat
      .directory()
      .then((res) => {
        if (!active.current) return;
        const next = new Map<
          string,
          {
            username: string;
            displayName: string | null;
            bio: string | null;
            avatarId: string | null;
            role: UserRole;
            devices: Array<{ id: string; identityKey: string }>;
          }
        >();
        for (const u of res.users) {
          next.set(u.id, {
            username: u.username,
            displayName: u.displayName,
            bio: u.bio,
            avatarId: u.avatarId,
            role: u.role,
            devices: u.devices.map((d) => ({ id: d.id, identityKey: d.identityKey })),
          });
        }
        setUserDirectory(next);
      })
      .catch(() => {
        // 头像目录加载失败时退回字母头像，不阻塞消息主流程
      });
  }, [chat]);

  const loadPins = useCallback(() => {
    const req = room.group ? api.groupPins(room.id) : api.conversationPins(room.id);
    void req
      .then(({ pins: list }) => {
        if (!active.current) return;
        setPins(list);
        setPinIdx(0);
      })
      .catch(() => undefined);
  }, [room.group, room.id]);

  const loadGroupEvents = useCallback(() => {
    if (!room.group) return;
    void api
      .groupEvents(room.id)
      .then(({ events }) => {
        if (active.current) setGroupEvents(events);
      })
      .catch(() => undefined);
  }, [room.group, room.id]);

  const gone = useCallback((id: string, status: Terminal = 'destroyed') => {
    if (removed.current.get(id) === 'recalled' || removed.current.get(id) === status) return;
    removed.current.set(id, status);
    local.current.delete(id);
    removeLocalIndexedMessage(id);
    setResolvedPayloads((prev) => {
      if (!prev.has(id)) return prev;
      const next = new Map(prev);
      next.delete(id);
      return next;
    });
    set((old) =>
      old.some((m) => m.id === id) ? old.map((m) => (m.id === id ? tombstone(m, status) : m)) : old,
    );
  }, []);

  const recordPayload = useCallback((id: string, payload: Payload) => {
    setResolvedPayloads((prev) => {
      if (prev.get(id) === payload) return prev;
      const next = new Map(prev);
      next.set(id, payload);
      return next;
    });
  }, []);

  function leave() {
    hub.refresh();
    back();
  }
  function report(e: unknown) {
    if (!active.current) return;
    if (room.group && e instanceof ApiError && e.status === 404) leave();
    else fail(explain(e));
  }
  function updateGroup() {
    if (!room.group) return;
    const token = ++detailVersion.current;
    void api
      .group(room.id)
      .then((r) => {
        if (active.current && token === detailVersion.current) detail(r.group);
      })
      .catch((e) => {
        if (token === detailVersion.current) report(e);
      });
  }

  const load = useCallback(
    async (before?: string, reset = false) => {
      if (before) busy(true);
      const request = history.start(reset, !!before);
      try {
        const page = room.group
          ? (await api.groupMessages(room.id, { before })).messages
          : (await api.messages(room.id, { before })).messages;
        if (!active.current) return;
        const mode = request.accept();
        if (mode === 'ignore') return;
        const replace = mode === 'replace';
        const now = Date.now(),
          valid: Message[] = [];
        for (const m of page) {
          const isTombstone = m.status === 'recalled' || m.status === 'destroyed';
          if (!isTombstone && deadline(m) <= now) {
            removed.current.set(m.id, 'destroyed');
            valid.push(tombstone(m, 'destroyed'));
          } else valid.push(m);
        }
        if (before && box.current)
          anchor.current = box.current.scrollHeight - box.current.scrollTop;
        if (before || replace) older(page.length === 50 ? page.at(-1)?.createdAt : undefined);
        set((old) => {
          const base = replace ? [] : old;
          const current = new Map(base.map((m) => [m.id, m]));
          return merge(
            base,
            valid.map((m) => {
              const prev = current.get(m.id);
              if (!prev) return m;
              const readCount = Math.max(prev.readCount, m.readCount);
              // 编辑版本号、回复数、回应列表均以服务端最新元数据为准
              if (m.editCount > prev.editCount) {
                local.current.delete(m.id);
                return { ...m, readCount };
              }
              return prev.revealedAt || prev.revealedAt === m.revealedAt
                ? {
                    ...prev,
                    readCount,
                    replyCount: m.replyCount,
                    reactions: m.reactions,
                    editedAt: m.editedAt,
                    editCount: m.editCount,
                  }
                : { ...m, readCount };
            }),
            removed.current,
          );
        });
        loaded(true);
        setHistoryError('');
      } catch (e) {
        if (!active.current || !request.canReport()) return;
        if (room.group && e instanceof ApiError && e.status === 404) leave();
        else setHistoryError(explain(e));
      } finally {
        if (before) busy(false);
      }
    },
    [room.id, room.group],
  );

  function refresh(reconnected = false) {
    fail('');
    const token = ++syncVersion.current;
    updateGroup();
    loadDirectory();
    loadPins();
    loadGroupEvents();
    if (room.group)
      void chat.groups
        .syncGroupSessionKeys(room.id)
        .then(() => keys((v) => v + 1))
        .catch((e) => {
          if (token === syncVersion.current) report(e);
        });
    void load(undefined, !reconnected || !history.resetPending);
  }

  useEffect(() => {
    active.current = true;
    function event(e: Signal) {
      const terminal = terminalEvent(e);
      if (terminal) {
        gone(terminal.id, terminal.status);
        return;
      }
      switch (e.type) {
        case 'remove':
          gone(e.id);
          break;
        case 'refresh':
          refresh(true);
          break;
        case 'keys':
          if (room.group && e.id === room.id) keys((v) => v + 1);
          break;
        case 'user.updated':
          loadDirectory();
          updateGroup();
          break;
        case 'group.deleted':
          if (room.group && e.data.groupId === room.id) leave();
          break;
        case 'group.updated':
          if (room.group && e.data.groupId === room.id) {
            if (!e.data.memberIds.includes(self)) leave();
            else updateGroup();
          }
          break;
        case 'device.key_changed':
          loadDirectory();
          updateGroup();
          break;
        case 'group.message.new':
          if (room.group && e.data.groupId === room.id) {
            if (!pinned.current && e.data.senderId !== self) setUnreadBelow((n) => n + 1);
            void load();
          }
          break;
        case 'message.new':
          if (
            !room.group &&
            ((e.data.senderId === room.id && e.data.recipientId === self) ||
              (e.data.senderId === self && e.data.recipientId === room.id))
          ) {
            if (!pinned.current && e.data.senderId !== self) setUnreadBelow((n) => n + 1);
            void load();
          }
          break;
        case 'pin.updated':
          if (e.data.roomKey === expectedPinRoomKey) loadPins();
          break;
        case 'group.event':
          if (room.group && e.data.groupId === room.id) {
            setGroupEvents((prev) =>
              prev.some((x) => x.id === e.data.id) ? prev : [...prev, e.data],
            );
          }
          break;
        case 'group.history.cleared':
          if (room.group && e.data.groupId === room.id) {
            clearRoomPreview(roomKey(room));
            local.current.clear();
            void load(undefined, true);
            loadPins();
          }
          break;
        case 'group.message.edited':
          if (room.group && e.data.groupId === room.id) {
            local.current.delete(e.data.messageId);
            void load();
          }
          break;
        case 'message.edited':
          if (
            !room.group &&
            ((e.data.senderId === room.id && e.data.recipientId === self) ||
              (e.data.senderId === self && e.data.recipientId === room.id))
          ) {
            local.current.delete(e.data.messageId);
            void load();
          }
          break;
        case 'group.message.reaction':
          if (room.group && e.data.groupId === room.id) {
            const { messageId, userId, emoji, active: isOn } = e.data;
            set((old) =>
              old.map((m) =>
                m.id === messageId
                  ? { ...m, reactions: applyReactionEvent(m.reactions, emoji, isOn, userId === self) }
                  : m,
              ),
            );
          }
          break;
        case 'message.reaction':
          if (!room.group && (e.data.peerId === room.id || e.data.userId === room.id)) {
            const { messageId, userId, emoji, active: isOn } = e.data;
            set((old) =>
              old.map((m) =>
                m.id === messageId
                  ? { ...m, reactions: applyReactionEvent(m.reactions, emoji, isOn, userId === self) }
                  : m,
              ),
            );
          }
          break;
        case 'group.message.read':
          if (room.group && e.data.groupId === room.id) {
            const counts = new Map(e.data.items.map((item) => [item.messageId, item.readCount]));
            set((old) =>
              old.map((m) => {
                const next = counts.get(m.id);
                return next !== undefined && next > m.readCount ? { ...m, readCount: next } : m;
              }),
            );
          }
          break;
        case 'message.read':
          if (!room.group && (e.data.peerId === room.id || e.data.readerId === room.id)) {
            const counts = new Map(e.data.items.map((item) => [item.messageId, item.readCount]));
            set((old) =>
              old.map((m) => {
                const next = counts.get(m.id);
                return next !== undefined && next > m.readCount ? { ...m, readCount: next } : m;
              }),
            );
          }
          break;
        case 'group.message.revealed':
        case 'message.revealed':
          if (removed.current.has(e.data.messageId)) break;
          set((old) =>
            old.map((m) =>
              m.id === e.data.messageId
                ? { ...m, revealedAt: e.data.revealedAt, status: 'viewed' }
                : m,
            ),
          );
          break;
      }
    }
    // 仅订阅稳定的监听器集合，在线状态和输入提示变化时无需重新加载历史和群密钥。
    hub.listeners.add(event);
    refresh();
    return () => {
      active.current = false;
      clearTimeout(highlightTimer.current);
      clearTimeout(stickyTimer.current);
      hub.listeners.delete(event);
    };
  }, [hub.listeners, room.id, room.group, self, load, loadDirectory, loadPins, loadGroupEvents]);

  // 自动上报当前可见会话中他人发送的普通消息为已查看（阅后即焚仅在真正 reveal 时统计）
  useEffect(() => {
    function reportVisibleReads() {
      if (document.visibilityState === 'hidden') return;
      const pending = messages
        .filter(
          (m) =>
            m.senderId !== self &&
            m.burn.mode === 'off' &&
            (m.status === 'active' || m.status === 'viewed') &&
            !reportedReads.current.has(m.id),
        )
        .map((m) => m.id);
      if (pending.length === 0) return;
      for (const id of pending) reportedReads.current.add(id);
      const req = room.group
        ? api.markGroupMessagesRead(room.id, pending)
        : api.markMessagesRead(room.id, pending);
      void req
        .then(({ items }) => {
          if (!active.current || items.length === 0) return;
          const counts = new Map(items.map((item) => [item.messageId, item.readCount]));
          set((old) =>
            old.map((m) => {
              const next = counts.get(m.id);
              return next !== undefined && next > m.readCount ? { ...m, readCount: next } : m;
            }),
          );
          hub.refresh();
        })
        .catch(() => {
          for (const id of pending) reportedReads.current.delete(id);
        });
    }
    reportVisibleReads();
    document.addEventListener('visibilitychange', reportVisibleReads);
    return () => document.removeEventListener('visibilitychange', reportVisibleReads);
  }, [messages, room.group, room.id, self]);

  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    if (anchor.current !== null) {
      el.scrollTop = el.scrollHeight - anchor.current;
      anchor.current = null;
    } else if (pinned.current) el.scrollTop = el.scrollHeight;
  }, [messages]);

  useEffect(() => {
    const el = box.current;
    if (!el || !list.current) return;
    const observer = new ResizeObserver(() => {
      if (pinned.current) el.scrollTop = el.scrollHeight;
    });
    observer.observe(list.current);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const scrollAndHighlight = useCallback((id: string) => {
    const target = list.current?.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(id)}"]`);
    if (!target) return false;
    target.scrollIntoView({ behavior: 'smooth', block: 'center' });
    setHighlightedId(id);
    clearTimeout(highlightTimer.current);
    highlightTimer.current = setTimeout(() => setHighlightedId(''), 1800);
    return true;
  }, []);

  const jumpToMessage = useCallback(
    async (id: string) => {
      if (scrollAndHighlight(id)) return;
      // 目标消息不在当前页时自动向前翻页拉取（最多 8 页），找到后平滑定位并高亮
      for (let step = 0; step < 8; step++) {
        const nextCursor = cursorRef.current;
        if (!nextCursor || !active.current) break;
        await load(nextCursor);
        if (!active.current) return;
        await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
        if (scrollAndHighlight(id)) return;
        if (messagesRef.current.some((m) => m.id === id)) {
          await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
          if (scrollAndHighlight(id)) return;
        }
      }
      hub.notify('目标消息较早或已被删除，暂未在历史记录中找到');
    },
    [hub, load, scrollAndHighlight],
  );

  // 支持按日期跳转历史（目标日期不在当前页时自动向前翻页拉取）
  const jumpToDate = useCallback(
    async (dateStr: string) => {
      if (!dateStr) return;
      const targetStart = new Date(`${dateStr}T00:00:00`).getTime();
      if (!Number.isFinite(targetStart)) return;
      const findMatch = () =>
        messagesRef.current.find((m) => Date.parse(m.createdAt) >= targetStart);
      for (let step = 0; step < 8; step++) {
        const earliest = messagesRef.current[0];
        if (!earliest || Date.parse(earliest.createdAt) <= targetStart) break;
        const nextCursor = cursorRef.current;
        if (!nextCursor || !active.current) break;
        await load(nextCursor);
        if (!active.current) return;
        await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      }
      const hit = findMatch();
      if (hit) {
        setDateJumpOpen(false);
        await jumpToMessage(hit.id);
      } else {
        hub.notify('该日期之后暂无聊天记录');
      }
    },
    [hub, jumpToMessage, load],
  );

  // 支持从拷贝的消息链接或全局搜索结果自动跨页定位并高亮
  const jumpedTarget = useRef('');
  useEffect(() => {
    if (!targetMessageId || !ready || jumpedTarget.current === targetMessageId) return;
    jumpedTarget.current = targetMessageId;
    void jumpToMessage(targetMessageId);
  }, [targetMessageId, ready, jumpToMessage]);

  function sent(m: Message, payload: Payload) {
    if (removed.current.has(m.id)) return;
    if (history.resetPending) void load(undefined, true);
    if (m.burn.mode === 'off') {
      local.current.set(m.id, payload);
      recordPayload(m.id, payload);
    }
    pinned.current = true;
    setShowJump(false);
    set((old) => {
      const next = merge(old, [m], removed.current);
      // 同步递增被回复消息的 replyCount
      if (!m.replyToId || old.some((item) => item.id === m.id)) return next;
      return next.map((item) =>
        item.id === m.replyToId ? { ...item, replyCount: item.replyCount + 1 } : item,
      );
    });
    hub.refresh();
  }

  function handleEdited(updated: Message, nextPayload: Payload) {
    local.current.set(updated.id, nextPayload);
    recordPayload(updated.id, nextPayload);
    set((old) => old.map((m) => (m.id === updated.id ? updated : m)));
    hub.notify('消息已编辑');
  }

  async function toggleReaction(m: Message, emoji: string) {
    try {
      const res =
        'groupId' in m
          ? await api.toggleGroupMessageReaction(m.groupId, m.id, emoji)
          : await api.toggleMessageReaction(m.id, emoji);
      set((old) => old.map((item) => (item.id === m.id ? { ...item, reactions: res.reactions } : item)));
    } catch (e) {
      hub.notify(explain(e));
    }
  }

  function jumpToBottom() {
    const el = box.current;
    if (!el) return;
    pinned.current = true;
    setShowJump(false);
    setUnreadBelow(0);
    el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
  }

  const groupMemberMap = useMemo(
    () => new Map(group?.members.map((m) => [m.userId, m])),
    [group],
  );

  const nameOf = useCallback(
    (userId: string) => {
      if (userId === self) return userDisplayName(selfUser);
      if (room.group) {
        const gm = groupMemberMap.get(userId);
        if (gm) return userDisplayName(gm);
        const dir = userDirectory.get(userId);
        return dir ? userDisplayName(dir) : '已离群成员';
      }
      return room.name;
    },
    [self, selfUser, room.group, room.name, groupMemberMap, userDirectory],
  );

  const avatarOf = useCallback(
    (userId: string): string | null => {
      if (userId === self) return selfUser.avatarId;
      return (
        groupMemberMap.get(userId)?.avatarId ??
        userDirectory.get(userId)?.avatarId ??
        (!room.group && userId === room.id ? (room.avatarId ?? null) : null)
      );
    },
    [self, selfUser.avatarId, groupMemberMap, userDirectory, room.group, room.id, room.avatarId],
  );

  // 首次加载消息后定位「以下为未读消息」分割线
  useEffect(() => {
    if (unreadResolvedRef.current || !ready) return;
    unreadResolvedRef.current = true;
    const count = initialUnreadRef.current;
    if (count <= 0) return;
    const incoming = messages.filter(
      (m) => m.senderId !== self && m.status !== 'recalled' && m.status !== 'destroyed',
    );
    const hit = incoming[Math.max(0, incoming.length - count)];
    if (hit) setFirstUnreadId(hit.id);
  }, [ready, messages, self]);

  // 将已解密消息写入本地搜索索引与侧栏最新摘要，并追踪群聊中 @我 的未读提及
  const seenMentionIds = useRef(new Set<string>());
  useEffect(() => {
    const rk = roomKey(room);
    const selfLabel = userDisplayName(selfUser).toLowerCase();
    const selfUserLower = selfUser.username.toLowerCase();

    for (const m of messages) {
      if (m.status === 'recalled' || m.status === 'destroyed' || m.burn.mode !== 'off') continue;
      const p = resolvedPayloads.get(m.id);
      if (!p) continue;
      const senderName = m.senderId === self ? '我' : nameOf(m.senderId);
      const searchable =
        p.type === 'file'
          ? `${p.attachment.filename} ${p.text ?? ''}`.trim()
          : 'text' in p && p.text
            ? p.text
            : '';
      if (searchable) {
        indexLocalMessage({
          id: m.id,
          roomKey: rk,
          sender: senderName,
          text: searchable,
          at: m.createdAt,
        });
      }
      if (room.group && m.senderId !== self && !seenMentionIds.current.has(m.id)) {
        // 等待群成员与群权限加载完成后再判定 @所有人，避免误判后被 seenMentionIds 跳过
        if (!group) continue;
        seenMentionIds.current.add(m.id);
        const lower = searchable.toLowerCase();
        const senderRole = groupMemberMap.get(m.senderId)?.role;
        const isMentionAll =
          canUseMentionAll(group.allowMemberMentionAll, senderRole) &&
          (p.mentionAll === true || hasMentionAllText(searchable));
        const isMentioned =
          isMentionAll ||
          p.mentions?.includes(self) ||
          lower.includes(`@${selfUserLower}`) ||
          (selfLabel && lower.includes(`@${selfLabel}`));
        if (isMentioned && !reportedReads.current.has(m.id)) {
          addRoomMention(rk, m.id);
          setUnreadMentions(getRoomMentions(rk));
        }
      }
    }

    for (let i = messages.length - 1; i >= 0; i--) {
      const m = messages[i]!;
      if (m.status === 'recalled' || m.status === 'destroyed' || m.burn.mode !== 'off') continue;
      const p = resolvedPayloads.get(m.id);
      if (!p) continue;
      setRoomPreview(rk, {
        text: payloadPreview(p),
        sender: m.senderId === self ? '我' : nameOf(m.senderId),
        at: m.createdAt,
      });
      break;
    }
  }, [messages, resolvedPayloads, room, self, selfUser, nameOf, group, groupMemberMap]);

  // 会话内关键词 + 发送者组合筛选（仅在本地已解密消息中匹配）
  const searchMatches = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    if (!searchOpen || (!q && !searchSender)) return [];
    const hits: string[] = [];
    for (const m of messages) {
      if (m.status === 'recalled' || m.status === 'destroyed' || m.burn.mode !== 'off') continue;
      if (searchSender && m.senderId !== searchSender) continue;
      if (!q) {
        hits.push(m.id);
        continue;
      }
      const p = resolvedPayloads.get(m.id);
      if (!p) continue;
      const hay =
        p.type === 'file'
          ? `${p.attachment.filename} ${p.text ?? ''}`.toLowerCase()
          : ('text' in p && p.text ? p.text : '').toLowerCase();
      if (hay.includes(q)) hits.push(m.id);
    }
    return hits;
  }, [searchOpen, searchTerm, searchSender, messages, resolvedPayloads]);

  const searchMatchSet = useMemo(() => new Set(searchMatches), [searchMatches]);

  useEffect(() => {
    if (!searchOpen) return;
    requestAnimationFrame(() => searchInputRef.current?.focus());
  }, [searchOpen]);

  useEffect(() => {
    setSearchIdx(searchMatches.length > 0 ? searchMatches.length - 1 : 0);
  }, [searchTerm, searchMatches.length]);

  function navigateSearch(delta: number) {
    if (searchMatches.length === 0) return;
    const next = (searchIdx + delta + searchMatches.length) % searchMatches.length;
    setSearchIdx(next);
    const id = searchMatches[next];
    if (id) jumpToMessage(id);
  }

  const loadMoreHistoryForSearch = useCallback(async () => {
    if (loadingOlderForSearch || !cursorRef.current) return;
    searchLoadAbortRef.current = false;
    setLoadingOlderForSearch(true);
    try {
      // 每次最多连续拉取 10 页（最多 500 条历史），本地挂载后自动解密并刷新命中结果
      for (let step = 0; step < 10; step++) {
        const nextCursor = cursorRef.current;
        if (!nextCursor || !active.current || searchLoadAbortRef.current) break;
        await load(nextCursor);
        if (!active.current || searchLoadAbortRef.current) break;
        await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      }
    } finally {
      if (active.current) setLoadingOlderForSearch(false);
    }
  }, [loadingOlderForSearch, load]);

  // Esc 退出会话内搜索或多选模式
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (searchOpen) {
        searchLoadAbortRef.current = true;
        setSearchOpen(false);
        setSearchTerm('');
        setSearchSender('');
      } else if (selecting) {
        exitSelectMode();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [searchOpen, selecting]);

  const pinnedIdSet = useMemo(() => new Set(pins.map((p) => p.messageId)), [pins]);

  async function togglePinMessage(m: Message) {
    const isPinned = pinnedIdSet.has(m.id);
    try {
      if ('groupId' in m) {
        if (isPinned) await api.unpinGroupMessage(m.groupId, m.id);
        else await api.pinGroupMessage(m.groupId, m.id);
      } else {
        if (isPinned) await api.unpinMessage(m.id);
        else await api.pinMessage(m.id);
      }
      loadPins();
      hub.notify(isPinned ? '已取消置顶' : '已置顶该消息');
    } catch (e) {
      hub.notify(explain(e));
    }
  }

  const editLastOwn = useCallback(() => {
    for (let i = messages.length - 1; i >= 0; i--) {
      const m = messages[i]!;
      if (m.senderId !== self || m.status !== 'active' || m.burn.mode !== 'off') continue;
      const p = local.current.get(m.id) ?? resolvedPayloads.get(m.id);
      if (!p || p.type === 'voice') continue;
      setReplyTo(undefined);
      setEditing({ message: m, payload: p });
      return;
    }
  }, [messages, self, resolvedPayloads]);

  const startReply = useCallback(
    (m: Message, payload?: Payload) => {
      setEditing(undefined);
      setReplyTo({
        id: m.id,
        senderId: m.senderId,
        senderName: nameOf(m.senderId),
        preview: payloadPreview(payload ?? resolvedPayloads.get(m.id)),
        type: payload?.type ?? 'text',
      });
    },
    [nameOf, resolvedPayloads],
  );

  async function copyText(text: string, label = '已复制到剪贴板') {
    try {
      await navigator.clipboard.writeText(text);
      hub.notify(label);
    } catch {
      hub.notify('剪贴板不可用');
    }
  }

  function copyMessageLink(m: Message) {
    const url = `${location.origin}${location.pathname}#/chat?room=${encodeURIComponent(roomKey(room))}&msg=${encodeURIComponent(m.id)}`;
    void copyText(url, '已拷贝消息链接');
  }

  function toggleSelect(id: string, shiftKey = false) {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (shiftKey && lastSelectedIdRef.current && lastSelectedIdRef.current !== id) {
        const selectable = messages.filter(
          (m) => m.status !== 'recalled' && m.status !== 'destroyed',
        );
        const a = selectable.findIndex((m) => m.id === lastSelectedIdRef.current);
        const b = selectable.findIndex((m) => m.id === id);
        if (a >= 0 && b >= 0) {
          const [start, end] = a < b ? [a, b] : [b, a];
          for (let i = start; i <= end; i++) {
            const item = selectable[i];
            if (item) next.add(item.id);
          }
          lastSelectedIdRef.current = id;
          return next;
        }
      }
      if (next.has(id)) next.delete(id);
      else next.add(id);
      lastSelectedIdRef.current = id;
      if (next.size === 0) {
        lastSelectedIdRef.current = null;
        setSelecting(false);
      }
      return next;
    });
  }

  function exitSelectMode() {
    lastSelectedIdRef.current = null;
    setSelecting(false);
    setSelectedIds(new Set());
  }

  const selectedMessages = useMemo(
    () => messages.filter((m) => selectedIds.has(m.id)),
    [messages, selectedIds],
  );

  async function batchRecallSelected() {
    const ownActive = selectedMessages.filter((m) => m.senderId === self && m.status === 'active');
    if (ownActive.length === 0) return;
    try {
      for (const m of ownActive) {
        if ('groupId' in m) await chat.groups.recallGroupMessage(m.groupId, m.id);
        else await chat.recall(m.id);
        gone(m.id, 'recalled');
      }
      hub.notify(`已撤回 ${ownActive.length} 条消息`);
      hub.refresh();
      exitSelectMode();
    } catch (e) {
      hub.notify(explain(e));
    }
  }

  function batchCopySelected() {
    const lines = selectedMessages
      .map((m) => {
        const p = resolvedPayloads.get(m.id);
        const content = ('text' in (p ?? {}) && p && 'text' in p ? p.text : undefined) ?? (p ? payloadPreview(p) : '');
        return content ? `${nameOf(m.senderId)}: ${content}` : '';
      })
      .filter(Boolean);
    if (lines.length === 0) {
      hub.notify('选中的消息没有可复制的文本');
      return;
    }
    void copyText(lines.join('\n'), `已复制 ${lines.length} 条消息`);
    exitSelectMode();
  }

  function batchForwardSelected() {
    const items = selectedMessages
      .filter((m) => m.burn.mode === 'off')
      .map((m) => {
        const payload = resolvedPayloads.get(m.id);
        return payload ? { payload, senderId: m.senderId, senderName: nameOf(m.senderId) } : null;
      })
      .filter((item): item is ForwardItem => !!item);
    if (items.length === 0) {
      hub.notify('选中的消息中没有可转发的普通消息');
      return;
    }
    setForwardItems(items);
    exitSelectMode();
  }

  async function copyImageFromPayload(p?: Payload) {
    if (!p) return;
    const img: Extract<Payload, { type: 'image' }> | null =
      p.type === 'image'
        ? p
        : p.type === 'album' && p.attachments[0]
          ? { type: 'image', attachment: p.attachments[0] }
          : null;
    if (!img) return;
    try {
      await copyVisualImageToClipboard(img);
      hub.notify('已复制图片到剪贴板');
    } catch (e) {
      hub.notify(explain(e));
    }
  }

  async function saveMediaFromPayload(p?: Payload) {
    if (!p) return;
    const media: VisualMedia | null =
      p.type === 'image' || p.type === 'video'
        ? p
        : p.type === 'album' && p.attachments[0]
          ? { type: 'image', attachment: p.attachments[0] }
          : null;
    if (!media) return;
    try {
      await downloadVisualMedia(media);
      hub.notify(media.type === 'video' ? '开始保存视频' : '开始保存原图');
    } catch (e) {
      hub.notify(explain(e));
    }
  }

  // 全会话已解密图片/视频合集（供 Lightbox 左右连续浏览整个会话的媒体画廊）
  const conversationGallery = useMemo<ConversationGallery>(() => {
    const items: VisualMedia[] = [];
    const indexByAttachment = new Map<string, number>();
    for (const m of messages) {
      if (m.status === 'recalled' || m.status === 'destroyed' || m.burn.mode !== 'off') continue;
      const p = resolvedPayloads.get(m.id);
      if (!p) continue;
      if (p.type === 'image' || p.type === 'video') {
        indexByAttachment.set(p.attachment.attachmentId, items.length);
        items.push(p);
      } else if (p.type === 'album') {
        for (const attachment of p.attachments) {
          indexByAttachment.set(attachment.attachmentId, items.length);
          items.push({ type: 'image', attachment });
        }
      }
    }
    return {
      items,
      findIndex: (attachmentId: string) => indexByAttachment.get(attachmentId) ?? -1,
    };
  }, [messages, resolvedPayloads]);

  const myMember = room.group && group ? groupMemberMap.get(self) : undefined;
  const myGroupRole = myMember?.role;
  const isGroupManager = myGroupRole === 'owner' || myGroupRole === 'admin';
  const canMentionAll = Boolean(
    room.group && group && canUseMentionAll(group.allowMemberMentionAll, myGroupRole),
  );
  const announcementText = room.group ? (group?.announcement ?? room.announcement ?? null) : null;
  const announcementVersion = announcementText
    ? (group?.announcementUpdatedAt ?? room.announcementUpdatedAt ?? announcementText)
    : '';
  const showAnnouncementBanner = Boolean(
    room.group && announcementText && dismissedAnnouncement !== announcementVersion && !searchOpen,
  );

  // 计算当前私聊或群聊是否受权限开关、全员禁言或个人禁言限制
  let disabledReason: string | undefined;
  if (room.group && group && !isAdmin) {
    if (group.muteAll && !isGroupManager) {
      disabledReason = '群主或管理员已开启全员禁言';
    } else if (myMember?.mutedUntil && Date.parse(myMember.mutedUntil) > Date.now()) {
      disabledReason = myMember.mutedUntil.startsWith('9999-')
        ? '你已被群主或管理员永久禁言'
        : `你已被禁言至 ${formatDateTime(myMember.mutedUntil)}`;
    }
  } else if (!room.group && !room.saved && !isAdmin) {
    const peerRole = room.peerRole ?? userDirectory.get(room.id)?.role;
    if (peerRole === 'admin' && !permissions.allowMemberAdminChat) {
      disabledReason = '管理员已关闭普通成员私聊管理员权限';
    } else if (peerRole === 'user' && !permissions.allowMemberPrivateChat) {
      disabledReason = '管理员已关闭普通成员互相私聊权限';
    }
  }

  const peerTrustState = useMemo(() => {
    void localMetaTick;
    if (room.group || room.saved) return 'unverified' as const;
    const devs = userDirectory.get(room.id)?.devices ?? [];
    return getUserTrustState(room.id, devs);
  }, [room.group, room.saved, room.id, userDirectory, localMetaTick]);

  const roomTitle = group?.name ?? room.name;
  const roomAvatarId = room.group ? (group?.avatarId ?? room.avatarId) : (avatarOf(room.id) ?? room.avatarId);
  const peerOnline = !room.group && !room.saved && hub.onlineIds.has(room.id);
  const typingIds = hub.typingMap.get(roomKey(room));
  const typingLabel = useMemo(() => {
    if (!typingIds || typingIds.size === 0) return '';
    if (!room.group) return '对方正在输入…';
    const names = [...typingIds].slice(0, 2).map((id) => nameOf(id));
    return `${names.join('、')}${typingIds.size > 2 ? ' 等' : ''} 正在输入…`;
  }, [typingIds, room.group, nameOf]);

  const activePin = pins[pinIdx] ?? pins[0];
  const activePinPreview = activePin
    ? payloadPreview(resolvedPayloads.get(activePin.messageId))
    : '';

  // 合并普通消息与群动态系统事件为统一时间线，并将同日连续过期/清理墓碑自动折叠汇总（绝不静默消失、也不刷屏）
  type TimelineItem =
    | { kind: 'message'; createdAt: string; message: Message; msgIndex: number }
    | { kind: 'tombstone_group'; createdAt: string; messages: Message[] }
    | { kind: 'event'; createdAt: string; event: GroupSystemEvent };

  const timeline = useMemo<TimelineItem[]>(() => {
    const raw: Array<
      | { kind: 'message'; createdAt: string; message: Message; msgIndex: number }
      | { kind: 'event'; createdAt: string; event: GroupSystemEvent }
    > = messages.map((message, msgIndex) => ({
      kind: 'message',
      createdAt: message.createdAt,
      message,
      msgIndex,
    }));
    if (room.group && groupEvents.length > 0) {
      const minMsgTime = messages[0] ? Date.parse(messages[0].createdAt) - 60_000 : 0;
      for (const ev of groupEvents) {
        if (!cursor || Date.parse(ev.createdAt) >= minMsgTime) {
          raw.push({ kind: 'event', createdAt: ev.createdAt, event: ev });
        }
      }
      raw.sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
    }
    const out: TimelineItem[] = [];
    for (const entry of raw) {
      if (entry.kind === 'message' && entry.message.status === 'destroyed') {
        const last = out.at(-1);
        if (
          last &&
          last.kind === 'tombstone_group' &&
          dayKey(last.createdAt) === dayKey(entry.createdAt)
        ) {
          last.messages.push(entry.message);
          continue;
        }
        if (
          last &&
          last.kind === 'message' &&
          last.message.status === 'destroyed' &&
          dayKey(last.createdAt) === dayKey(entry.createdAt)
        ) {
          out[out.length - 1] = {
            kind: 'tombstone_group',
            createdAt: last.createdAt,
            messages: [last.message, entry.message],
          };
          continue;
        }
      }
      out.push(entry);
    }
    return out;
  }, [messages, groupEvents, room.group, cursor]);

  function formatGroupEvent(ev: GroupSystemEvent): string {
    const actor = ev.actorId === self ? '你' : nameOf(ev.actorId);
    switch (ev.eventType) {
      case 'group_created':
        return `${actor} 创建了群聊「${String(ev.detail.name ?? '')}」`;
      case 'members_added': {
        const ids = Array.isArray(ev.detail.userIds) ? (ev.detail.userIds as string[]) : [];
        const names = ids.map((id) => (id === self ? '你' : nameOf(id))).join('、');
        return `${actor} 邀请了 ${names || '新成员'} 加入群聊`;
      }
      case 'member_left':
        return `${actor} 退出了群聊`;
      case 'member_removed': {
        const tid = String(ev.detail.targetUserId ?? '');
        return `${actor} 将 ${tid === self ? '你' : nameOf(tid)} 移出了群聊`;
      }
      case 'group_renamed':
        return `${actor} 将群名修改为「${String(ev.detail.name ?? '')}」`;
      case 'group_description_updated':
        return ev.detail.removed ? `${actor} 清空了群简介` : `${actor} 更新了群简介`;
      case 'group_announcement_updated': {
        const raw = typeof ev.detail.announcement === 'string' ? ev.detail.announcement.trim() : '';
        const text = stripMarkdownPreview(raw);
        if (!text) return `${actor} 清空了群公告`;
        const brief = text.length > 48 ? `${text.slice(0, 48)}…` : text;
        return `${actor} 发布了新群公告：${brief}`;
      }
      case 'group_avatar_updated':
        return ev.detail.removed ? `${actor} 移除了群头像` : `${actor} 更新了群头像`;
      case 'member_role_updated': {
        const tid = String(ev.detail.targetUserId ?? '');
        const targetName = tid === self ? '你' : nameOf(tid);
        return ev.detail.role === 'admin'
          ? `${actor} 将 ${targetName} 设为群管理员`
          : `${actor} 取消了 ${targetName} 的群管理员身份`;
      }
      case 'member_muted': {
        const tid = String(ev.detail.targetUserId ?? '');
        const targetName = tid === self ? '你' : nameOf(tid);
        const until = typeof ev.detail.mutedUntil === 'string' ? ev.detail.mutedUntil : null;
        if (!until) return `${actor} 解除了 ${targetName} 的禁言`;
        return until.startsWith('9999-')
          ? `${actor} 将 ${targetName} 永久禁言`
          : `${actor} 将 ${targetName} 禁言至 ${formatDateTime(until)}`;
      }
      case 'owner_transferred': {
        const tid = String(ev.detail.targetUserId ?? '');
        const targetName = tid === self ? '你' : nameOf(tid);
        return `${actor} 将群主转让给了 ${targetName}`;
      }
      case 'group_mute_updated':
        return ev.detail.muteAll ? `${actor} 开启了全员禁言` : `${actor} 关闭了全员禁言`;
      case 'group_permissions_updated': {
        const parts: string[] = [];
        if (typeof ev.detail.allowMemberMentionAll === 'boolean') {
          parts.push(
            ev.detail.allowMemberMentionAll
              ? '允许普通成员 @所有人'
              : '仅群主和管理员可 @所有人',
          );
        }
        if (typeof ev.detail.allowMemberEditName === 'boolean') {
          parts.push(
            ev.detail.allowMemberEditName
              ? '允许普通成员修改群名称'
              : '仅群主和管理员可修改群名称',
          );
        }
        if (typeof ev.detail.allowMemberEditDescription === 'boolean') {
          parts.push(
            ev.detail.allowMemberEditDescription
              ? '允许普通成员修改群简介'
              : '仅群主和管理员可修改群简介',
          );
        }
        return parts.length > 0 ? `${actor} 调整了群权限：${parts.join('，')}` : `${actor} 更新了群权限`;
      }
      case 'group_history_cleared': {
        const cnt = Number(ev.detail.clearedCount ?? 0);
        const days = typeof ev.detail.beforeDays === 'number' ? ev.detail.beforeDays : null;
        const beforeAt = typeof ev.detail.beforeAt === 'string' ? ev.detail.beforeAt : null;
        const scopeText =
          days && days > 0
            ? `${days} 天前的`
            : beforeAt
              ? `${formatDateTime(beforeAt)} 之前的`
              : '全部';
        return `${actor} 留痕清理了${scopeText} ${cnt} 条历史消息`;
      }
      case 'message_pinned':
        return `${actor} 置顶了一条消息`;
      case 'message_unpinned':
        return `${actor} 取消置顶了一条消息`;
      default:
        return `${actor} 更新了群设置`;
    }
  }

  useLayoutEffect(() => {
    const key = roomKey(room);
    setPendingMsgs(hub.outbox.list(key));
    return hub.outbox.subscribe(key, (message, payload) => {
      setPendingMsgs(hub.outbox.list(key));
      if (message && payload) sent(message, payload);
    });
  }, [hub.outbox, room.id, room.group]);

  function jumpToNextMention() {
    const rk = roomKey(room);
    const nextId = unreadMentions[0];
    if (!nextId) return;
    jumpToMessage(nextId);
    removeRoomMention(rk, nextId);
    setUnreadMentions(getRoomMentions(rk));
  }

  const profileData = useMemo(() => {
    if (!profileUserId) return null;
    if (profileUserId === self) return selfUser;
    const dir = userDirectory.get(profileUserId);
    const gm = groupMemberMap.get(profileUserId);
    if (!dir && !gm) return null;
    return {
      id: profileUserId,
      username: dir?.username ?? gm?.username ?? profileUserId,
      displayName: dir?.displayName ?? gm?.displayName ?? null,
      bio: dir?.bio ?? gm?.bio ?? null,
      avatarId: dir?.avatarId ?? gm?.avatarId ?? null,
      role: dir?.role ?? 'user',
    };
  }, [profileUserId, self, selfUser, userDirectory, groupMemberMap]);

  return (
    <div data-conversation="true" className="flex min-h-0 min-w-0 flex-1 overflow-hidden">
      <section
        className="chat-canvas relative flex min-h-0 min-w-0 flex-1 flex-col"
        aria-label={roomTitle}
      >
        {/* 顶栏 */}
        <header className="z-10 flex h-15 shrink-0 items-center gap-1.5 border-b border-border/80 bg-card/95 px-2 backdrop-blur-md md:gap-2 md:px-4">
          <Button
            aria-label="返回会话列表"
            variant="ghost"
            title="返回会话列表"
            className="size-11 min-h-0 min-w-0 rounded-full p-0 text-muted-foreground hover:text-foreground md:hidden"
            onClick={back}
          >
            <ArrowLeft size={20} />
          </Button>
          <div className="flex min-w-0 flex-1 items-center gap-2.5 px-1.5 py-1 text-left">
            <span className="relative shrink-0">
              {room.saved ? (
                <span className="grid size-9 place-items-center rounded-full bg-gradient-to-br from-sky-500 to-blue-600 text-white shadow-xs">
                  <Bookmark size={17} strokeWidth={2.1} />
                </span>
              ) : (
                <EntityAvatar
                  seed={room.id}
                  name={roomTitle}
                  avatarId={roomAvatarId}
                  group={room.group}
                  size="sm"
                />
              )}
              {peerOnline && (
                <span
                  aria-label="在线"
                  className="absolute right-0 bottom-0 size-2.5 rounded-full bg-emerald-500 ring-2 ring-card"
                />
              )}
            </span>
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-1.5">
                <h2 className="truncate text-[15px] font-semibold leading-tight" title={roomTitle}>
                  {roomTitle}
                </h2>
                {peerTrustState === 'verified' && (
                  <span
                    title="该联系人设备已通过本地安全码核验"
                    className="inline-flex shrink-0 items-center gap-0.5 rounded-full bg-emerald-500/14 px-1.5 py-0.5 text-[10.5px] font-semibold text-emerald-700 dark:text-emerald-300"
                  >
                    <ShieldCheck size={11} />
                    已核验
                  </span>
                )}
                {peerTrustState === 'changed' && (
                  <span
                    title="该联系人已核验设备的公钥已变更，建议重新核验"
                    className="inline-flex shrink-0 items-center gap-0.5 rounded-full bg-amber-500/16 px-1.5 py-0.5 text-[10.5px] font-semibold text-amber-700 dark:text-amber-300"
                  >
                    <AlertCircle size={11} />
                    公钥已变更
                  </span>
                )}
                {room.group && group?.muteAll && (
                  <span className="inline-flex shrink-0 items-center rounded-full bg-amber-500/14 px-1.5 py-0.5 text-[10.5px] font-semibold text-amber-700 dark:text-amber-300">
                    全员禁言
                  </span>
                )}
              </div>
              <p
                className={cn(
                  'mt-0.5 truncate text-xs',
                  typingLabel ? 'font-medium text-primary' : 'text-muted-foreground',
                )}
              >
                {typingLabel ? (
                  typingLabel
                ) : room.saved ? (
                  '个人加密备忘录'
                ) : room.group ? (
                  group ? (
                    `${group.members.length} 名成员${group.autoClearDays ? ` · 每 ${group.autoClearDays} 天自动清空` : ''}`
                  ) : (
                    '加载群聊信息…'
                  )
                ) : peerOnline ? (
                  <span className="inline-flex items-center gap-1.5 text-emerald-600 dark:text-emerald-400">
                    <span className="size-1.5 rounded-full bg-emerald-500" />
                    在线
                  </span>
                ) : (
                  '私聊'
                )}
              </p>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-0.5">
            <Button
              aria-label="搜索聊天记录"
              title="搜索当前会话消息"
              variant="ghost"
              className={cn(
                'size-11 min-h-0 min-w-0 rounded-full p-0 md:size-9',
                searchOpen
                  ? 'bg-accent text-primary'
                  : 'text-muted-foreground hover:text-foreground',
              )}
              onClick={() => {
                setSearchOpen((v) => {
                  if (v) {
                    searchLoadAbortRef.current = true;
                    setSearchTerm('');
                    setSearchSender('');
                  }
                  return !v;
                });
              }}
            >
              <Search size={18} />
            </Button>
            {!room.group && !room.saved && (
              <Button
                aria-label="核验设备安全码"
                title="核验设备安全码"
                variant="ghost"
                className="size-11 min-h-0 min-w-0 rounded-full p-0 text-muted-foreground hover:text-primary md:size-9"
                onClick={() => show(true)}
              >
                <ShieldCheck size={19} />
              </Button>
            )}
            <Button
              aria-label={infoOpen ? '收起会话信息' : '查看会话信息'}
              title={infoOpen ? '收起会话信息' : '查看会话信息'}
              variant="ghost"
              className={cn(
                'size-11 min-h-0 min-w-0 rounded-full p-0 md:size-9',
                infoOpen
                  ? 'bg-accent text-primary'
                  : 'text-muted-foreground hover:text-foreground',
              )}
              onClick={() => setInfoOpen((v) => !v)}
            >
              <PanelRight size={19} className="hidden xl:block" />
              <Info size={19} className="xl:hidden" />
            </Button>
            {group && (
              <Button
                aria-label="查看群聊信息"
                title="查看群聊信息"
                variant="ghost"
                className={cn(
                  'size-11 min-h-0 min-w-0 rounded-full p-0 md:size-9',
                  infoModalOpen
                    ? 'bg-accent text-primary'
                    : 'text-muted-foreground hover:text-foreground',
                )}
                onClick={() => setInfoModalOpen(true)}
              >
                <Ellipsis size={19} />
              </Button>
            )}
          </div>
        </header>

        {verify && <Verify hub={hub} id={room.id} name={room.name} close={() => show(false)} />}
        {verifyTarget && (
          <Verify
            hub={hub}
            id={verifyTarget.id}
            name={verifyTarget.name}
            close={() => setVerifyTarget(undefined)}
          />
        )}

        {/* 移动端/会话内连接状态提醒条 */}
        {hub.connectionStatus !== 'connected' && (
          <div
            role="status"
            className={cn(
              'z-10 flex items-center justify-center gap-1.5 border-b border-border/70 px-3 py-1 text-xs font-medium md:hidden',
              hub.connectionStatus === 'offline'
                ? 'bg-destructive/12 text-destructive'
                : 'bg-amber-500/14 text-amber-700 dark:text-amber-300',
            )}
          >
            <WifiOff size={12.5} />
            <span>
              {hub.connectionStatus === 'offline'
                ? '网络已断开，等待恢复…'
                : hub.connectionStatus === 'reconnecting'
                  ? '正在重新连接…'
                  : '连接中…'}
            </span>
          </div>
        )}

        {/* 群公告横幅（公告更新时自动重新展示，关闭仅隐藏当前版本） */}
        {showAnnouncementBanner && announcementText && (
          <div className="z-10 flex items-center gap-2.5 border-b border-border/75 bg-amber-500/8 px-3 py-1.5 backdrop-blur-md md:px-4">
            <Megaphone size={14} className="shrink-0 text-amber-600 dark:text-amber-400" />
            <button
              type="button"
              className="flex min-w-0 flex-1 flex-col text-left"
              onClick={() => {
                setAnnouncementDraft(announcementText);
                setAnnouncementEditing(false);
                setAnnouncementPreview(false);
                setAnnouncementModalOpen(true);
              }}
            >
              <span className="text-[11.5px] font-semibold text-amber-700 dark:text-amber-300">
                群公告
              </span>
              <span className="truncate text-xs text-foreground/85">
                {stripMarkdownPreview(announcementText) || announcementText}
              </span>
            </button>
            <Button
              type="button"
              variant="ghost"
              aria-label="暂时收起群公告"
              title="暂时收起（公告更新后会再次提示）"
              className="size-7 min-h-0 min-w-0 shrink-0 rounded-full p-0 text-muted-foreground hover:text-foreground"
              onClick={() => {
                const rk = roomKey(room);
                dismissAnnouncement(rk, announcementVersion);
                setDismissedAnnouncement(announcementVersion);
              }}
            >
              <X size={14} />
            </Button>
          </div>
        )}

        {/* Telegram 风格置顶消息常驻横幅 */}
        {activePin && !searchOpen && (
          <div className="z-10 flex items-center gap-2.5 border-b border-border/75 bg-card/94 px-3 py-1.5 backdrop-blur-md md:px-4">
            <div className="flex flex-col gap-0.5 self-stretch py-0.5">
              {pins.slice(0, 4).map((p, i) => (
                <span
                  key={p.messageId}
                  className={cn(
                    'w-[2.5px] flex-1 rounded-full transition-colors',
                    i === pinIdx % Math.min(pins.length, 4) ? 'bg-primary' : 'bg-primary/30',
                  )}
                />
              ))}
            </div>
            <button
              type="button"
              className="flex min-w-0 flex-1 flex-col text-left"
              onClick={() => {
                jumpToMessage(activePin.messageId);
                if (pins.length > 1) setPinIdx((i) => (i + 1) % pins.length);
              }}
            >
              <span className="flex items-center gap-1 text-[11.5px] font-semibold text-primary">
                <Pin size={11} className="shrink-0" />
                置顶消息
                {pins.length > 1 && (
                  <span className="font-normal opacity-80">
                    （{pinIdx + 1}/{pins.length}）
                  </span>
                )}
              </span>
              <span className="truncate text-xs text-muted-foreground">{activePinPreview}</span>
            </button>
            <Button
              type="button"
              variant="ghost"
              aria-label="查看全部置顶消息"
              title={`查看全部置顶消息（${pins.length}）`}
              className="size-7 min-h-0 min-w-0 shrink-0 rounded-full p-0 text-muted-foreground hover:text-primary"
              onClick={() => setPinsModalOpen(true)}
            >
              <List size={14.5} />
            </Button>
            <Button
              type="button"
              variant="ghost"
              aria-label="取消置顶"
              title="取消置顶"
              className="size-7 min-h-0 min-w-0 shrink-0 rounded-full p-0 text-muted-foreground hover:text-foreground"
              onClick={() => {
                const targetMsg = messages.find((m) => m.id === activePin.messageId);
                if (targetMsg) {
                  void togglePinMessage(targetMsg);
                } else {
                  const req = room.group
                    ? api.unpinGroupMessage(room.id, activePin.messageId)
                    : api.unpinMessage(activePin.messageId);
                  void req.then(loadPins).catch((e) => hub.notify(explain(e)));
                }
              }}
            >
              <X size={14} />
            </Button>
          </div>
        )}

        {/* 会话内消息搜索栏（支持关键词 + 群成员筛选 + 按日期跳转） */}
        {searchOpen && (
          <div className="tg-animate-in z-10 flex flex-wrap items-center gap-2 border-b border-border/75 bg-card/96 px-3 py-2 backdrop-blur-md md:px-4">
            <Search size={15} className="shrink-0 text-muted-foreground" />
            <input
              ref={searchInputRef}
              type="text"
              aria-label="搜索会话内消息"
              placeholder="搜索当前会话已解密消息…"
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  navigateSearch(e.shiftKey ? -1 : 1);
                } else if (e.key === 'Escape') {
                  searchLoadAbortRef.current = true;
                  setSearchOpen(false);
                  setSearchTerm('');
                  setSearchSender('');
                }
              }}
              className="h-8 min-w-[8rem] flex-1 bg-transparent text-sm text-foreground outline-none placeholder:text-muted-foreground/75"
            />
            {room.group && group && (
              <select
                aria-label="按成员筛选"
                value={searchSender}
                onChange={(e) => setSearchSender(e.target.value)}
                className="h-7.5 max-w-[9rem] rounded-lg border border-border/80 bg-muted/70 px-2 text-xs text-foreground outline-none focus-visible:border-primary"
              >
                <option value="">全部成员</option>
                {group.members.map((gm) => (
                  <option key={gm.userId} value={gm.userId}>
                    {userDisplayName(gm)}
                  </option>
                ))}
              </select>
            )}
            <Button
              type="button"
              variant="ghost"
              aria-label="按日期跳转"
              title="按日期跳转历史"
              className="size-7.5 min-h-0 min-w-0 shrink-0 rounded-full p-0 text-muted-foreground hover:text-primary"
              onClick={() => setDateJumpOpen(true)}
            >
              <Calendar size={15} />
            </Button>
            {(searchTerm.trim() || searchSender) && (
              <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
                {searchMatches.length > 0
                  ? `${searchIdx + 1} / ${searchMatches.length}`
                  : '无匹配'}
              </span>
            )}
            {cursor && (
              <Button
                type="button"
                variant="outline"
                title={
                  loadingOlderForSearch
                    ? '点击停止继续拉取更早历史'
                    : '分段拉取更早加密历史并在本地解密检索'
                }
                className="h-7.5 min-h-0 shrink-0 rounded-lg px-2.5 text-xs"
                onClick={() => {
                  if (loadingOlderForSearch) {
                    searchLoadAbortRef.current = true;
                  } else {
                    void loadMoreHistoryForSearch();
                  }
                }}
              >
                {loadingOlderForSearch ? (
                  <>
                    <Loader2 size={12.5} className="animate-spin" />
                    加载中 · 停止
                  </>
                ) : (
                  '加载更早历史继续搜'
                )}
              </Button>
            )}
            <div className="flex shrink-0 items-center gap-0.5">
              <Button
                type="button"
                variant="ghost"
                aria-label="上一条匹配"
                disabled={searchMatches.length === 0}
                className="size-7.5 min-h-0 min-w-0 rounded-full p-0"
                onClick={() => navigateSearch(-1)}
              >
                <ChevronUp size={16} />
              </Button>
              <Button
                type="button"
                variant="ghost"
                aria-label="下一条匹配"
                disabled={searchMatches.length === 0}
                className="size-7.5 min-h-0 min-w-0 rounded-full p-0"
                onClick={() => navigateSearch(1)}
              >
                <ChevronDown size={16} />
              </Button>
              <Button
                type="button"
                variant="ghost"
                aria-label="关闭搜索"
                className="size-7.5 min-h-0 min-w-0 rounded-full p-0"
                onClick={() => {
                  searchLoadAbortRef.current = true;
                  setSearchOpen(false);
                  setSearchTerm('');
                  setSearchSender('');
                }}
              >
                <X size={15} />
              </Button>
            </div>
          </div>
        )}

        {visibleError && (
          <div
            role="alert"
            className="z-10 flex items-center justify-between gap-2 border-b border-destructive/20 bg-destructive/10 px-4 py-2 text-xs font-medium text-destructive"
          >
            <span className="min-w-0 truncate">{visibleError}</span>
            <Button
              variant="link"
              className="h-auto min-h-0 shrink-0 px-1 py-0 text-xs text-destructive underline"
              onClick={() => refresh()}
            >
              重试
            </Button>
          </div>
        )}

        <Composer
          hub={hub}
          room={room}
          groupMembers={group?.members}
          canMentionAll={canMentionAll}
          replyTo={replyTo}
          onCancelReply={() => setReplyTo(undefined)}
          editing={editing}
          onCancelEdit={() => setEditing(undefined)}
          onEdited={handleEdited}
          onEditLastOwn={editLastOwn}
          onQueued={() => {
            pinned.current = true;
            setShowJump(false);
          }}
          disabledReason={disabledReason}
        >
          <div className="relative flex min-h-0 flex-1 flex-col">
            {/* 滚动时吸顶悬浮的日期胶囊 */}
            {stickyDate && (
              <div
                aria-hidden="true"
                className={cn(
                  'pointer-events-none absolute top-2.5 right-0 left-0 z-10 flex justify-center transition-opacity duration-200',
                  showStickyDate ? 'opacity-100' : 'opacity-0',
                )}
              >
                <span className="rounded-full bg-[var(--bubble-system)] px-3 py-1 text-[11.5px] font-medium text-[var(--bubble-system-text)] shadow-sm backdrop-blur-md">
                  {stickyDate}
                </span>
              </div>
            )}

            <div
              ref={box}
              className="min-h-0 flex-1 overflow-y-auto overscroll-contain [overflow-anchor:none]"
              onScroll={(e) => {
                const el = e.currentTarget;
                const gap = el.scrollHeight - el.scrollTop - el.clientHeight;
                pinned.current = gap < 60;
                if (gap < 60) setUnreadBelow(0);
                setShowJump(gap > 260);

                // 滚近顶部自动无感加载上一页历史消息
                if (el.scrollTop < 120 && cursor && !loading) {
                  void load(cursor);
                }

                // 更新吸顶日期浮标
                const markers = list.current?.querySelectorAll<HTMLElement>('[data-day-marker]');
                if (markers && markers.length > 0) {
                  const top = el.getBoundingClientRect().top + 18;
                  let current = '';
                  for (const marker of markers) {
                    if (marker.getBoundingClientRect().top <= top) {
                      current = marker.dataset.dayMarker ?? '';
                    } else {
                      break;
                    }
                  }
                  if (current) {
                    setStickyDate(current);
                    setShowStickyDate(true);
                    clearTimeout(stickyTimer.current);
                    stickyTimer.current = setTimeout(() => setShowStickyDate(false), 1100);
                  } else {
                    setShowStickyDate(false);
                  }
                }
              }}
            >
              <div ref={list} className="mx-auto max-w-[46rem] px-3 py-4 md:px-5">
                {cursor && (
                  <div className="mb-4 flex justify-center">
                    <button
                      type="button"
                      disabled={loading}
                      onClick={() => void load(cursor)}
                      className="rounded-full bg-[var(--bubble-system)] px-4 py-1.5 text-xs font-medium text-[var(--bubble-system-text)] backdrop-blur-md transition-opacity hover:opacity-90 disabled:opacity-50"
                    >
                      {loading ? '正在加载更早消息…' : '加载更早消息'}
                    </button>
                  </div>
                )}

                {!timeline.length && !pendingMsgs.length && !visibleError && (
                  <div className="flex flex-col items-center justify-center py-16 text-center">
                    <div className="tg-glass rounded-3xl border border-border/50 px-6 py-5 shadow-sm">
                      <MessageSquare size={22} className="mx-auto text-primary" />
                      <p role="status" className="mt-2 text-sm font-medium">
                        {ready ? '还没有消息，发送第一条消息吧' : '正在加载消息…'}
                      </p>
                    </div>
                  </div>
                )}

                {timeline.map((item, tIdx) => {
                  const prevItem = timeline[tIdx - 1];
                  const showDay = !prevItem || dayKey(prevItem.createdAt) !== dayKey(item.createdAt);

                  if (item.kind === 'event') {
                    return (
                      <div key={`ev-${item.event.id}`}>
                        {showDay && (
                          <div
                            data-day-marker={dayLabel(item.createdAt)}
                            className="my-3.5 flex justify-center"
                          >
                            <span className="rounded-full bg-[var(--bubble-system)] px-3 py-1 text-[11.5px] font-medium text-[var(--bubble-system-text)] shadow-xs backdrop-blur-md">
                              {dayLabel(item.createdAt)}
                            </span>
                          </div>
                        )}
                        <div className="my-2 flex justify-center">
                          <div className="inline-flex items-center gap-2 rounded-full bg-[var(--bubble-system)] px-3.5 py-1 text-xs text-[var(--bubble-system-text)] backdrop-blur-md">
                            <span>{formatGroupEvent(item.event)}</span>
                            <time
                              className="text-[11px] opacity-80 tabular-nums"
                              dateTime={item.event.createdAt}
                              title={formatDateTime(item.event.createdAt)}
                            >
                              {timeOnly(item.event.createdAt)}
                            </time>
                          </div>
                        </div>
                      </div>
                    );
                  }

                  if (item.kind === 'tombstone_group') {
                    return (
                      <div key={`tg-${item.messages[0]!.id}`}>
                        {showDay && (
                          <div
                            data-day-marker={dayLabel(item.createdAt)}
                            className="my-3.5 flex justify-center"
                          >
                            <button
                              type="button"
                              title="点击按日期跳转历史消息"
                              onClick={() => {
                                setDateJumpValue(
                                  new Date(item.createdAt).toISOString().slice(0, 10),
                                );
                                setDateJumpOpen(true);
                              }}
                              className="rounded-full bg-[var(--bubble-system)] px-3 py-1 text-[11.5px] font-medium text-[var(--bubble-system-text)] shadow-xs backdrop-blur-md transition-opacity hover:opacity-85"
                            >
                              {dayLabel(item.createdAt)}
                            </button>
                          </div>
                        )}
                        <CollapsedTombstoneGroup items={item.messages} />
                      </div>
                    );
                  }

                  const m = item.message;
                  const prev = messages[item.msgIndex - 1];
                  const next = messages[item.msgIndex + 1];
                  const groupedTop =
                    prevItem?.kind === 'message' && isSameCluster(prev, m);
                  const groupedBottom =
                    timeline[tIdx + 1]?.kind === 'message' && isSameCluster(m, next);
                  const mine = m.senderId === self;
                  const name = nameOf(m.senderId);

                  return (
                    <div key={m.id}>
                      {showDay && (
                        <div
                          data-day-marker={dayLabel(m.createdAt)}
                          className="my-3.5 flex justify-center"
                        >
                          <button
                            type="button"
                            title="点击按日期跳转历史消息"
                            onClick={() => {
                              setDateJumpValue(new Date(m.createdAt).toISOString().slice(0, 10));
                              setDateJumpOpen(true);
                            }}
                            className="rounded-full bg-[var(--bubble-system)] px-3 py-1 text-[11.5px] font-medium text-[var(--bubble-system-text)] shadow-xs backdrop-blur-md transition-opacity hover:opacity-85"
                          >
                            {dayLabel(m.createdAt)}
                          </button>
                        </div>
                      )}
                      {firstUnreadId === m.id && (
                        <div className="my-3 flex items-center gap-3 px-2" role="separator">
                          <span className="h-px flex-1 bg-primary/35" />
                          <span className="rounded-full bg-primary/14 px-3 py-0.5 text-[11.5px] font-medium text-primary">
                            以下为未读消息
                          </span>
                          <span className="h-px flex-1 bg-primary/35" />
                        </div>
                      )}
                      {m.status === 'recalled' || m.status === 'destroyed' ? (
                        <TombstoneBubble m={m} name={name} mine={mine} />
                      ) : (
                        <MessageBubble
                          hub={hub}
                          m={m}
                          name={name}
                          avatarId={avatarOf(m.senderId)}
                          mine={mine}
                          showSender={room.group && !mine && !groupedTop}
                          showAvatar={!groupedBottom}
                          reserveAvatar
                          groupedTop={groupedTop}
                          groupedBottom={groupedBottom}
                          initial={local.current.get(m.id)}
                          revision={revision}
                          currentRoomKey={roomKey(room)}
                          gallery={conversationGallery}
                          highlighted={highlightedId === m.id}
                          searchMatch={searchMatchSet.has(m.id)}
                          highlightTerm={searchOpen ? searchTerm.trim() : ''}
                          selecting={selecting}
                          selected={selectedIds.has(m.id)}
                          gone={gone}
                          reload={load}
                          onResolved={recordPayload}
                          onOpenMenu={(x, y, payload) =>
                            setMenu({
                              message: m,
                              payload: payload ?? resolvedPayloads.get(m.id),
                              mine,
                              x,
                              y,
                            })
                          }
                          onQuickReply={(payload) => startReply(m, payload)}
                          onReact={(emoji) => void toggleReaction(m, emoji)}
                          onJumpTo={(id) => void jumpToMessage(id)}
                          onViewReplies={(payload) =>
                            setRepliesTarget({
                              message: m,
                              payload: payload ?? resolvedPayloads.get(m.id),
                            })
                          }
                          onViewDetails={() => setDetailsTarget(m)}
                          onOpenProfile={(uid) => setProfileUserId(uid)}
                          onToggleSelect={(shiftKey) => toggleSelect(m.id, shiftKey)}
                        />
                      )}
                    </div>
                  );
                })}

                {/* 乐观发送中 / 失败可重试气泡 */}
                {pendingMsgs.map((pm) => (
                  <article
                    key={pm.tempId}
                    className="mt-2 flex items-end justify-end gap-2.5 px-1"
                  >
                    {pm.status === 'failed' && (
                      <div className="flex items-center gap-1 text-xs">
                        <Button
                          type="button"
                          variant="outline"
                          className="h-7 min-h-0 rounded-full px-2.5 text-[11.5px] text-destructive border-destructive/35 hover:bg-destructive/10"
                          onClick={() => pm.retry?.()}
                        >
                          <RotateCcw size={12} />
                          重试
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          aria-label="删除失败消息"
                          className="size-7 min-h-0 min-w-0 rounded-full p-0 text-muted-foreground hover:text-destructive"
                          onClick={pm.cancel}
                        >
                          <Trash2 size={13} />
                        </Button>
                      </div>
                    )}
                    <div
                      className={cn(
                        'tg-bubble-out relative max-w-[82%] min-w-0 rounded-[16px] rounded-br-none px-3.5 py-2 leading-[1.48] md:max-w-[min(80%,34rem)]',
                        (pm.status === 'queued' || pm.status === 'preparing' || pm.status === 'sending') &&
                          'opacity-80',
                        pm.status === 'failed' && 'ring-2 ring-destructive/75',
                      )}
                    >
                      {pm.files && pm.files.length > 0 && (
                        <div className="mb-1 space-y-1 text-xs font-medium text-white/90">
                          {pm.files.map((f, idx) => (
                            <LocalPreview key={`${f.name}-${idx}`} file={f} />
                          ))}
                        </div>
                      )}
                      {pm.text && <Content payload={{ type: 'text', text: pm.text }} inverse />}
                      <div className="mt-1 flex items-center justify-end gap-1.5 text-[11px] text-[var(--bubble-out-meta)]">
                        {pm.status === 'failed' ? (
                          <span className="inline-flex items-center gap-1 text-amber-200">
                            <AlertCircle size={12} />
                            {pm.error || '发送失败'}
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1">
                            <Clock size={11.5} />
                            {pm.status === 'preparing'
                              ? pm.progress !== undefined
                                ? `加密上传中 ${pm.progress}%`
                                : '加密准备中…'
                              : pm.status === 'queued'
                                ? '等待发送…'
                                : '发送中…'}
                            {pm.status !== 'sending' && (
                              <button
                                type="button"
                                aria-label="取消发送"
                                className="rounded-full p-1 hover:bg-black/10"
                                onClick={pm.cancel}
                              >
                                <X size={14} />
                              </button>
                            )}
                          </span>
                        )}
                      </div>
                    </div>
                    <div className="w-8 shrink-0">
                      <EntityAvatar
                        seed={self}
                        name={userDisplayName(selfUser)}
                        avatarId={selfUser.avatarId}
                        size="xs"
                      />
                    </div>
                  </article>
                ))}
              </div>
            </div>

            {/* 多选模式浮动操作条 */}
            {selecting && (
              <div className="tg-animate-in mx-auto mb-2 flex w-[calc(100%-1.5rem)] max-w-[46rem] items-center justify-between gap-2 rounded-2xl border border-border/75 bg-card/98 px-3.5 py-2 shadow-lg backdrop-blur-md">
                <div className="flex items-center gap-2 text-sm font-medium">
                  <Button
                    type="button"
                    variant="ghost"
                    aria-label="退出多选"
                    className="size-8 min-h-0 min-w-0 rounded-full p-0"
                    onClick={exitSelectMode}
                  >
                    <X size={16} />
                  </Button>
                  <span>已选 {selectedIds.size} 条</span>
                </div>
                <div className="flex items-center gap-1.5">
                  <Button
                    type="button"
                    variant="outline"
                    className="h-8.5 min-h-0 rounded-xl px-3 text-xs"
                    onClick={batchCopySelected}
                  >
                    <Copy size={13.5} />
                    复制
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    className="h-8.5 min-h-0 rounded-xl px-3 text-xs"
                    onClick={batchForwardSelected}
                  >
                    <Forward size={13.5} />
                    转发
                  </Button>
                  {selectedMessages.some((m) => m.senderId === self && m.status === 'active') && (
                    <Button
                      type="button"
                      variant="outline"
                      className="h-8.5 min-h-0 rounded-xl border-destructive/35 px-3 text-xs text-destructive hover:bg-destructive/10"
                      onClick={() => void batchRecallSelected()}
                    >
                      <Undo2 size={13.5} />
                      撤回
                    </Button>
                  )}
                </div>
              </div>
            )}

            {/* 右下角悬浮 @未读提及 & 回到底部按钮 */}
            {(unreadMentions.length > 0 || showJump || unreadBelow > 0) && (
              <div className="absolute right-4 bottom-3 z-20 flex flex-col items-center gap-2.5">
                {unreadMentions.length > 0 && (
                  <button
                    type="button"
                    aria-label="跳转到未读提及"
                    title={`有 ${unreadMentions.length} 条 @提及，点击跳转`}
                    onClick={jumpToNextMention}
                    className="tg-animate-pop relative grid size-10 place-items-center rounded-full border border-primary/40 bg-card text-primary shadow-lg transition-transform hover:scale-105"
                  >
                    <span className="absolute -top-2.5 left-1/2 -translate-x-1/2 rounded-full bg-primary px-1.5 py-0.5 text-[10.5px] leading-none font-semibold text-primary-foreground tabular-nums shadow-xs">
                      {unreadMentions.length}
                    </span>
                    <AtSign size={18} />
                  </button>
                )}
                {(showJump || unreadBelow > 0) && (
                  <button
                    type="button"
                    aria-label="回到底部"
                    title="回到底部"
                    onClick={jumpToBottom}
                    className="tg-animate-pop relative grid size-10 place-items-center rounded-full border border-border/70 bg-card text-foreground shadow-lg transition-transform hover:scale-105"
                  >
                    {unreadBelow > 0 && (
                      <span className="absolute -top-2.5 left-1/2 -translate-x-1/2 rounded-full bg-primary px-1.5 py-0.5 text-[10.5px] leading-none font-semibold text-primary-foreground tabular-nums shadow-xs">
                        {unreadBelow > 99 ? '99+' : unreadBelow}
                      </span>
                    )}
                    <ArrowDown size={18} />
                  </button>
                )}
              </div>
            )}
          </div>
        </Composer>
      </section>

      {/* 右侧会话信息栏 */}
      {infoOpen && (
        <>
          <div className="hidden w-[328px] shrink-0 border-l border-border/80 xl:flex">
            <RoomInfoPanel
              room={room}
              group={group}
              hub={hub}
              self={self}
              selfRole={selfUser.role}
              messages={messages}
              payloads={resolvedPayloads}
              hasMoreHistory={!!cursor}
              loadingHistory={loading}
              onLoadMoreHistory={() => cursor && void load(cursor)}
              onJumpToMessage={(id) => void jumpToMessage(id)}
              back={back}
              updated={() => {
                updateGroup();
                hub.refresh();
              }}
              close={() => setInfoOpen(false)}
            />
          </div>
          <div className="fixed inset-0 z-30 flex justify-end bg-black/40 backdrop-blur-[1px] xl:hidden">
            <button
              type="button"
              aria-label="关闭详情栏背景"
              className="flex-1 cursor-default"
              onClick={() => setInfoOpen(false)}
            />
            <div className="h-full w-[min(22rem,88vw)] border-l border-border/80 shadow-2xl">
              <RoomInfoPanel
                room={room}
                group={group}
                hub={hub}
                self={self}
                selfRole={selfUser.role}
                messages={messages}
                payloads={resolvedPayloads}
                hasMoreHistory={!!cursor}
                loadingHistory={loading}
                onLoadMoreHistory={() => cursor && void load(cursor)}
                onJumpToMessage={(id) => void jumpToMessage(id)}
                back={back}
                updated={() => {
                  updateGroup();
                  hub.refresh();
                }}
                close={() => setInfoOpen(false)}
              />
            </div>
          </div>
        </>
      )}

      {/* 群聊信息居中弹窗（与侧边栏内容一致，由三点按钮打开） */}
      {infoModalOpen && (
        <RoomInfoPanel
          variant="modal"
          room={room}
          group={group}
          hub={hub}
          self={self}
          selfRole={selfUser.role}
          messages={messages}
          payloads={resolvedPayloads}
          hasMoreHistory={!!cursor}
          loadingHistory={loading}
          onLoadMoreHistory={() => cursor && void load(cursor)}
          onJumpToMessage={(id) => void jumpToMessage(id)}
          back={back}
          updated={() => {
            updateGroup();
            hub.refresh();
          }}
          close={() => setInfoModalOpen(false)}
        />
      )}

      {/* Telegram 风格二级菜单 */}
      {menu && (
        <MessageContextMenu
          state={menu}
          isAdmin={isAdmin}
          isPinned={pinnedIdSet.has(menu.message.id)}
          onClose={() => setMenu(undefined)}
          onReact={(emoji) => void toggleReaction(menu.message, emoji)}
          onReply={() => startReply(menu.message, menu.payload)}
          onViewReplies={() =>
            setRepliesTarget({ message: menu.message, payload: menu.payload })
          }
          onViewDetails={() => setDetailsTarget(menu.message)}
          onTogglePin={() => void togglePinMessage(menu.message)}
          onEdit={() => {
            if (!menu.payload) return;
            setReplyTo(undefined);
            setEditing({ message: menu.message, payload: menu.payload });
          }}
          onViewEditHistory={() =>
            setEditHistoryTarget({ message: menu.message, payload: menu.payload })
          }
          onCopyText={() => {
            const txt = menu.payload && 'text' in menu.payload ? menu.payload.text : undefined;
            if (txt) void copyText(txt, '已复制文本');
          }}
          onCopyImage={() => void copyImageFromPayload(menu.payload)}
          onSaveMedia={() => void saveMediaFromPayload(menu.payload)}
          onCopyLink={() => copyMessageLink(menu.message)}
          onForward={() => {
            if (menu.payload) {
              setForwardItems([
                {
                  payload: menu.payload,
                  senderId: menu.message.senderId,
                  senderName: nameOf(menu.message.senderId),
                },
              ]);
            }
          }}
          onSelect={() => {
            lastSelectedIdRef.current = menu.message.id;
            setSelecting(true);
            setSelectedIds(new Set([menu.message.id]));
          }}
          onRecall={() => setRecallTarget(menu.message)}
        />
      )}

      {/* 撤回确认弹窗 */}
      {recallTarget && (
        <Panel
          title="撤回这条消息？"
          hint="撤回后，对方与其他设备都将同步移除该消息内容。"
          close={() => setRecallTarget(undefined)}
          danger
          label="撤回"
          submit={async () => {
            if ('groupId' in recallTarget) {
              await chat.groups.recallGroupMessage(recallTarget.groupId, recallTarget.id);
            } else {
              await chat.recall(recallTarget.id);
            }
            gone(recallTarget.id, 'recalled');
            hub.refresh();
          }}
        />
      )}

      {/* 管理员专属编辑历史弹窗 */}
      {editHistoryTarget && isAdmin && (
        <EditHistoryModal
          hub={hub}
          message={editHistoryTarget.message}
          currentPayload={editHistoryTarget.payload}
          close={() => setEditHistoryTarget(undefined)}
        />
      )}

      {/* 转发弹窗（含转发来源标记与可选附言） */}
      {forwardItems && (
        <ForwardModal
          hub={hub}
          rooms={rooms}
          selfRole={selfUser.role}
          permissions={permissions}
          items={forwardItems}
          close={() => setForwardItems(undefined)}
        />
      )}

      {/* 群公告详情 / 编辑弹窗（支持 Markdown 渲染与预览） */}
      {room.group && group && announcementModalOpen && (
        announcementEditing && isGroupManager ? (
          <Panel
            title="编辑群公告"
            hint="支持 Markdown 语法；保存后将在群内顶部横幅与时间线提示全体成员，留空保存即清空。"
            label="发布公告"
            close={() => {
              setAnnouncementEditing(false);
              setAnnouncementPreview(false);
              setAnnouncementModalOpen(false);
            }}
            submit={async () => {
              const next = announcementDraft.trim() || null;
              await patchGroup(group.id, { announcement: next });
              hub.notify(next ? '群公告已更新' : '群公告已清空');
              updateGroup();
              hub.refresh();
              setAnnouncementEditing(false);
              setAnnouncementPreview(false);
            }}
          >
            <div className="grid gap-2">
              <div className="flex items-center justify-between gap-2">
                <div className="inline-flex rounded-lg bg-muted p-0.5 text-xs">
                  <button
                    type="button"
                    onClick={() => setAnnouncementPreview(false)}
                    className={cn(
                      'rounded-md px-2.5 py-1 font-medium transition-colors',
                      !announcementPreview
                        ? 'bg-card text-foreground shadow-xs'
                        : 'text-muted-foreground hover:text-foreground',
                    )}
                  >
                    编辑
                  </button>
                  <button
                    type="button"
                    onClick={() => setAnnouncementPreview(true)}
                    className={cn(
                      'rounded-md px-2.5 py-1 font-medium transition-colors',
                      announcementPreview
                        ? 'bg-card text-foreground shadow-xs'
                        : 'text-muted-foreground hover:text-foreground',
                    )}
                  >
                    预览
                  </button>
                </div>
                <span className="text-[11px] text-muted-foreground">
                  {announcementDraft.length}/{GROUP_ANNOUNCEMENT_MAX}
                </span>
              </div>
              {announcementPreview ? (
                <div className="max-h-60 min-h-[7.5rem] overflow-y-auto rounded-xl border border-border/75 bg-muted/40 px-3.5 py-2.5 text-sm leading-6 text-foreground">
                  {announcementDraft.trim() ? (
                    <Markdown text={announcementDraft} />
                  ) : (
                    <p className="text-muted-foreground">暂无公告内容（保存将清空群公告）</p>
                  )}
                </div>
              ) : (
                <Textarea
                  aria-label="群公告内容"
                  rows={5}
                  maxLength={GROUP_ANNOUNCEMENT_MAX}
                  placeholder="输入群公告内容（支持 Markdown：标题、列表、粗体、链接、代码块等）…"
                  value={announcementDraft}
                  onChange={(e) => setAnnouncementDraft(e.target.value)}
                />
              )}
            </div>
          </Panel>
        ) : (
          <Panel
            title="群公告"
            hint={
              group.announcementUpdatedAt
                ? `${group.announcementUpdatedBy ? `${nameOf(group.announcementUpdatedBy)} ` : ''}更新于 ${formatDateTime(group.announcementUpdatedAt)}`
                : undefined
            }
            close={() => setAnnouncementModalOpen(false)}
          >
            <div className="max-h-72 overflow-y-auto rounded-2xl bg-muted/50 px-3.5 py-3 text-sm leading-6 text-foreground">
              {announcementText ? (
                <Markdown text={announcementText} />
              ) : (
                <p className="text-muted-foreground">暂无群公告</p>
              )}
            </div>
            <div className="flex items-center justify-end gap-2 pt-1">
              {isGroupManager && (
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => {
                    setAnnouncementDraft(announcementText ?? '');
                    setAnnouncementPreview(false);
                    setAnnouncementEditing(true);
                  }}
                >
                  <Pencil size={14} />
                  编辑公告
                </Button>
              )}
              <Button type="button" onClick={() => setAnnouncementModalOpen(false)}>
                知道了
              </Button>
            </div>
          </Panel>
        )
      )}

      {/* 全部置顶消息列表弹窗 */}
      {pinsModalOpen && (
        <PinnedMessagesModal
          pins={pins}
          messages={messages}
          resolvedPayloads={resolvedPayloads}
          nameOf={nameOf}
          onJump={(id) => void jumpToMessage(id)}
          onUnpin={(messageId) => {
            const targetMsg = messages.find((m) => m.id === messageId);
            if (targetMsg) {
              void togglePinMessage(targetMsg);
            } else {
              const req = room.group
                ? api.unpinGroupMessage(room.id, messageId)
                : api.unpinMessage(messageId);
              void req.then(loadPins).catch((e) => hub.notify(explain(e)));
            }
          }}
          close={() => setPinsModalOpen(false)}
        />
      )}

      {/* 按日期跳转历史弹窗 */}
      {dateJumpOpen && (
        <Panel
          title="按日期跳转历史消息"
          hint="选择目标日期，自动定位至当天及之后的首条消息"
          label="跳转到该日期"
          close={() => setDateJumpOpen(false)}
          submit={async () => {
            await jumpToDate(dateJumpValue);
          }}
        >
          <input
            type="date"
            aria-label="选择目标日期"
            value={dateJumpValue}
            max={new Date().toISOString().slice(0, 10)}
            onChange={(e) => setDateJumpValue(e.target.value)}
            className="h-11 w-full rounded-xl border border-input bg-card px-3.5 text-sm focus-visible:border-primary focus-visible:ring-2 focus-visible:ring-primary/15 focus-visible:outline-none"
          />
        </Panel>
      )}

      {/* 回复列表抽屉 */}
      {repliesTarget && (
        <RepliesModal
          target={repliesTarget.message}
          targetPayload={repliesTarget.payload}
          replies={messages.filter((m) => m.replyToId === repliesTarget.message.id)}
          resolvedPayloads={resolvedPayloads}
          nameOf={nameOf}
          avatarOf={avatarOf}
          onJump={(id) => void jumpToMessage(id)}
          close={() => setRepliesTarget(undefined)}
        />
      )}

      {/* 已读成员与表情回应详情弹窗 */}
      {detailsTarget && (
        <MessageInfoModal message={detailsTarget} close={() => setDetailsTarget(undefined)} />
      )}

      {/* 点击头像/昵称弹出的个人名片卡片 */}
      {profileData && (
        <UserProfileModal
          profile={profileData}
          isSelf={profileData.id === self}
          online={hub.onlineIds.has(profileData.id)}
          trustState={
            profileData.id === self
              ? 'unverified'
              : getUserTrustState(
                  profileData.id,
                  userDirectory.get(profileData.id)?.devices ??
                    groupMemberMap.get(profileData.id)?.devices ??
                    [],
                )
          }
          canDirect={
            isAdmin ||
            (profileData.role === 'admin'
              ? permissions.allowMemberAdminChat
              : permissions.allowMemberPrivateChat)
          }
          onStartDirect={() =>
            onOpenDirect?.({
              id: profileData.id,
              name: userDisplayName(profileData),
              displayName: profileData.displayName,
              bio: profileData.bio,
              avatarId: profileData.avatarId,
              peerRole: profileData.role,
            })
          }
          onVerify={() =>
            setVerifyTarget({ id: profileData.id, name: userDisplayName(profileData) })
          }
          close={() => setProfileUserId(undefined)}
        />
      )}
    </div>
  );
}

function TombstoneBubble({ m, name, mine }: { m: Message; name: string; mine: boolean }) {
  const expired =
    m.status === 'destroyed' && !!m.expiresAt && Date.parse(m.expiresAt) <= Date.now();
  const notice =
    m.status === 'recalled'
      ? mine
        ? '你撤回了一条消息'
        : `${name} 撤回了一条消息`
      : expired
        ? '一条消息已到期自动删除'
        : m.burn.mode !== 'off'
          ? '一条阅后即焚消息已销毁'
          : '一条历史消息已被留痕清理';

  return (
    <article data-status={m.status} className="my-2 flex justify-center">
      <div
        role="status"
        className="inline-flex items-center gap-2 rounded-full bg-[var(--bubble-system)] px-3.5 py-1 text-xs text-[var(--bubble-system-text)] backdrop-blur-md"
      >
        <span>{notice}</span>
        <time
          className="text-[11px] opacity-80 tabular-nums"
          dateTime={m.createdAt}
          title={formatDateTime(m.createdAt)}
        >
          {timeOnly(m.createdAt)}
        </time>
      </div>
    </article>
  );
}

/**
 * 连续到期/清理墓碑自动折叠合并组件：既绝不悄无声息消失，又避免成百上千条墓碑刷屏。
 */
function CollapsedTombstoneGroup({ items }: { items: Message[] }) {
  const [expanded, setExpanded] = useState(false);
  const first = items[0]!;
  const last = items[items.length - 1]!;
  const range = `${timeOnly(first.createdAt)} – ${timeOnly(last.createdAt)}`;

  return (
    <article data-status="destroyed-group" className="my-2 flex flex-col items-center gap-1.5">
      <button
        type="button"
        aria-expanded={expanded}
        onClick={() => setExpanded((v) => !v)}
        className="inline-flex items-center gap-2 rounded-full bg-[var(--bubble-system)] px-3.5 py-1 text-xs text-[var(--bubble-system-text)] backdrop-blur-md transition-opacity hover:opacity-90"
      >
        <span>
          已有 {items.length} 条历史消息到期或被留痕清理（{range}）
        </span>
        <span className="font-medium underline underline-offset-2 opacity-90">
          {expanded ? '收起' : '展开明细'}
        </span>
      </button>
      {expanded && (
        <div className="flex flex-wrap justify-center gap-1 px-4">
          {items.map((m) => (
            <span
              key={m.id}
              data-message-id={m.id}
              title={formatDateTime(m.createdAt)}
              className="rounded-full bg-[var(--bubble-system)] px-2.5 py-0.5 text-[11px] tabular-nums text-[var(--bubble-system-text)] opacity-85"
            >
              {m.burn.mode !== 'off'
                ? '阅后即焚'
                : m.expiresAt && Date.parse(m.expiresAt) <= Date.now()
                  ? '到期清空'
                  : '留痕清理'}{' '}
              {timeOnly(m.createdAt)}
            </span>
          ))}
        </div>
      )}
    </article>
  );
}
