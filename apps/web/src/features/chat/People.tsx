import { useState, useEffect, useMemo, useRef } from 'react';
import { Dialog as DialogPrimitive } from 'radix-ui';
import {
  GROUP_ANNOUNCEMENT_MAX,
  GROUP_AUTO_CLEAR_DAYS_MAX,
  GROUP_AUTO_CLEAR_DAYS_MIN,
  type GroupDetail,
  type MemberPermissions,
  type UserRole,
} from '@seplex/shared';
import {
  ArrowLeft,
  AtSign,
  Bookmark,
  Camera,
  Check,
  ChevronRight,
  Clock,
  Copy,
  CornerUpRight,
  Crown,
  Ellipsis,
  Eraser,
  ExternalLink,
  FileText,
  Flame,
  Headphones,
  Image as ImageIcon,
  Link2,
  LogOut,
  Megaphone,
  Mic,
  MicOff,
  Pencil,
  RefreshCw,
  Search,
  Shield,
  ShieldCheck,
  ShieldOff,
  Trash2,
  UserMinus,
  UserPlus,
  Users,
  Video,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { EntityAvatar, prepareAvatarBlob } from '@/components/ui/entity-avatar';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { api } from '@/lib/device';
import { explain, formatDateTime, userDisplayName } from '@/lib/account';
import type { Payload } from '@/core/messaging';
import { cn } from '@/lib/utils';
import {
  add,
  clearGroupHistory,
  createGroup,
  muteMember,
  remove,
  rename,
  revokeInviteLink,
  rotateInviteLink,
  setMemberRole,
  transferOwner,
  updateGroup,
} from './groups';
import {
  AudioFileCard,
  FileCard,
  MediaTile,
  VoicePlayer,
  isAudioFilePayload,
  type FilePayload,
  type VisualMedia,
  type VoicePayload,
} from './Media';
import type { Hub, Room, Person, Message } from './model';
import { roomKey, stripMarkdownPreview } from './model';
import { Markdown } from './Markdown';
import { Panel } from './Panel';
import { Verify } from './Verify';

const AUTO_CLEAR_PRESETS = [
  { value: 'off', label: '不自动清空（永久保留）' },
  { value: '1', label: '1 天后自动清空' },
  { value: '7', label: '7 天后自动清空' },
  { value: '30', label: '30 天后自动清空' },
  { value: '90', label: '90 天后自动清空' },
  { value: '365', label: '365 天后自动清空' },
  { value: 'custom', label: '自定义天数…' },
] as const;

const URL_REGEX = /https?:\/\/[^\s<>()[\]{}"'`]+/gi;

function extractLinks(text: string): string[] {
  const found = text.match(URL_REGEX);
  if (!found) return [];
  return found
    .map((raw) => raw.replace(/[.,;:!?。，；：！？）】》]+$/, ''))
    .filter((u) => {
      try {
        const parsed = new URL(u);
        return parsed.protocol === 'http:' || parsed.protocol === 'https:';
      } catch {
        return false;
      }
    });
}

export function autoClearLabel(days: number | null | undefined): string {
  return days ? `每 ${days} 天自动清空` : '不自动清空';
}

type Picker = {
  self: string;
  selfRole?: UserRole;
  permissions?: MemberPermissions;
  close: () => void;
} & (
  | { mode: 'create' | 'direct'; enter: (room: Room) => void }
  | { mode: 'add'; group: GroupDetail; updated: () => void }
);

export function People(props: Picker) {
  const [users, set] = useState<Person[]>(),
    [ids, pick] = useState<string[]>([]),
    [name, change] = useState(''),
    [filter, setFilter] = useState(''),
    [error, fail] = useState(''),
    [attempt, retry] = useState(0);

  useEffect(() => {
    let live = true;
    api
      .users()
      .then((r) => {
        if (live) set(r.users);
      })
      .catch((e) => {
        if (live) fail(explain(e));
      });
    return () => {
      live = false;
    };
  }, [attempt]);

  const term = filter.trim().toLowerCase();
  const canDirectTarget = (u: Person) => {
    if (props.mode !== 'direct' || props.selfRole === 'admin' || !props.permissions) return true;
    return u.role === 'admin'
      ? props.permissions.allowMemberAdminChat
      : props.permissions.allowMemberPrivateChat;
  };
  const list = users?.filter(
    (u) =>
      u.id !== props.self &&
      canDirectTarget(u) &&
      (props.mode !== 'add' || !props.group.members.some((m) => m.userId === u.id)) &&
      (!term ||
        u.username.toLowerCase().includes(term) ||
        (u.displayName ?? '').toLowerCase().includes(term)),
  );
  const title = { create: '创建群聊', direct: '发起私聊', add: '添加成员' }[props.mode];

  return (
    <Panel
      title={title}
      label={title}
      close={props.close}
      hint={props.mode === 'direct' ? '选择联系人开始聊天' : `已选 ${ids.length} 人`}
      disabled={props.mode === 'create' ? !name.trim() : !ids.length}
      submit={
        props.mode === 'direct'
          ? undefined
          : async () => {
              if (props.mode === 'add') {
                await add(props.group.id, ids);
                props.updated();
              } else if (props.mode === 'create')
                props.enter({ ...(await createGroup(name.trim(), ids)), group: true });
            }
      }
    >
      {props.mode === 'create' && (
        <Input
          placeholder="输入群聊名称（1–64 字）"
          aria-label="群名"
          value={name}
          onChange={(e) => change(e.target.value)}
          maxLength={64}
          required
        />
      )}
      <div className="flex items-center gap-2 rounded-full bg-muted/85 px-3.5 text-muted-foreground focus-within:bg-card focus-within:ring-2 focus-within:ring-primary/20">
        <Search size={15} />
        <input
          type="text"
          aria-label="筛选用户"
          placeholder="搜索用户名…"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          className="h-9 min-w-0 flex-1 bg-transparent text-sm text-foreground outline-none placeholder:text-muted-foreground/75"
        />
        {filter && (
          <button
            type="button"
            aria-label="清除筛选"
            onClick={() => setFilter('')}
            className="grid size-6 place-items-center rounded-full hover:bg-muted"
          >
            <X size={13} />
          </button>
        )}
      </div>
      <div className="max-h-[42dvh] min-w-0 space-y-1 overflow-y-auto overscroll-contain text-sm">
        {error ? (
          <p role="alert" className="rounded-xl bg-destructive/10 p-3 text-destructive">
            {error}
            <Button
              type="button"
              variant="link"
              onClick={() => {
                fail('');
                retry((n) => n + 1);
              }}
            >
              重试
            </Button>
          </p>
        ) : !list ? (
          <p role="status" className="py-6 text-center text-sm text-muted-foreground">
            正在加载用户…
          </p>
        ) : !list.length ? (
          <p className="py-6 text-center text-sm text-muted-foreground">
            {term ? '没有匹配的用户' : '暂无可选用户'}
          </p>
        ) : (
          list.map((u) => {
            const checked = ids.includes(u.id);
            const label = userDisplayName(u);
            return props.mode === 'direct' ? (
              <button
                type="button"
                key={u.id}
                className="flex min-h-12 w-full items-center gap-3 rounded-2xl px-2.5 py-2 text-left transition-colors hover:bg-muted/80"
                onClick={() =>
                  props.enter({
                    group: false,
                    id: u.id,
                    name: label,
                    displayName: u.displayName,
                    bio: u.bio,
                    avatarId: u.avatarId,
                    peerRole: u.role,
                  })
                }
              >
                <EntityAvatar seed={u.id} name={label} avatarId={u.avatarId} size="sm" />
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-1.5">
                    <span className="truncate font-medium" title={label}>
                      {label}
                    </span>
                    {u.role === 'admin' && (
                      <span className="shrink-0 rounded bg-accent px-1.5 py-0.5 text-[10px] font-medium text-accent-foreground">
                        管理员
                      </span>
                    )}
                  </span>
                  <span className="block truncate text-xs text-muted-foreground">
                    {u.displayName ? `@${u.username} · ` : ''}
                    {u.bio ? u.bio : `${u.devices.length} 台活跃设备`}
                  </span>
                </span>
              </button>
            ) : (
              <label
                className={cn(
                  'flex min-h-12 cursor-pointer items-center gap-3 rounded-2xl px-2.5 py-2 transition-colors',
                  checked ? 'bg-accent/80' : 'hover:bg-muted/80',
                )}
                key={u.id}
              >
                <input
                  className="sr-only"
                  type="checkbox"
                  checked={checked}
                  onChange={(e) =>
                    pick(e.target.checked ? [...ids, u.id] : ids.filter((id) => id !== u.id))
                  }
                />
                <EntityAvatar seed={u.id} name={label} avatarId={u.avatarId} size="sm" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-medium" title={label}>
                    {label}
                  </span>
                  <span className="block truncate text-xs text-muted-foreground">
                    {u.displayName ? `@${u.username} · ` : ''}
                    {u.devices.length} 台活跃设备
                  </span>
                </span>
                <span
                  aria-hidden="true"
                  className={cn(
                    'grid size-5 shrink-0 place-items-center rounded-full border transition-colors',
                    checked
                      ? 'border-primary bg-primary text-primary-foreground'
                      : 'border-input bg-card',
                  )}
                >
                  {checked && <Check size={13} strokeWidth={3} />}
                </span>
              </label>
            );
          })
        )}
      </div>
    </Panel>
  );
}

/**
 * 群聊定时清空天数设置弹窗（群主 & 后台管理员共用）
 */
export function GroupAutoClearPanel({
  groupName,
  currentDays,
  onSave,
  close,
}: {
  groupName: string;
  currentDays: number | null;
  onSave: (autoClearDays: number | null, applyToExisting: boolean) => Promise<void>;
  close: () => void;
}) {
  const initialChoice =
    currentDays == null
      ? 'off'
      : AUTO_CLEAR_PRESETS.some((p) => p.value === String(currentDays))
        ? String(currentDays)
        : 'custom';
  const [choice, setChoice] = useState<string>(initialChoice);
  const [customDays, setCustomDays] = useState<string>(currentDays ? String(currentDays) : '14');
  const [applyToExisting, setApplyToExisting] = useState<boolean>(false);

  function resolveDays(): number | null {
    if (choice === 'off') return null;
    const n = choice === 'custom' ? Number(customDays) : Number(choice);
    if (
      !Number.isSafeInteger(n) ||
      n < GROUP_AUTO_CLEAR_DAYS_MIN ||
      n > GROUP_AUTO_CLEAR_DAYS_MAX
    ) {
      throw new Error(
        `清空天数须为 ${GROUP_AUTO_CLEAR_DAYS_MIN}–${GROUP_AUTO_CLEAR_DAYS_MAX} 的整数`,
      );
    }
    return n;
  }

  return (
    <Panel
      title={`定时清空 · ${groupName}`}
      hint="设置该群消息保留天数。到期后服务端会自动清理对应消息与附件。"
      label="保存设置"
      close={close}
      submit={async () => {
        const days = resolveDays();
        await onSave(days, days !== null && applyToExisting);
      }}
    >
      <div className="grid gap-3">
        <label className="grid gap-1.5 text-sm font-medium">
          清空周期
          <select
            aria-label="群清空周期"
            value={choice}
            onChange={(e) => setChoice(e.target.value)}
            className="h-11 w-full rounded-xl border border-input bg-card px-3.5 text-sm focus-visible:border-primary focus-visible:ring-2 focus-visible:ring-primary/15 focus-visible:outline-none"
          >
            {AUTO_CLEAR_PRESETS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </label>

        {choice === 'custom' && (
          <div className="flex items-center gap-2">
            <Input
              aria-label="自定义清空天数"
              type="number"
              min={GROUP_AUTO_CLEAR_DAYS_MIN}
              max={GROUP_AUTO_CLEAR_DAYS_MAX}
              step={1}
              required
              value={customDays}
              onChange={(e) => setCustomDays(e.target.value)}
              placeholder="输入天数（1–3650）"
            />
            <span className="shrink-0 text-sm text-muted-foreground">天</span>
          </div>
        )}

        {choice !== 'off' && (
          <label className="flex cursor-pointer items-start gap-2.5 rounded-2xl border border-border/80 bg-muted/45 p-3.5 text-sm transition-colors hover:bg-muted/70">
            <input
              type="checkbox"
              checked={applyToExisting}
              onChange={(e) => setApplyToExisting(e.target.checked)}
              className="mt-0.5 size-4 shrink-0 accent-primary"
            />
            <span className="min-w-0 leading-5">
              <span className="block font-medium text-foreground">同时应用到已有历史消息</span>
              <span className="mt-0.5 block text-xs text-muted-foreground">
                勾选后，该群中已超过设定天数的旧消息与附件将立即清空；不勾选则仅对之后的新消息生效。
              </span>
            </span>
          </label>
        )}
      </div>
    </Panel>
  );
}

const CLEAR_HISTORY_SCOPES = [
  { value: 'all', label: '全部历史消息' },
  { value: '1', label: '1 天前的历史消息' },
  { value: '7', label: '7 天前的历史消息' },
  { value: '30', label: '30 天前的历史消息' },
  { value: '90', label: '90 天前的历史消息' },
  { value: 'date', label: '指定日期之前…' },
] as const;

const MUTE_DURATION_PRESETS = [
  { value: '10', label: '禁言 10 分钟', minutes: 10 },
  { value: '60', label: '禁言 1 小时', minutes: 60 },
  { value: '1440', label: '禁言 24 小时', minutes: 24 * 60 },
  { value: 'forever', label: '永久禁言（直至手动解除）', minutes: null },
] as const;

/**
 * 群聊按时间留痕清理弹窗（群主与系统管理员共用；严禁静默消失，必然留下系统审计事件与折叠墓碑）
 */
export function ClearGroupHistoryPanel({
  groupName,
  onClear,
  close,
}: {
  groupName: string;
  onClear: (req: { beforeDays?: number; beforeAt?: string }) => Promise<void>;
  close: () => void;
}) {
  const [scope, setScope] = useState<string>('7');
  const [beforeDate, setBeforeDate] = useState<string>(() => {
    const d = new Date(Date.now() - 7 * 86_400_000);
    return d.toISOString().slice(0, 10);
  });

  function resolveRequest(): { beforeDays?: number; beforeAt?: string } {
    if (scope === 'all') return {};
    if (scope === 'date') {
      if (!beforeDate) throw new Error('请选择截止日期');
      const parsed = new Date(`${beforeDate}T23:59:59.999Z`);
      if (Number.isNaN(parsed.getTime())) throw new Error('日期格式无效');
      return { beforeAt: parsed.toISOString() };
    }
    return { beforeDays: Number(scope) };
  }

  return (
    <Panel
      title={`留痕清理历史消息 · ${groupName}`}
      hint="仅群主或系统管理员可执行。销毁正文与附件的同时保留完整审计记录。"
      label="确认留痕清理"
      danger
      close={close}
      submit={async () => {
        await onClear(resolveRequest());
      }}
    >
      <div className="grid gap-3">
        <label className="grid gap-1.5 text-sm font-medium">
          清理范围
          <select
            aria-label="清理范围"
            value={scope}
            onChange={(e) => setScope(e.target.value)}
            className="h-11 w-full rounded-xl border border-input bg-card px-3.5 text-sm focus-visible:border-primary focus-visible:ring-2 focus-visible:ring-primary/15 focus-visible:outline-none"
          >
            {CLEAR_HISTORY_SCOPES.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </label>

        {scope === 'date' && (
          <label className="grid gap-1.5 text-sm font-medium">
            清理此日期及之前的消息
            <Input
              aria-label="截止日期"
              type="date"
              required
              value={beforeDate}
              onChange={(e) => setBeforeDate(e.target.value)}
            />
          </label>
        )}

        <p className="rounded-2xl border border-amber-500/30 bg-amber-500/10 p-3 text-xs leading-5 text-amber-900 dark:text-amber-200">
          清理后将永久销毁范围内的消息密文与服务器附件，并在群内写入不可删除的留痕系统提示；连续的已清理消息将自动合并折叠展示，点击可查看明细。
        </p>
      </div>
    </Panel>
  );
}

type SharedCategory = 'images' | 'videos' | 'files' | 'audios' | 'links' | 'voices' | 'burns';

/**
 * Telegram Desktop 风格的右侧详情栏（含分类共享内容统计与单独查看 + 单群定时清空设置）
 */
export function RoomInfoPanel({
  room,
  group,
  hub,
  self,
  selfRole,
  messages,
  payloads,
  hasMoreHistory,
  loadingHistory,
  onLoadMoreHistory,
  onJumpToMessage,
  back,
  updated,
  close,
  variant = 'sidebar',
}: {
  room: Room;
  group?: GroupDetail;
  hub: Hub;
  self: string;
  selfRole: UserRole;
  messages: Message[];
  payloads: ReadonlyMap<string, Payload>;
  hasMoreHistory: boolean;
  loadingHistory: boolean;
  onLoadMoreHistory: () => void;
  onJumpToMessage?: (messageId: string) => void;
  back: () => void;
  updated: () => void;
  close: () => void;
  variant?: 'sidebar' | 'modal';
}) {
  const [panel, show] = useState<
      | 'rename'
      | 'desc'
      | 'announcement'
      | 'add'
      | 'remove'
      | 'transfer'
      | 'leave'
      | 'verify'
      | 'clear'
      | 'clearHistory'
      | 'muteMember'
    >(),
    [name, change] = useState(''),
    [descDraft, setDescDraft] = useState(''),
    [announcementDraft, setAnnouncementDraft] = useState(''),
    [announcementPreview, setAnnouncementPreview] = useState(false),
    [target, choose] = useState(''),
    [memberFilter, setMemberFilter] = useState(''),
    [mutePreset, setMutePreset] = useState<string>('60'),
    [activeCategory, setActiveCategory] = useState<SharedCategory | null>(null),
    [copiedUrl, setCopiedUrl] = useState(''),
    [avatarBusy, setAvatarBusy] = useState(false),
    [muteBusy, setMuteBusy] = useState(false),
    [permBusy, setPermBusy] = useState(false),
    [inviteBusy, setInviteBusy] = useState(false),
    [roleBusyId, setRoleBusyId] = useState('');
  const avatarPicker = useRef<HTMLInputElement>(null);
  const currentRoomKey = roomKey(room);

  function jumpToOriginal(messageId: string) {
    if (!onJumpToMessage) return;
    onJumpToMessage(messageId);
    if (variant === 'modal' || (typeof window !== 'undefined' && window.innerWidth < 1280)) close();
  }

  const owner = !!group && group.ownerId === self;
  const myGroupRole = group?.members.find((m) => m.userId === self)?.role;
  const isManager = !!group && (owner || myGroupRole === 'admin');
  const canEditAvatar = !!group && (isManager || selfRole === 'admin');
  const canEditName = !!group && (isManager || group.allowMemberEditName);
  const canEditDescription = !!group && (isManager || group.allowMemberEditDescription);
  const member = group?.members.find((m) => m.userId === target);
  const closeModal = () => show(undefined);

  async function toggleMuteAll(nextMute: boolean) {
    if (!group || muteBusy) return;
    setMuteBusy(true);
    try {
      await updateGroup(group.id, { muteAll: nextMute });
      hub.notify(nextMute ? '已开启全员禁言' : '已关闭全员禁言');
      updated();
    } catch (e) {
      hub.notify(explain(e));
    } finally {
      setMuteBusy(false);
    }
  }

  async function toggleGroupPermission(
    patch: {
      allowMemberMentionAll?: boolean;
      allowMemberEditName?: boolean;
      allowMemberEditDescription?: boolean;
    },
    successText: string,
  ) {
    if (!group || permBusy) return;
    setPermBusy(true);
    try {
      await updateGroup(group.id, patch);
      hub.notify(successText);
      updated();
    } catch (e) {
      hub.notify(explain(e));
    } finally {
      setPermBusy(false);
    }
  }

  async function toggleMemberAdmin(userId: string, nextRole: 'admin' | 'member', display: string) {
    if (!group || roleBusyId) return;
    setRoleBusyId(userId);
    try {
      await setMemberRole(group.id, userId, nextRole);
      hub.notify(nextRole === 'admin' ? `已将 ${display} 设为群管理员` : `已取消 ${display} 的群管理员`);
      updated();
    } catch (e) {
      hub.notify(explain(e));
    } finally {
      setRoleBusyId('');
    }
  }

  async function unmuteSingleMember(userId: string, display: string) {
    if (!group || roleBusyId) return;
    setRoleBusyId(userId);
    try {
      await muteMember(group.id, userId, { mode: 'off' });
      hub.notify(`已解除 ${display} 的禁言`);
      updated();
    } catch (e) {
      hub.notify(explain(e));
    } finally {
      setRoleBusyId('');
    }
  }

  async function generateInviteLink() {
    if (!group || inviteBusy) return;
    setInviteBusy(true);
    try {
      const code = await rotateInviteLink(group.id);
      const url = `${location.origin}${location.pathname}#/chat?join=${encodeURIComponent(code)}`;
      try {
        await navigator.clipboard.writeText(url);
        hub.notify('群邀请链接已生成并复制到剪贴板');
      } catch {
        hub.notify('群邀请链接已生成');
      }
      updated();
    } catch (e) {
      hub.notify(explain(e));
    } finally {
      setInviteBusy(false);
    }
  }

  async function clearInviteLink() {
    if (!group || inviteBusy) return;
    setInviteBusy(true);
    try {
      await revokeInviteLink(group.id);
      hub.notify('已停用群邀请链接');
      updated();
    } catch (e) {
      hub.notify(explain(e));
    } finally {
      setInviteBusy(false);
    }
  }

  async function uploadGroupAvatar(file: File) {
    if (!group) return;
    setAvatarBusy(true);
    try {
      const blob = await prepareAvatarBlob(file);
      await api.uploadGroupAvatar(group.id, blob);
      hub.notify('群头像已更新');
      updated();
    } catch (e) {
      hub.notify(explain(e));
    } finally {
      setAvatarBusy(false);
    }
  }

  async function clearGroupAvatar() {
    if (!group) return;
    setAvatarBusy(true);
    try {
      await api.deleteGroupAvatar(group.id);
      hub.notify('已移除群头像');
      updated();
    } catch (e) {
      hub.notify(explain(e));
    } finally {
      setAvatarBusy(false);
    }
  }

  const memberNames = useMemo(
    () => new Map(group?.members.map((m) => [m.userId, userDisplayName(m)])),
    [group],
  );

  // 汇总当前会话中已加载并解码的各类共享内容（保留 messageId 以便一键定位上下文）
  const shared = useMemo(() => {
    const images: Array<{
      id: string;
      messageId: string;
      media: VisualMedia;
      sender: string;
      createdAt: string;
    }> = [];
    const videos: Array<{
      id: string;
      messageId: string;
      media: VisualMedia;
      sender: string;
      createdAt: string;
    }> = [];
    const files: Array<{
      id: string;
      messageId: string;
      file: FilePayload;
      sender: string;
      createdAt: string;
    }> = [];
    const audios: Array<{
      id: string;
      messageId: string;
      file: FilePayload;
      sender: string;
      createdAt: string;
    }> = [];
    const links: Array<{
      id: string;
      messageId: string;
      url: string;
      sender: string;
      createdAt: string;
    }> = [];
    const voices: Array<{
      id: string;
      messageId: string;
      voice: VoicePayload;
      sender: string;
      createdAt: string;
    }> = [];
    const burns: Array<{ m: Message; sender: string }> = [];

    for (let i = messages.length - 1; i >= 0; i--) {
      const m = messages[i]!;
      if (m.status === 'recalled' || m.status === 'destroyed') continue;
      const sender =
        m.senderId === self
          ? '我'
          : room.group
            ? (memberNames.get(m.senderId) ?? '已离群成员')
            : room.name;

      if (m.burn.mode !== 'off') {
        burns.push({ m, sender });
        continue;
      }
      const p = payloads.get(m.id);
      if (!p) continue;
      if (p.type === 'image') {
        images.push({ id: m.id, messageId: m.id, media: p, sender, createdAt: m.createdAt });
      } else if (p.type === 'album') {
        p.attachments.forEach((attachment, idx) => {
          images.push({
            id: `${m.id}-${idx}`,
            messageId: m.id,
            media: { type: 'image', attachment },
            sender,
            createdAt: m.createdAt,
          });
        });
      } else if (p.type === 'video') {
        videos.push({ id: m.id, messageId: m.id, media: p, sender, createdAt: m.createdAt });
      } else if (p.type === 'file') {
        if (isAudioFilePayload(p)) {
          audios.push({ id: m.id, messageId: m.id, file: p, sender, createdAt: m.createdAt });
        } else {
          files.push({ id: m.id, messageId: m.id, file: p, sender, createdAt: m.createdAt });
        }
      } else if (p.type === 'voice') {
        voices.push({ id: m.id, messageId: m.id, voice: p, sender, createdAt: m.createdAt });
      }
      if ('text' in p && p.text) {
        for (const url of extractLinks(p.text)) {
          links.push({
            id: `${m.id}-${url}`,
            messageId: m.id,
            url,
            sender,
            createdAt: m.createdAt,
          });
        }
      }
    }
    return { images, videos, files, audios, links, voices, burns };
  }, [messages, payloads, memberNames, room.group, room.name, self]);

  function editName() {
    if (!group) return;
    change(group.name);
    show('rename');
  }

  function editDesc() {
    if (!group) return;
    setDescDraft(group.description ?? '');
    show('desc');
  }

  async function copyUrl(url: string) {
    try {
      await navigator.clipboard.writeText(url);
      setCopiedUrl(url);
      setTimeout(() => setCopiedUrl(''), 1500);
    } catch {
      // 忽略剪贴板不可用
    }
  }

  const categoryRows: Array<{
    id: SharedCategory;
    Icon: typeof ImageIcon;
    label: string;
    count: number;
  }> = [
    { id: 'images', Icon: ImageIcon, label: `${shared.images.length} 张图片`, count: shared.images.length },
    { id: 'videos', Icon: Video, label: `${shared.videos.length} 段视频`, count: shared.videos.length },
    { id: 'files', Icon: FileText, label: `${shared.files.length} 个文件`, count: shared.files.length },
    { id: 'audios', Icon: Headphones, label: `${shared.audios.length} 个音频`, count: shared.audios.length },
    { id: 'links', Icon: Link2, label: `${shared.links.length} 条分享的链接`, count: shared.links.length },
    { id: 'voices', Icon: Mic, label: `${shared.voices.length} 条语音消息`, count: shared.voices.length },
    { id: 'burns', Icon: Flame, label: `${shared.burns.length} 条阅后即焚`, count: shared.burns.length },
  ];

  const categoryTitles: Record<SharedCategory, string> = {
    images: `图片（${shared.images.length}）`,
    videos: `视频（${shared.videos.length}）`,
    files: `文件（${shared.files.length}）`,
    audios: `音频（${shared.audios.length}）`,
    links: `分享的链接（${shared.links.length}）`,
    voices: `语音消息（${shared.voices.length}）`,
    burns: `阅后即焚（${shared.burns.length}）`,
  };

  const body = activeCategory ? (
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-3">
          {hasMoreHistory && (
            <div className="mb-3 flex justify-center">
              <Button
                variant="outline"
                className="h-8 rounded-full px-3.5 text-xs"
                disabled={loadingHistory}
                onClick={onLoadMoreHistory}
              >
                {loadingHistory ? '正在加载更早历史…' : '加载更早消息以补全统计'}
              </Button>
            </div>
          )}

          {activeCategory === 'images' &&
            (shared.images.length === 0 ? (
              <p className="py-12 text-center text-sm text-muted-foreground">当前暂无图片</p>
            ) : (
              <div className="grid grid-cols-3 gap-1.5">
                {shared.images.map((item) => (
                  <div key={item.id} className="group/tile relative">
                    <MediaTile media={item.media} square />
                    {onJumpToMessage && (
                      <button
                        type="button"
                        aria-label="定位到原消息"
                        title="定位到原消息"
                        onClick={(e) => {
                          e.stopPropagation();
                          jumpToOriginal(item.messageId);
                        }}
                        className="absolute right-1 bottom-1 grid size-6 place-items-center rounded-full bg-black/60 text-white opacity-0 backdrop-blur-xs transition-opacity group-hover/tile:opacity-100 hover:bg-black/80"
                      >
                        <CornerUpRight size={12} />
                      </button>
                    )}
                  </div>
                ))}
              </div>
            ))}

          {activeCategory === 'videos' &&
            (shared.videos.length === 0 ? (
              <p className="py-12 text-center text-sm text-muted-foreground">当前暂无视频</p>
            ) : (
              <div className="space-y-3">
                {shared.videos.map((item) => (
                  <div
                    key={item.id}
                    className="overflow-hidden rounded-2xl border border-border/70 bg-muted/35 p-2"
                  >
                    <MediaTile media={item.media} />
                    <div className="mt-1.5 flex items-center justify-between gap-2 px-1 text-xs text-muted-foreground">
                      <span className="truncate font-medium text-foreground">{item.sender}</span>
                      <div className="flex items-center gap-1.5">
                        <span className="tabular-nums">{formatDateTime(item.createdAt)}</span>
                        {onJumpToMessage && (
                          <button
                            type="button"
                            aria-label="定位到原消息"
                            title="定位到原消息"
                            onClick={() => jumpToOriginal(item.messageId)}
                            className="grid size-6 place-items-center rounded-md text-muted-foreground hover:bg-muted hover:text-primary"
                          >
                            <CornerUpRight size={13} />
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            ))}

          {activeCategory === 'links' &&
            (shared.links.length === 0 ? (
              <p className="py-12 text-center text-sm text-muted-foreground">当前暂无分享的链接</p>
            ) : (
              <ul className="space-y-2">
                {shared.links.map((item) => {
                  let host = item.url;
                  try {
                    host = new URL(item.url).hostname;
                  } catch {
                    // 保留原始字符串
                  }
                  return (
                    <li
                      key={item.id}
                      className="rounded-2xl border border-border/70 bg-muted/35 p-3 text-sm"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <a
                          href={item.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="min-w-0 flex-1 font-medium text-primary hover:underline"
                        >
                          <span className="block truncate text-xs text-muted-foreground">
                            {host}
                          </span>
                          <span className="mt-0.5 block break-all text-[13px]">{item.url}</span>
                        </a>
                        <div className="flex shrink-0 items-center gap-0.5">
                          {onJumpToMessage && (
                            <button
                              type="button"
                              aria-label="定位到原消息"
                              title="定位到原消息"
                              onClick={() => jumpToOriginal(item.messageId)}
                              className="grid size-7 place-items-center rounded-lg text-muted-foreground hover:bg-muted hover:text-primary"
                            >
                              <CornerUpRight size={14} />
                            </button>
                          )}
                          <button
                            type="button"
                            aria-label="复制链接"
                            title="复制链接"
                            onClick={() => void copyUrl(item.url)}
                            className="grid size-7 place-items-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground"
                          >
                            {copiedUrl === item.url ? <Check size={14} /> : <Copy size={14} />}
                          </button>
                          <a
                            href={item.url}
                            target="_blank"
                            rel="noopener noreferrer"
                            aria-label="打开链接"
                            title="打开链接"
                            className="grid size-7 place-items-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground"
                          >
                            <ExternalLink size={14} />
                          </a>
                        </div>
                      </div>
                      <div className="mt-2 flex items-center justify-between text-[11px] text-muted-foreground">
                        <span>{item.sender}</span>
                        <span className="tabular-nums">{formatDateTime(item.createdAt)}</span>
                      </div>
                    </li>
                  );
                })}
              </ul>
            ))}

          {activeCategory === 'files' &&
            (shared.files.length === 0 ? (
              <p className="py-12 text-center text-sm text-muted-foreground">当前暂无文件</p>
            ) : (
              <ul className="space-y-2">
                {shared.files.map((item) => (
                  <li key={item.id} className="space-y-1">
                    <FileCard file={item.file} compact />
                    <div className="flex items-center justify-between gap-2 px-1 text-[11px] text-muted-foreground">
                      <span>{item.sender}</span>
                      <div className="flex items-center gap-1.5">
                        <span className="tabular-nums">{formatDateTime(item.createdAt)}</span>
                        {onJumpToMessage && (
                          <button
                            type="button"
                            aria-label="定位到原消息"
                            title="定位到原消息"
                            onClick={() => jumpToOriginal(item.messageId)}
                            className="inline-flex items-center gap-0.5 rounded px-1 py-0.5 text-primary hover:bg-primary/10"
                          >
                            <CornerUpRight size={11.5} />
                            定位
                          </button>
                        )}
                      </div>
                    </div>
                  </li>
                ))}
              </ul>
            ))}

          {activeCategory === 'audios' &&
            (shared.audios.length === 0 ? (
              <p className="py-12 text-center text-sm text-muted-foreground">当前暂无音频文件</p>
            ) : (
              <ul className="space-y-2">
                {shared.audios.map((item) => (
                  <li key={item.id} className="space-y-1">
                    <AudioFileCard
                      file={item.file}
                      compact
                      audioMeta={{
                        roomKey: currentRoomKey,
                        messageId: item.messageId,
                        senderName: item.sender,
                      }}
                    />
                    <div className="flex items-center justify-between gap-2 px-1 text-[11px] text-muted-foreground">
                      <span>{item.sender}</span>
                      <div className="flex items-center gap-1.5">
                        <span className="tabular-nums">{formatDateTime(item.createdAt)}</span>
                        {onJumpToMessage && (
                          <button
                            type="button"
                            aria-label="定位到原消息"
                            title="定位到原消息"
                            onClick={() => jumpToOriginal(item.messageId)}
                            className="inline-flex items-center gap-0.5 rounded px-1 py-0.5 text-primary hover:bg-primary/10"
                          >
                            <CornerUpRight size={11.5} />
                            定位
                          </button>
                        )}
                      </div>
                    </div>
                  </li>
                ))}
              </ul>
            ))}

          {activeCategory === 'voices' &&
            (shared.voices.length === 0 ? (
              <p className="py-12 text-center text-sm text-muted-foreground">当前暂无语音消息</p>
            ) : (
              <ul className="space-y-2">
                {shared.voices.map((item) => (
                  <li
                    key={item.id}
                    className="rounded-2xl border border-border/70 bg-muted/35 p-3"
                  >
                    <VoicePlayer
                      voice={item.voice}
                      audioMeta={{
                        roomKey: currentRoomKey,
                        messageId: item.messageId,
                        senderName: item.sender,
                      }}
                    />
                    <div className="mt-1.5 flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
                      <span>{item.sender}</span>
                      <div className="flex items-center gap-1.5">
                        <span className="tabular-nums">{formatDateTime(item.createdAt)}</span>
                        {onJumpToMessage && (
                          <button
                            type="button"
                            aria-label="定位到原消息"
                            title="定位到原消息"
                            onClick={() => jumpToOriginal(item.messageId)}
                            className="inline-flex items-center gap-0.5 rounded px-1 py-0.5 text-primary hover:bg-primary/10"
                          >
                            <CornerUpRight size={11.5} />
                            定位
                          </button>
                        )}
                      </div>
                    </div>
                  </li>
                ))}
              </ul>
            ))}

          {activeCategory === 'burns' &&
            (shared.burns.length === 0 ? (
              <p className="py-12 text-center text-sm text-muted-foreground">
                当前暂无未销毁的阅后即焚消息
              </p>
            ) : (
              <ul className="space-y-2">
                {shared.burns.map(({ m, sender }) => (
                  <li
                    key={m.id}
                    className="flex items-center gap-3 rounded-2xl border border-border/70 bg-muted/35 p-3"
                  >
                    <span className="grid size-9 shrink-0 place-items-center rounded-full bg-orange-500/15 text-orange-600 dark:text-orange-300">
                      <Flame size={17} />
                    </span>
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-medium">{sender}</p>
                      <p className="text-xs text-muted-foreground">
                        {m.burn.mode === 'view_once'
                          ? '查看一次'
                          : m.burn.mode === 'seconds'
                            ? `查看后 ${m.burn.seconds} 秒销毁`
                            : '阅后即焚'}{' '}
                        · {formatDateTime(m.createdAt)}
                      </p>
                    </div>
                    {onJumpToMessage && (
                      <button
                        type="button"
                        aria-label="定位到原消息"
                        title="定位到原消息"
                        onClick={() => jumpToOriginal(m.id)}
                        className="grid size-7 shrink-0 place-items-center rounded-lg text-muted-foreground hover:bg-muted hover:text-primary"
                      >
                        <CornerUpRight size={14} />
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            ))}
        </div>
      ) : (
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
          {/* 头部头像与基本信息 */}
          <div className="flex flex-col items-center border-b border-border/70 px-5 py-6 text-center">
            <div className="relative">
              {room.saved ? (
                <span className="grid size-18 place-items-center rounded-full bg-gradient-to-br from-sky-500 to-blue-600 text-white shadow-sm">
                  <Bookmark size={30} strokeWidth={2.1} />
                </span>
              ) : (
                <EntityAvatar
                  seed={room.id}
                  name={group?.name ?? room.name}
                  avatarId={group ? group.avatarId : room.avatarId}
                  group={room.group}
                  size="xl"
                />
              )}
              {canEditAvatar && (
                <>
                  <input
                    ref={avatarPicker}
                    type="file"
                    accept="image/png,image/jpeg,image/webp"
                    className="sr-only"
                    aria-label="上传群头像"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      e.target.value = '';
                      if (f) void uploadGroupAvatar(f);
                    }}
                  />
                  <button
                    type="button"
                    disabled={avatarBusy}
                    title="更换群头像"
                    aria-label="更换群头像"
                    onClick={() => avatarPicker.current?.click()}
                    className="absolute -right-1 -bottom-1 grid size-7 place-items-center rounded-full border-2 border-card bg-primary text-primary-foreground shadow-sm transition-transform hover:scale-105 disabled:opacity-50"
                  >
                    <Camera size={13} />
                  </button>
                </>
              )}
            </div>
            <div className="group/name mt-3 flex w-full items-center justify-center py-0.5">
              <div className="relative inline-flex max-w-[calc(100%-3rem)] items-center">
                <h4 className="truncate text-lg font-bold" title={group?.name ?? room.name}>
                  {group?.name ?? room.name}
                </h4>
                {canEditName && (
                  <button
                    type="button"
                    onClick={editName}
                    title="修改群名称"
                    aria-label="修改群名称"
                    className="absolute top-1/2 left-full ml-1 grid size-7 -translate-y-1/2 shrink-0 place-items-center rounded-full text-muted-foreground opacity-0 transition-opacity group-hover/name:opacity-100 hover:bg-muted hover:text-foreground focus-visible:opacity-100 [@media(hover:none)]:opacity-100"
                  >
                    <Pencil size={14} />
                  </button>
                )}
              </div>
            </div>
            <p className="mt-1 text-xs text-muted-foreground">
              {room.saved
                ? '个人加密备忘录'
                : room.group
                  ? `${group ? group.members.length : '…'} 名成员`
                  : '私聊联系人'}
            </p>
            {(room.group ? group?.description : room.bio) && (
              <p className="mt-2.5 w-full rounded-xl bg-muted/50 px-3 py-2 text-left text-xs leading-relaxed text-muted-foreground [overflow-wrap:anywhere]">
                {room.group ? group?.description : room.bio}
              </p>
            )}
            {(canEditDescription || (canEditAvatar && group?.avatarId)) && (
              <div className="mt-2 flex items-center gap-3">
                {canEditDescription && (
                  <button
                    type="button"
                    onClick={editDesc}
                    className="inline-flex items-center gap-1 text-xs text-primary hover:underline"
                  >
                    <Pencil size={11.5} />
                    {group?.description ? '编辑群简介' : '添加群简介'}
                  </button>
                )}
                {canEditAvatar && group?.avatarId && (
                  <button
                    type="button"
                    disabled={avatarBusy}
                    onClick={() => void clearGroupAvatar()}
                    className="inline-flex items-center gap-1 text-xs text-muted-foreground transition-colors hover:text-destructive"
                  >
                    <Trash2 size={12} />
                    移除群头像
                  </button>
                )}
              </div>
            )}

            {!room.group && !room.saved && (
              <Button
                variant="outline"
                className="mt-4 w-full rounded-2xl"
                onClick={() => {
                  choose(room.id);
                  show('verify');
                }}
              >
                <ShieldCheck size={17} className="text-primary" />
                核验设备安全码
              </Button>
            )}

            {room.group && group && (
              <div
                className={cn(
                  'mt-4 grid w-full gap-2',
                  isManager ? 'grid-cols-2' : 'grid-cols-1',
                )}
              >
                {isManager && (
                  <Button className="h-9 rounded-xl text-xs" onClick={() => show('add')}>
                    <UserPlus size={14} />
                    添加成员
                  </Button>
                )}
                <Button
                  variant="outline"
                  className="h-9 rounded-xl border-destructive/30 text-xs text-destructive hover:border-destructive/50 hover:bg-destructive/10 hover:text-destructive"
                  onClick={() => show('leave')}
                >
                  <LogOut size={14} />
                  退出群聊
                </Button>
              </div>
            )}
          </div>

          {/* 群公告、定时清空与群权限设置 */}
          {room.group && group && (
            <div className="space-y-0.5 border-b border-border/70 px-3 py-2.5">
              <button
                type="button"
                onClick={() => {
                  setAnnouncementDraft(group.announcement ?? '');
                  setAnnouncementPreview(false);
                  show('announcement');
                }}
                className="flex w-full items-start gap-3 rounded-xl px-2.5 py-2.5 text-left text-sm transition-colors hover:bg-muted/80"
              >
                <Megaphone
                  size={18}
                  className={cn(
                    'mt-0.5 shrink-0',
                    group.announcement
                      ? 'text-amber-600 dark:text-amber-400'
                      : 'text-muted-foreground',
                  )}
                />
                <span className="min-w-0 flex-1">
                  <span className="block font-medium text-foreground">群公告</span>
                  <span className="mt-0.5 line-clamp-2 block text-xs leading-relaxed text-muted-foreground [overflow-wrap:anywhere]">
                    {group.announcement
                      ? stripMarkdownPreview(group.announcement) || group.announcement
                      : isManager
                        ? '暂未发布，点击发布群公告'
                        : '暂无群公告'}
                  </span>
                </span>
                <ChevronRight size={16} className="mt-0.5 shrink-0 text-muted-foreground" />
              </button>

              <button
                type="button"
                disabled={!owner}
                onClick={() => owner && show('clear')}
                className={cn(
                  'flex w-full items-center gap-3 rounded-xl px-2.5 py-2.5 text-left text-sm transition-colors',
                  owner ? 'hover:bg-muted/80' : 'cursor-default opacity-100',
                )}
              >
                <Clock size={18} className="shrink-0 text-muted-foreground" />
                <span className="min-w-0 flex-1">
                  <span className="block font-medium text-foreground">定时自动清空</span>
                  <span className="block text-xs text-muted-foreground">
                    {autoClearLabel(group.autoClearDays)}
                  </span>
                </span>
                {owner && <ChevronRight size={16} className="shrink-0 text-muted-foreground" />}
              </button>

              {(owner || selfRole === 'admin') && (
                <button
                  type="button"
                  onClick={() => show('clearHistory')}
                  className="flex w-full items-center gap-3 rounded-xl px-2.5 py-2.5 text-left text-sm transition-colors hover:bg-muted/80"
                >
                  <Eraser size={18} className="shrink-0 text-muted-foreground" />
                  <span className="min-w-0 flex-1">
                    <span className="block font-medium text-foreground">按时间清理历史消息</span>
                    <span className="block text-xs text-muted-foreground">
                      留痕清理旧消息与附件（不可静默消失）
                    </span>
                  </span>
                  <ChevronRight size={16} className="shrink-0 text-muted-foreground" />
                </button>
              )}

              <div className="flex items-center gap-3 rounded-xl px-2.5 py-2.5 text-sm">
                <MicOff size={18} className="shrink-0 text-muted-foreground" />
                <span className="min-w-0 flex-1">
                  <span className="block font-medium text-foreground">全员禁言</span>
                  <span className="block text-xs text-muted-foreground">
                    {group.muteAll ? '仅群主与群管理员可发言' : '所有群成员均可发言'}
                  </span>
                </span>
                {isManager ? (
                  <input
                    type="checkbox"
                    role="switch"
                    aria-label="全员禁言开关"
                    disabled={muteBusy}
                    checked={group.muteAll}
                    onChange={(e) => void toggleMuteAll(e.target.checked)}
                    className="h-5.5 w-10 shrink-0 cursor-pointer appearance-none rounded-full bg-input p-0.5 transition-colors before:block before:size-4.5 before:rounded-full before:bg-white before:shadow-sm before:transition-transform checked:bg-primary checked:before:translate-x-4.5 disabled:opacity-50"
                  />
                ) : (
                  <span className="shrink-0 text-xs text-muted-foreground">
                    {group.muteAll ? '已开启' : '未开启'}
                  </span>
                )}
              </div>

              <div className="flex items-center gap-3 rounded-xl px-2.5 py-2.5 text-sm">
                <AtSign size={18} className="shrink-0 text-muted-foreground" />
                <span className="min-w-0 flex-1">
                  <span className="block font-medium text-foreground">允许普通成员 @所有人</span>
                  <span className="block text-xs text-muted-foreground">
                    {group.allowMemberMentionAll
                      ? '所有群成员均可使用 @所有人'
                      : '仅群主与群管理员可使用 @所有人'}
                  </span>
                </span>
                {isManager ? (
                  <input
                    type="checkbox"
                    role="switch"
                    aria-label="允许普通成员 @所有人"
                    disabled={permBusy}
                    checked={group.allowMemberMentionAll}
                    onChange={(e) =>
                      void toggleGroupPermission(
                        { allowMemberMentionAll: e.target.checked },
                        e.target.checked
                          ? '已允许普通成员使用 @所有人'
                          : '已限制仅群主和管理员可 @所有人',
                      )
                    }
                    className="h-5.5 w-10 shrink-0 cursor-pointer appearance-none rounded-full bg-input p-0.5 transition-colors before:block before:size-4.5 before:rounded-full before:bg-white before:shadow-sm before:transition-transform checked:bg-primary checked:before:translate-x-4.5 disabled:opacity-50"
                  />
                ) : (
                  <span className="shrink-0 text-xs text-muted-foreground">
                    {group.allowMemberMentionAll ? '已开启' : '未开启'}
                  </span>
                )}
              </div>

              <div className="flex items-center gap-3 rounded-xl px-2.5 py-2.5 text-sm">
                <Pencil size={18} className="shrink-0 text-muted-foreground" />
                <span className="min-w-0 flex-1">
                  <span className="block font-medium text-foreground">允许普通成员修改群名称</span>
                  <span className="block text-xs text-muted-foreground">
                    {group.allowMemberEditName
                      ? '所有群成员均可修改群名称'
                      : '仅群主与群管理员可修改群名称'}
                  </span>
                </span>
                {isManager ? (
                  <input
                    type="checkbox"
                    role="switch"
                    aria-label="允许普通成员修改群名称"
                    disabled={permBusy}
                    checked={group.allowMemberEditName}
                    onChange={(e) =>
                      void toggleGroupPermission(
                        { allowMemberEditName: e.target.checked },
                        e.target.checked
                          ? '已允许普通成员修改群名称'
                          : '已关闭普通成员修改群名称权限',
                      )
                    }
                    className="h-5.5 w-10 shrink-0 cursor-pointer appearance-none rounded-full bg-input p-0.5 transition-colors before:block before:size-4.5 before:rounded-full before:bg-white before:shadow-sm before:transition-transform checked:bg-primary checked:before:translate-x-4.5 disabled:opacity-50"
                  />
                ) : (
                  <span className="shrink-0 text-xs text-muted-foreground">
                    {group.allowMemberEditName ? '已开启' : '未开启'}
                  </span>
                )}
              </div>

              <div className="flex items-center gap-3 rounded-xl px-2.5 py-2.5 text-sm">
                <FileText size={18} className="shrink-0 text-muted-foreground" />
                <span className="min-w-0 flex-1">
                  <span className="block font-medium text-foreground">允许普通成员修改群简介</span>
                  <span className="block text-xs text-muted-foreground">
                    {group.allowMemberEditDescription
                      ? '所有群成员均可修改群简介'
                      : '仅群主与群管理员可修改群简介'}
                  </span>
                </span>
                {isManager ? (
                  <input
                    type="checkbox"
                    role="switch"
                    aria-label="允许普通成员修改群简介"
                    disabled={permBusy}
                    checked={group.allowMemberEditDescription}
                    onChange={(e) =>
                      void toggleGroupPermission(
                        { allowMemberEditDescription: e.target.checked },
                        e.target.checked
                          ? '已允许普通成员修改群简介'
                          : '已关闭普通成员修改群简介权限',
                      )
                    }
                    className="h-5.5 w-10 shrink-0 cursor-pointer appearance-none rounded-full bg-input p-0.5 transition-colors before:block before:size-4.5 before:rounded-full before:bg-white before:shadow-sm before:transition-transform checked:bg-primary checked:before:translate-x-4.5 disabled:opacity-50"
                  />
                ) : (
                  <span className="shrink-0 text-xs text-muted-foreground">
                    {group.allowMemberEditDescription ? '已开启' : '未开启'}
                  </span>
                )}
              </div>

              {/* 群邀请链接（仅群主/群管理员可生成、复制、重置与停用） */}
              {isManager && (
                <div className="rounded-xl px-2.5 py-2.5 text-sm">
                  <div className="flex items-center justify-between gap-2">
                    <span className="flex items-center gap-2 font-medium text-foreground">
                      <Link2 size={17} className="shrink-0 text-muted-foreground" />
                      群邀请链接
                    </span>
                    <div className="flex items-center gap-1">
                      <Button
                        type="button"
                        variant="ghost"
                        disabled={inviteBusy}
                        onClick={() => void generateInviteLink()}
                        className="h-7 min-h-0 rounded-lg px-2 text-xs text-primary"
                      >
                        <RefreshCw size={12.5} />
                        {group.inviteCode ? '重置' : '生成链接'}
                      </Button>
                      {group.inviteCode && (
                        <Button
                          type="button"
                          variant="ghost"
                          disabled={inviteBusy}
                          onClick={() => void clearInviteLink()}
                          className="h-7 min-h-0 rounded-lg px-2 text-xs text-destructive hover:bg-destructive/10"
                        >
                          停用
                        </Button>
                      )}
                    </div>
                  </div>
                  {group.inviteCode ? (
                    <div className="mt-2 flex items-center gap-1.5 rounded-xl bg-muted/65 px-2.5 py-1.5">
                      <code className="min-w-0 flex-1 truncate font-mono text-[11.5px] text-foreground/85">
                        {`${location.origin}${location.pathname}#/chat?join=${group.inviteCode}`}
                      </code>
                      <button
                        type="button"
                        aria-label="复制群邀请链接"
                        title="复制群邀请链接"
                        onClick={() =>
                          void copyUrl(
                            `${location.origin}${location.pathname}#/chat?join=${group.inviteCode}`,
                          )
                        }
                        className="grid size-6.5 shrink-0 place-items-center rounded-md text-primary hover:bg-primary/10"
                      >
                        {copiedUrl.includes(group.inviteCode) ? (
                          <Check size={13.5} />
                        ) : (
                          <Copy size={13.5} />
                        )}
                      </button>
                    </div>
                  ) : (
                    <p className="mt-1 pl-6 text-xs text-muted-foreground">
                      生成后可将链接发给已注册成员，一键自助加入群聊。
                    </p>
                  )}
                </div>
              )}
            </div>
          )}

          {/* Telegram 风格分类共享内容列表 */}
          <div className="border-b border-border/70 px-3 py-2.5">
            <div className="space-y-0.5">
              {categoryRows.map(({ id, Icon, label }) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => setActiveCategory(id)}
                  className="flex w-full items-center gap-3.5 rounded-xl px-2.5 py-2.5 text-left text-[14px] text-foreground transition-colors hover:bg-muted/80"
                >
                  <Icon size={18} className="shrink-0 text-muted-foreground" />
                  <span className="min-w-0 flex-1 truncate">{label}</span>
                  <ChevronRight size={15} className="shrink-0 text-muted-foreground/70" />
                </button>
              ))}
            </div>
            {hasMoreHistory && (
              <button
                type="button"
                disabled={loadingHistory}
                onClick={onLoadMoreHistory}
                className="mt-1.5 w-full rounded-xl px-2.5 py-1.5 text-left text-xs text-primary hover:bg-accent/60 disabled:opacity-50"
              >
                {loadingHistory ? '正在加载更早历史…' : '加载更早消息以查看完整统计'}
              </button>
            )}
          </div>

          {/* 群成员列表 */}
          {room.group && group && (
            <div className="px-3 py-3">
              <div className="flex items-center justify-between px-2 pb-2 text-xs font-semibold tracking-wide text-muted-foreground">
                <span className="flex items-center gap-1.5">
                  <Users size={13.5} />
                  成员（{group.members.length}）
                </span>
                <span className="font-normal">点击可核验设备</span>
              </div>
              {group.members.length > 1 && (
                <div className="mb-2 flex items-center gap-1.5 rounded-xl bg-muted/75 px-2.5 text-muted-foreground focus-within:bg-background focus-within:ring-2 focus-within:ring-primary/18">
                  <Search size={13.5} className="shrink-0" />
                  <input
                    type="text"
                    aria-label="搜索群成员"
                    placeholder="搜索群成员…"
                    value={memberFilter}
                    onChange={(e) => setMemberFilter(e.target.value)}
                    className="h-8 min-w-0 flex-1 bg-transparent text-xs text-foreground outline-none placeholder:text-muted-foreground/75"
                  />
                  {memberFilter && (
                    <button
                      type="button"
                      aria-label="清除成员搜索"
                      onClick={() => setMemberFilter('')}
                      className="grid size-5 place-items-center rounded-full hover:bg-muted"
                    >
                      <X size={12} />
                    </button>
                  )}
                </div>
              )}
              <ul className="space-y-0.5">
                {group.members
                  .filter((m) => {
                    const q = memberFilter.trim().toLowerCase();
                    if (!q) return true;
                    return (
                      m.username.toLowerCase().includes(q) ||
                      (m.displayName ?? '').toLowerCase().includes(q) ||
                      (m.bio ?? '').toLowerCase().includes(q)
                    );
                  })
                  .map((m) => {
                  const display = userDisplayName(m);
                  const isMuted = !!m.mutedUntil && Date.parse(m.mutedUntil) > Date.now();
                  const canManageTarget =
                    (owner && m.userId !== self) ||
                    (!owner && isManager && m.role === 'member');
                  return (
                    <li key={m.userId} className="flex items-center gap-1">
                      <button
                        type="button"
                        className="flex min-h-12 min-w-0 flex-1 items-center gap-2.5 rounded-2xl px-2 py-1.5 text-left transition-colors hover:bg-muted/80"
                        onClick={() => {
                          choose(m.userId);
                          show('verify');
                        }}
                      >
                        <EntityAvatar
                          seed={m.userId}
                          name={display}
                          avatarId={m.avatarId}
                          size="sm"
                        />
                        <span className="min-w-0 flex-1">
                          <span className="flex items-center gap-1.5">
                            <span className="truncate text-sm font-medium" title={display}>
                              {display}
                              {m.userId === self ? '（我）' : ''}
                            </span>
                            {m.role === 'owner' && (
                              <span className="shrink-0 rounded-md bg-primary/14 px-1.5 py-0.5 text-[10px] font-semibold text-primary">
                                群主
                              </span>
                            )}
                            {m.role === 'admin' && (
                              <span className="shrink-0 rounded-md bg-sky-500/14 px-1.5 py-0.5 text-[10px] font-semibold text-sky-700 dark:text-sky-300">
                                群管
                              </span>
                            )}
                            {isMuted && (
                              <span className="shrink-0 rounded-md bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-amber-700 dark:text-amber-300">
                                已禁言
                              </span>
                            )}
                          </span>
                          <span className="block truncate text-xs text-muted-foreground">
                            {m.bio ? m.bio : `${m.devices.length} 台设备`}
                          </span>
                        </span>
                        <ShieldCheck
                          aria-hidden="true"
                          size={16}
                          className="shrink-0 text-primary/80"
                        />
                        <span className="sr-only">核验设备</span>
                      </button>
                      {(canManageTarget || (owner && m.userId !== self)) && (
                        <DropdownMenu>
                          <DropdownMenuTrigger asChild>
                            <Button
                              variant="ghost"
                              disabled={roleBusyId === m.userId}
                              aria-label={`管理 ${display}`}
                              title={`管理 ${display}`}
                              className="size-8 min-h-0 min-w-0 shrink-0 rounded-full p-0 text-muted-foreground hover:bg-muted hover:text-foreground"
                            >
                              <Ellipsis size={16} />
                            </Button>
                          </DropdownMenuTrigger>
                          <DropdownMenuContent align="end" className="w-44">
                            {canManageTarget && (
                              <DropdownMenuItem
                                onSelect={() => {
                                  if (isMuted) {
                                    void unmuteSingleMember(m.userId, display);
                                  } else {
                                    choose(m.userId);
                                    setMutePreset('60');
                                    show('muteMember');
                                  }
                                }}
                              >
                                {isMuted ? <Volume2 size={15} /> : <VolumeX size={15} />}
                                {isMuted ? '解除禁言' : '禁言成员'}
                              </DropdownMenuItem>
                            )}
                            {owner && m.userId !== self && (
                              <>
                                <DropdownMenuItem
                                  onSelect={() =>
                                    void toggleMemberAdmin(
                                      m.userId,
                                      m.role === 'admin' ? 'member' : 'admin',
                                      display,
                                    )
                                  }
                                >
                                  {m.role === 'admin' ? (
                                    <ShieldOff size={15} />
                                  ) : (
                                    <Shield size={15} />
                                  )}
                                  {m.role === 'admin' ? '取消群管理员' : '设为群管理员'}
                                </DropdownMenuItem>
                                <DropdownMenuItem
                                  onSelect={() => {
                                    choose(m.userId);
                                    show('transfer');
                                  }}
                                >
                                  <Crown size={15} />
                                  转让群主
                                </DropdownMenuItem>
                              </>
                            )}
                            {canManageTarget && (
                              <DropdownMenuItem
                                className="text-destructive focus:bg-destructive/10 focus:text-destructive"
                                onSelect={() => {
                                  choose(m.userId);
                                  show('remove');
                                }}
                              >
                                <UserMinus size={15} />
                                移出群聊
                              </DropdownMenuItem>
                            )}
                          </DropdownMenuContent>
                        </DropdownMenu>
                      )}
                    </li>
                  );
                })}
              </ul>
            </div>
          )}
        </div>
      );

  const subModals = (
    <>

      {panel === 'verify' && (
        <Verify
          hub={hub}
          id={room.group ? target : room.id}
          name={room.group ? (member?.username ?? '') : room.name}
          close={closeModal}
        />
      )}
      {canEditName && group && panel === 'rename' && (
        <Panel
          title="修改群名称"
          label="保存"
          close={closeModal}
          disabled={!name.trim()}
          submit={async () => {
            await rename(group.id, name.trim());
            updated();
          }}
        >
          <Input
            aria-label="群名称"
            required
            maxLength={64}
            value={name}
            onChange={(e) => change(e.target.value)}
          />
        </Panel>
      )}
      {canEditDescription && group && panel === 'desc' && (
        <Panel
          title="群聊简介"
          label="保存"
          close={closeModal}
          submit={async () => {
            await updateGroup(group.id, { description: descDraft.trim() || null });
            updated();
          }}
        >
          <Textarea
            aria-label="群简介"
            rows={3}
            maxLength={300}
            placeholder="介绍一下这个群的主题或说明…"
            value={descDraft}
            onChange={(e) => setDescDraft(e.target.value)}
          />
        </Panel>
      )}
      {group && panel === 'announcement' && (
        isManager ? (
          <Panel
            title="群公告"
            hint={
              group.announcementUpdatedAt
                ? `${group.announcementUpdatedBy ? `${memberNames.get(group.announcementUpdatedBy) ?? '成员'} ` : ''}更新于 ${formatDateTime(group.announcementUpdatedAt)}；支持 Markdown 语法，留空保存即清空。`
                : '支持 Markdown 语法；发布后将在群聊顶部横幅与时间线提示全体成员，留空保存即清空。'
            }
            label="保存公告"
            close={closeModal}
            submit={async () => {
              const next = announcementDraft.trim() || null;
              await updateGroup(group.id, { announcement: next });
              hub.notify(next ? '群公告已更新' : '群公告已清空');
              updated();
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
                  aria-label="群公告"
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
                ? `${group.announcementUpdatedBy ? `${memberNames.get(group.announcementUpdatedBy) ?? '成员'} ` : ''}更新于 ${formatDateTime(group.announcementUpdatedAt)}`
                : undefined
            }
            close={closeModal}
          >
            <div className="max-h-72 overflow-y-auto rounded-2xl bg-muted/50 px-3.5 py-3 text-sm leading-6 text-foreground">
              {group.announcement ? (
                <Markdown text={group.announcement} />
              ) : (
                <p className="text-muted-foreground">暂无群公告</p>
              )}
            </div>
            <div className="flex justify-end pt-1">
              <Button type="button" onClick={closeModal}>
                知道了
              </Button>
            </div>
          </Panel>
        )
      )}
      {owner && group && panel === 'clear' && (
        <GroupAutoClearPanel
          groupName={group.name}
          currentDays={group.autoClearDays}
          close={closeModal}
          onSave={async (autoClearDays, applyToExisting) => {
            await updateGroup(group.id, { autoClearDays, applyToExisting });
            updated();
          }}
        />
      )}
      {(owner || selfRole === 'admin') && group && panel === 'clearHistory' && (
        <ClearGroupHistoryPanel
          groupName={group.name}
          close={closeModal}
          onClear={async (req) => {
            const res = await clearGroupHistory(group.id, req);
            hub.notify(`已留痕清理 ${res.clearedCount} 条历史消息`);
            updated();
          }}
        />
      )}
      {isManager && group && panel === 'muteMember' && member && (
        <Panel
          title={`禁言 ${userDisplayName(member)}`}
          hint="禁言期间该成员仍可查看群消息，但无法发送新消息；可随时解除。"
          label="确认禁言"
          danger
          close={closeModal}
          submit={async () => {
            const preset = MUTE_DURATION_PRESETS.find((p) => p.value === mutePreset);
            const body =
              preset && preset.minutes !== null
                ? ({ mode: 'duration', seconds: preset.minutes * 60 } as const)
                : ({ mode: 'permanent' } as const);
            await muteMember(group.id, target, body);
            hub.notify(`已禁言 ${userDisplayName(member)}（${preset?.label ?? '已生效'}）`);
            updated();
          }}
        >
          <div className="grid gap-2">
            {MUTE_DURATION_PRESETS.map((opt) => (
              <label
                key={opt.value}
                className={cn(
                  'flex cursor-pointer items-center gap-2.5 rounded-xl border px-3 py-2.5 text-sm transition-colors',
                  mutePreset === opt.value
                    ? 'border-primary bg-primary/8 font-medium text-foreground'
                    : 'border-border/75 hover:bg-muted/60',
                )}
              >
                <input
                  type="radio"
                  name="mute-duration"
                  value={opt.value}
                  checked={mutePreset === opt.value}
                  onChange={() => setMutePreset(opt.value)}
                  className="accent-primary"
                />
                <span>{opt.label}</span>
              </label>
            ))}
          </div>
        </Panel>
      )}
      {isManager && group && panel === 'add' && (
        <People mode="add" group={group} self={self} updated={updated} close={closeModal} />
      )}
      {owner && group && panel === 'transfer' && member && (
        <Panel
          title={`转让群主给 ${userDisplayName(member)}？`}
          hint="转让后对方将成为新群主，你将自动变为群管理员，操作立即生效。"
          close={closeModal}
          danger
          label="确认转让"
          submit={async () => {
            await transferOwner(group.id, target);
            hub.notify(`已将群主转让给 ${userDisplayName(member)}`);
            updated();
          }}
        />
      )}
      {isManager && group && panel === 'remove' && member && (
        <Panel
          title={`移除 ${member.username}？`}
          hint="移除后将无法继续接收群消息。"
          close={closeModal}
          danger
          label="移除"
          submit={async () => {
            await remove(group.id, target);
            updated();
          }}
        />
      )}
      {group && panel === 'leave' && (
        <Panel
          title="退出群聊？"
          hint="退出后将无法读取群消息。群主退出时，群主身份自动转给最早加入的剩余成员；无人留群时群聊将删除。"
          close={closeModal}
          danger
          label="退出群聊"
          submit={async () => {
            await remove(group.id, self);
            hub.refresh();
            back();
          }}
        />
      )}
    </>
  );

  if (variant === 'modal') {
    return (
      <>
        <DialogPrimitive.Root
          open
          onOpenChange={(open) => {
            if (!open && !panel) close();
          }}
        >
          <DialogPrimitive.Portal>
            <DialogPrimitive.Overlay className="fixed inset-0 z-30 bg-black/42 backdrop-blur-[3px]" />
            <DialogPrimitive.Content
              aria-label="会话详情"
              className="tg-animate-pop tg-dialog-shadow fixed top-1/2 left-1/2 z-40 flex max-h-[85dvh] w-[min(25rem,92vw)] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-[24px] border border-border/70 bg-card outline-none"
            >
              <DialogPrimitive.Title className="sr-only">
                {activeCategory
                  ? categoryTitles[activeCategory]
                  : room.group
                    ? '群聊信息'
                    : '联系人信息'}
              </DialogPrimitive.Title>
              <DialogPrimitive.Description className="sr-only">
                {room.group ? '查看群聊信息、共享内容与成员列表' : '查看联系人信息与共享内容'}
              </DialogPrimitive.Description>
              {activeCategory && (
                <header className="flex h-14 shrink-0 items-center gap-1.5 border-b border-border/80 px-3 pr-12">
                  <Button
                    variant="ghost"
                    aria-label="返回会话信息"
                    className="size-8 min-h-0 min-w-0 rounded-full p-0 text-muted-foreground"
                    onClick={() => setActiveCategory(null)}
                  >
                    <ArrowLeft size={17} />
                  </Button>
                  <h3 className="truncate px-1 text-[15px] font-semibold">
                    {categoryTitles[activeCategory]}
                  </h3>
                </header>
              )}
              <DialogPrimitive.Close
                aria-label="关闭会话信息"
                className="absolute top-3 right-3 z-10 grid size-8 place-items-center rounded-full text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
              >
                <X size={18} />
              </DialogPrimitive.Close>
              {body}
            </DialogPrimitive.Content>
          </DialogPrimitive.Portal>
        </DialogPrimitive.Root>
        {subModals}
      </>
    );
  }

  return (
    <aside aria-label="会话详情" className="flex h-full w-full flex-col bg-card">
      <header className="flex h-15 shrink-0 items-center justify-between gap-2 border-b border-border/80 px-3">
        <div className="flex min-w-0 items-center gap-1.5">
          {activeCategory && (
            <Button
              variant="ghost"
              aria-label="返回会话信息"
              className="size-8 min-h-0 min-w-0 rounded-full p-0 text-muted-foreground"
              onClick={() => setActiveCategory(null)}
            >
              <ArrowLeft size={17} />
            </Button>
          )}
          <h3 className="truncate px-1 text-[15px] font-semibold">
            {activeCategory
              ? categoryTitles[activeCategory]
              : room.group
                ? '群聊信息'
                : '联系人信息'}
          </h3>
        </div>
        <Button
          variant="ghost"
          aria-label="关闭详情栏"
          className="size-9 min-h-0 min-w-0 rounded-full p-0 text-muted-foreground"
          onClick={close}
        >
          <X size={18} />
        </Button>
      </header>
      {body}
      {subModals}
    </aside>
  );
}
