import { useEffect, useState, type FormEvent } from 'react';
import {
  MAX_GROUP_MEMBERS_MAX,
  MAX_GROUP_MEMBERS_MIN,
  MAX_UPLOAD_MB_MAX,
  MAX_UPLOAD_MB_MIN,
  SESSION_DAYS_MAX,
  SESSION_DAYS_MIN,
  usernameSchema,
  type AdminAboutInfo,
  type AdminFileScope,
  type AdminFileStatus,
  type AdminGroupInfo,
  type AdminSettings,
  type AdminUpdateCheckResult,
  type AdminUserInfo,
  type MemberPermissions,
} from '@seplex/shared';
import {
  ArrowUpCircle,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  CircleAlert,
  Clock,
  Copy,
  Database,
  Eraser,
  ExternalLink,
  Info,
  KeyRound,
  Pencil,
  RefreshCw,
  Search,
  Trash2,
  UserCog,
  X,
} from 'lucide-react';
import { api } from '@/lib/device';
import { explain, formatDateTime } from '@/lib/account';
import { cn } from '@/lib/utils';
import { ClearGroupHistoryPanel, GroupAutoClearPanel, autoClearLabel } from '@/features/chat/People';
import { Markdown } from '@/features/chat/Markdown';
import { Button } from './ui/button';
import { EntityAvatar } from './ui/entity-avatar';
import { Input } from './ui/input';
import { Label } from './ui/label';
import { Sheet, SheetClose, SheetContent, SheetDescription, SheetTitle } from './ui/sheet';
import { Skeleton } from './ui/skeleton';
import { Toast } from './ui/toast';

type Overview = Awaited<ReturnType<typeof api.adminOverview>>;
type Files = Awaited<ReturnType<typeof api.adminFiles>>;

function formatBytes(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let value = bytes;
  let unit = -1;
  do {
    value /= 1024;
    unit += 1;
  } while (value >= 1024 && unit < units.length - 1);
  return `${value >= 100 ? value.toFixed(0) : value.toFixed(1)} ${units[unit]}`;
}

const scopeLabel: Record<AdminFileScope, string> = {
  group: '群聊附件',
  private: '私聊附件',
  unlinked: '未关联',
};
const statusLabel: Record<AdminFileStatus, string> = {
  ok: '正常',
  missing: '文件缺失',
  orphan: '未登记文件',
};

export function AdminOverview({
  onShowFiles,
  reloadKey,
  onRefresh,
}: {
  onShowFiles: () => void;
  reloadKey: number;
  onRefresh: () => void;
}) {
  const [data, setData] = useState<Overview>();
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    setError('');
    api
      .adminOverview()
      .then((result) => {
        if (active) setData(result);
      })
      .catch((e) => {
        if (active) setError(explain(e));
      });
    return () => {
      active = false;
    };
  }, [reloadKey]);

  const metrics = data
    ? [
        {
          label: '成员账号',
          value: data.counts.users,
          hint: `含管理员 ${data.counts.admins} 人`,
        },
        {
          label: '群聊',
          value: data.counts.groups,
          hint: `已注册设备 ${data.counts.devices} 台`,
        },
        {
          label: '消息总数',
          value: data.counts.messages.private + data.counts.messages.group,
          hint: `私聊 ${data.counts.messages.private} · 群聊 ${data.counts.messages.group} · 有效 ${data.counts.messages.active}`,
        },
        {
          label: '有效邀请',
          value: data.counts.invitesActive,
          hint: data.system.publicRegistration ? '公开注册已开启' : '邀请注册模式',
        },
        {
          label: '附件记录',
          value: data.counts.attachments,
          hint: `磁盘文件 ${data.storage.blobFiles} 个`,
        },
        {
          label: '存储占用',
          value: formatBytes(data.storage.totalBytes),
          hint: `附件占 ${formatBytes(data.storage.blobsBytes)}`,
        },
      ]
    : [];

  const blobShare =
    data && data.storage.totalBytes > 0
      ? Math.min(100, Math.round((data.storage.blobsBytes / data.storage.totalBytes) * 100))
      : 0;

  return (
    <div className="grid min-w-0 gap-8">
      {error && (
        <p role="alert" className="rounded-xl bg-destructive/10 p-3 text-sm text-destructive">
          {error}
          {!data && (
            <Button variant="link" onClick={onRefresh}>
              重试
            </Button>
          )}
        </p>
      )}
      {!data && !error && (
        <div className="space-y-6">
          <div className="grid grid-cols-2 gap-6 lg:grid-cols-3">
            {Array.from({ length: 6 }, (_, index) => (
              <Skeleton key={index} className="h-20 rounded-xl" />
            ))}
          </div>
          <Skeleton className="h-64 rounded-xl" />
        </div>
      )}
      {data && (
        <>
          {/* 裸落画布的指标矩阵（极细结构线，告别白卡与彩底图标壳） */}
          <section className="grid grid-cols-2 gap-px overflow-hidden rounded-2xl border border-border/80 bg-border/75 lg:grid-cols-3">
            {metrics.map(({ label, value, hint }) => (
              <div key={label} className="min-w-0 bg-background px-5 py-4.5">
                <p className="text-xs font-medium text-muted-foreground">{label}</p>
                <p className="mt-2 text-[28px] font-medium leading-none tracking-[-0.03em] tabular-nums">
                  {value}
                </p>
                <p className="mt-2 text-xs text-muted-foreground" title={hint}>
                  {hint}
                </p>
              </div>
            ))}
          </section>

          {/* 系统与存储 */}
          <section className="space-y-5">
            <div className="flex flex-wrap items-end justify-between gap-3">
              <div className="min-w-0">
                <h3 className="text-base font-semibold tracking-[-0.015em]">系统与存储</h3>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  {data.system.title} · 更新于 {formatDateTime(data.generatedAt)}
                </p>
              </div>
              <Button
                variant="outline"
                className="h-8.5 min-h-0 rounded-xl px-3 text-xs"
                onClick={onShowFiles}
              >
                查看文件列表
              </Button>
            </div>

            <div className="space-y-2 rounded-2xl bg-surface/80 p-4.5">
              <div className="flex items-center justify-between text-xs text-muted-foreground">
                <span>附件占比 {blobShare}%</span>
                <span className="tabular-nums text-foreground">
                  {formatBytes(data.storage.totalBytes)}
                </span>
              </div>
              <div className="h-1.5 overflow-hidden rounded-full bg-border/80">
                <div
                  className="h-full rounded-full bg-primary transition-all"
                  style={{ width: `${Math.max(blobShare, data.storage.blobsBytes > 0 ? 3 : 0)}%` }}
                />
              </div>
              <dl className="grid grid-cols-2 gap-4 pt-3 sm:grid-cols-4">
                <div>
                  <dt className="text-xs text-muted-foreground">附件体积</dt>
                  <dd className="mt-1 text-[15px] font-medium tabular-nums">
                    {formatBytes(data.storage.blobsBytes)}
                  </dd>
                  <dd className="text-[11.5px] text-muted-foreground">
                    {data.storage.blobFiles} 个文件
                  </dd>
                </div>
                <div>
                  <dt className="text-xs text-muted-foreground">主数据库</dt>
                  <dd className="mt-1 text-[15px] font-medium tabular-nums">
                    {formatBytes(
                      data.storage.systemFiles.find((file) => file.key === 'database')?.size ?? 0,
                    )}
                  </dd>
                  <dd className="text-[11.5px] text-muted-foreground">seplex.db</dd>
                </div>
                <div>
                  <dt className="text-xs text-muted-foreground">记录 / 磁盘</dt>
                  <dd className="mt-1 text-[15px] font-medium tabular-nums">
                    {data.storage.attachmentCount} / {data.storage.blobFiles}
                  </dd>
                  <dd className="text-[11.5px] text-muted-foreground">数据库与实际文件</dd>
                </div>
                <div>
                  <dt className="text-xs text-muted-foreground">磁盘合计</dt>
                  <dd className="mt-1 text-[15px] font-medium tabular-nums">
                    {formatBytes(data.storage.totalBytes)}
                  </dd>
                  <dd className="text-[11.5px] text-muted-foreground">数据库与附件目录</dd>
                </div>
              </dl>
            </div>

            <div className="overflow-x-auto border-y border-border/80">
              <table className="w-full min-w-[28rem] text-left text-sm text-foreground">
                <thead className="border-b border-border/75 text-xs text-muted-foreground">
                  <tr>
                    <th className="py-2.5 pr-3 font-medium">服务器数据文件</th>
                    <th className="px-3 py-2.5 font-medium">状态</th>
                    <th className="py-2.5 pl-3 text-right font-medium">大小</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border/60">
                  {data.storage.systemFiles.map((file) => (
                    <tr key={file.key} className="transition-colors hover:bg-surface/65">
                      <td className="py-3 pr-3">
                        <span className="inline-flex items-center gap-2">
                          <Database size={14} className="text-muted-foreground" />
                          <code className="font-mono text-xs">{file.name}</code>
                        </span>
                      </td>
                      <td className="px-3 py-3 text-xs text-muted-foreground">
                        <span className="inline-flex items-center gap-1.5">
                          <span
                            className={cn(
                              'size-1.5 rounded-full',
                              file.exists ? 'bg-success' : 'bg-muted-foreground/40',
                            )}
                          />
                          {file.exists ? '已创建' : '未创建'}
                        </span>
                      </td>
                      <td className="py-3 pl-3 text-right text-xs tabular-nums">
                        {formatBytes(file.size)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {data.storage.missingFiles > 0 || data.storage.orphanFiles > 0 ? (
              <p className="flex items-start gap-2 rounded-xl bg-destructive/10 px-3.5 py-2.5 text-xs leading-5 text-destructive">
                <CircleAlert size={15} className="mt-0.5 shrink-0" />
                发现 {data.storage.missingFiles} 个缺失附件、{data.storage.orphanFiles}{' '}
                个未登记文件，可在服务器文件列表中核查。
              </p>
            ) : (
              <p className="text-xs text-muted-foreground">附件记录与磁盘文件一致</p>
            )}
          </section>
        </>
      )}
    </div>
  );
}

export function AdminFiles() {
  const PAGE_SIZE = 50;
  const [data, setData] = useState<Files>();
  const [offset, setOffset] = useState(0);
  const [reload, setReload] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError('');
    api
      .adminFiles(PAGE_SIZE, offset)
      .then((result) => {
        if (active) setData(result);
      })
      .catch((e) => {
        if (active) setError(explain(e));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [offset, reload]);

  return (
    <div className="grid min-w-0 gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-xs text-muted-foreground">仅列出服务器附件元数据，不提供明文下载。</p>
        <Button
          variant="ghost"
          className="size-8.5 min-h-0 min-w-0 rounded-full p-0 text-muted-foreground"
          aria-label="刷新文件列表"
          disabled={loading}
          onClick={() => setReload((n) => n + 1)}
        >
          <RefreshCw size={15} className={loading ? 'animate-spin' : undefined} />
        </Button>
      </div>

      {error && (
        <p role="alert" className="rounded-xl bg-destructive/10 p-3 text-sm text-destructive">
          {error}
          <Button variant="link" onClick={() => setReload((n) => n + 1)}>
            重试
          </Button>
        </p>
      )}
      {!data && !error && (
        <div className="space-y-2.5">
          {Array.from({ length: 5 }, (_, index) => (
            <Skeleton key={index} className="h-12 rounded-xl" />
          ))}
        </div>
      )}
      {data && data.files.length === 0 && (
        <p role="status" className="py-12 text-center text-sm text-muted-foreground">
          服务器暂时没有附件文件
        </p>
      )}
      {data && data.files.length > 0 && (
        <>
          {/* 手机端重排列表（零横向滚动） */}
          <ul className="divide-y divide-border/70 border-y border-border/80 md:hidden">
            {data.files.map((file) => (
              <li key={file.id} className="space-y-1.5 py-3.5">
                <div className="flex items-center justify-between gap-2">
                  <code className="truncate font-mono text-xs text-foreground/90" title={file.id}>
                    {file.id.length > 18 ? `${file.id.slice(0, 16)}…` : file.id}
                  </code>
                  <span className="shrink-0 text-xs font-medium tabular-nums">
                    {formatBytes(file.size)}
                  </span>
                </div>
                <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-xs text-muted-foreground">
                  <span>
                    {scopeLabel[file.scope]}
                    {file.groupName ? ` · ${file.groupName}` : ''}
                    {file.ownerName ? ` · ${file.ownerName}` : ''}
                  </span>
                  <span
                    className={cn(
                      file.status === 'missing'
                        ? 'font-medium text-destructive'
                        : file.status === 'orphan'
                          ? 'font-medium text-warning'
                          : '',
                    )}
                  >
                    {statusLabel[file.status]}
                  </span>
                </div>
                <p className="text-[11.5px] text-muted-foreground/85">
                  {formatDateTime(file.createdAt)}
                </p>
              </li>
            ))}
          </ul>

          {/* 桌面端完整数据表（保持原样） */}
          <div className="hidden overflow-x-auto border-y border-border/80 md:block">
            <table className="w-full min-w-[46rem] text-left text-sm text-foreground">
            <thead className="border-b border-border/75 text-xs text-muted-foreground">
              <tr className="whitespace-nowrap">
                <th className="py-2.5 pr-3 font-medium">文件 ID</th>
                <th className="px-3 py-2.5 font-medium">类型</th>
                <th className="px-3 py-2.5 font-medium">上传者</th>
                <th className="px-3 py-2.5 text-right font-medium">大小</th>
                <th className="px-3 py-2.5 font-medium">创建时间</th>
                <th className="py-2.5 pl-3 font-medium">状态</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border/60">
              {data.files.map((file) => (
                <tr key={file.id} className="align-middle transition-colors hover:bg-surface/65">
                  <td className="max-w-[12rem] py-3 pr-3">
                    <code className="font-mono text-xs text-foreground/85" title={file.id}>
                      {file.id.length > 14 ? `${file.id.slice(0, 12)}…` : file.id}
                    </code>
                  </td>
                  <td className="px-3 py-3">
                    <div className="grid justify-items-start gap-0.5">
                      <span className="text-sm">{scopeLabel[file.scope]}</span>
                      {file.groupName && (
                        <span
                          className="max-w-[10rem] truncate text-xs text-muted-foreground"
                          title={file.groupName}
                        >
                          {file.groupName}
                        </span>
                      )}
                    </div>
                  </td>
                  <td
                    className="max-w-[9rem] truncate px-3 py-3 text-muted-foreground"
                    title={file.ownerName ?? undefined}
                  >
                    {file.ownerName ?? '—'}
                  </td>
                  <td className="px-3 py-3 text-right whitespace-nowrap tabular-nums">
                    <span
                      title={
                        file.recordedSize !== null &&
                        file.actualSize !== null &&
                        file.recordedSize !== file.actualSize
                          ? `记录 ${formatBytes(file.recordedSize)}，实际 ${formatBytes(file.actualSize)}`
                          : undefined
                      }
                    >
                      {formatBytes(file.size)}
                    </span>
                  </td>
                  <td className="px-3 py-3 text-xs whitespace-nowrap text-muted-foreground">
                    {formatDateTime(file.createdAt)}
                  </td>
                  <td className="py-3 pl-3 text-xs whitespace-nowrap">
                    {file.status === 'ok' ? (
                      <span className="text-muted-foreground">正常</span>
                    ) : (
                      <span
                        className={cn(
                          'font-medium',
                          file.status === 'missing' ? 'text-destructive' : 'text-warning',
                        )}
                      >
                        {statusLabel[file.status]}
                      </span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          </div>
        </>
      )}
      {data && (
        <div className="flex flex-wrap items-center justify-between gap-3 pt-1 text-xs text-muted-foreground">
          <span>
            共 {data.total} 个文件
            {data.total > 0
              ? `，当前第 ${data.offset + 1}–${Math.min(data.offset + data.files.length, data.total)} 个`
              : ''}
          </span>
          <div className="flex gap-2">
            <Button
              variant="outline"
              className="h-8.5 min-h-0 rounded-xl px-3 text-xs"
              disabled={loading || offset === 0}
              onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}
            >
              <ChevronLeft size={14} />
              上一页
            </Button>
            <Button
              variant="outline"
              className="h-8.5 min-h-0 rounded-xl px-3 text-xs"
              disabled={loading || offset + PAGE_SIZE >= data.total}
              onClick={() => setOffset(offset + PAGE_SIZE)}
            >
              下一页
              <ChevronRight size={14} />
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

export function AdminSystemSettings({ onTitleChange }: { onTitleChange?: (title: string) => void }) {
  const [saved, setSaved] = useState<AdminSettings>();
  const [title, setTitle] = useState('');
  const [trustProxy, setTrustProxy] = useState(false);
  const [maxUploadMb, setMaxUploadMb] = useState('');
  const [maxGroupMembers, setMaxGroupMembers] = useState('');
  const [sessionDays, setSessionDays] = useState('');
  const [reload, setReload] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  useEffect(() => {
    let active = true;
    setError('');
    api
      .adminSettings()
      .then((result) => {
        if (!active) return;
        setSaved(result);
        setTitle(result.title);
        setTrustProxy(result.trustProxy);
        setMaxUploadMb(String(result.maxUploadMb));
        setMaxGroupMembers(String(result.maxGroupMembers));
        setSessionDays(String(result.sessionDays));
      })
      .catch((e) => {
        if (active) setError(explain(e));
      });
    return () => {
      active = false;
    };
  }, [reload]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !saved) return;
    const trimmedTitle = title.trim();
    const upload = Number(maxUploadMb);
    const members = Number(maxGroupMembers);
    const days = Number(sessionDays);
    if (!trimmedTitle) return setError('请填写系统标题');
    if (!Number.isSafeInteger(upload) || upload < MAX_UPLOAD_MB_MIN || upload > MAX_UPLOAD_MB_MAX) {
      return setError(`单附件上限须为 ${MAX_UPLOAD_MB_MIN}–${MAX_UPLOAD_MB_MAX} 的整数`);
    }
    if (
      !Number.isSafeInteger(members) ||
      members < MAX_GROUP_MEMBERS_MIN ||
      members > MAX_GROUP_MEMBERS_MAX
    ) {
      return setError(`每群人数上限须为 ${MAX_GROUP_MEMBERS_MIN}–${MAX_GROUP_MEMBERS_MAX} 的整数`);
    }
    if (!Number.isSafeInteger(days) || days < SESSION_DAYS_MIN || days > SESSION_DAYS_MAX) {
      return setError(`会话有效期须为 ${SESSION_DAYS_MIN}–${SESSION_DAYS_MAX} 的整数`);
    }
    setBusy(true);
    setError('');
    try {
      const updated = await api.updateAdminSettings({
        title: trimmedTitle,
        trustProxy,
        maxUploadMb: upload,
        maxGroupMembers: members,
        sessionDays: days,
        allowMemberPrivateChat: saved.allowMemberPrivateChat,
        allowMemberAdminChat: saved.allowMemberAdminChat,
        allowGroupCreate: saved.allowGroupCreate,
      });
      setSaved(updated);
      setTitle(updated.title);
      setTrustProxy(updated.trustProxy);
      setMaxUploadMb(String(updated.maxUploadMb));
      setMaxGroupMembers(String(updated.maxGroupMembers));
      setSessionDays(String(updated.sessionDays));
      onTitleChange?.(updated.title);
      setNotice('系统设置已保存并立即生效');
    } catch (e) {
      setError(explain(e));
    } finally {
      setBusy(false);
    }
  }

  const dirty =
    saved !== undefined &&
    (title.trim() !== saved.title ||
      trustProxy !== saved.trustProxy ||
      Number(maxUploadMb) !== saved.maxUploadMb ||
      Number(maxGroupMembers) !== saved.maxGroupMembers ||
      Number(sessionDays) !== saved.sessionDays);

  if (!saved) {
    return (
      <div className="grid max-w-2xl min-w-0 gap-4">
        {error ? (
          <p role="alert" className="rounded-xl bg-destructive/10 p-3 text-sm text-destructive">
            {error}
            <Button variant="link" onClick={() => setReload((n) => n + 1)}>
              重试
            </Button>
          </p>
        ) : (
          <Skeleton className="h-80 rounded-xl" />
        )}
      </div>
    );
  }

  return (
    <>
      <form onSubmit={submit} className="grid max-w-2xl min-w-0 divide-y divide-border/75">
        <div className="space-y-1.5 pb-6">
          <Label htmlFor="sys-title" className="text-sm font-medium">
            系统标题
          </Label>
          <Input
            id="sys-title"
            required
            maxLength={64}
            disabled={busy}
            value={title}
            onChange={(e) => setTitle(e.target.value)}
          />
          <p className="text-xs text-muted-foreground">显示在登录页、导航栏和浏览器标签页。</p>
        </div>
        <div className="grid gap-5 py-6 sm:grid-cols-3">
          <div className="space-y-1.5">
            <Label htmlFor="sys-upload">单附件上限（MB）</Label>
            <Input
              id="sys-upload"
              type="number"
              required
              min={MAX_UPLOAD_MB_MIN}
              max={MAX_UPLOAD_MB_MAX}
              step={1}
              disabled={busy}
              value={maxUploadMb}
              onChange={(e) => setMaxUploadMb(e.target.value)}
            />
            <p className="text-xs text-muted-foreground">反向代理请求体上限须不低于此值。</p>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="sys-group-members">每群人数上限</Label>
            <Input
              id="sys-group-members"
              type="number"
              required
              min={MAX_GROUP_MEMBERS_MIN}
              max={MAX_GROUP_MEMBERS_MAX}
              step={1}
              disabled={busy}
              value={maxGroupMembers}
              onChange={(e) => setMaxGroupMembers(e.target.value)}
            />
            <p className="text-xs text-muted-foreground">含群主，不影响已有群聊。</p>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="sys-session-days">会话有效期（天）</Label>
            <Input
              id="sys-session-days"
              type="number"
              required
              min={SESSION_DAYS_MIN}
              max={SESSION_DAYS_MAX}
              step={1}
              disabled={busy}
              value={sessionDays}
              onChange={(e) => setSessionDays(e.target.value)}
            />
            <p className="text-xs text-muted-foreground">对之后的新登录会话生效。</p>
          </div>
        </div>
        <div className="flex items-start justify-between gap-4 py-6">
          <div>
            <Label htmlFor="sys-trust-proxy" className="text-sm font-medium">
              信任反向代理转发头
            </Label>
            <p className="mt-1 text-xs leading-5 text-muted-foreground">
              仅当容器端口只允许可信代理访问，且代理会覆盖客户端转发头时开启，用于按真实客户端
              IP 限流。
            </p>
          </div>
          <input
            id="sys-trust-proxy"
            type="checkbox"
            role="switch"
            className="mt-0.5 h-6 w-11 shrink-0 cursor-pointer appearance-none rounded-full bg-input p-0.5 transition-colors before:block before:size-5 before:rounded-full before:bg-white before:shadow-sm before:transition-transform checked:bg-primary checked:before:translate-x-5 focus-visible:outline-2 focus-visible:outline-primary disabled:opacity-50"
            checked={trustProxy}
            disabled={busy}
            onChange={(e) => setTrustProxy(e.target.checked)}
          />
        </div>
        <div className="space-y-3 pt-6">
          {error && (
            <p role="alert" className="rounded-xl bg-destructive/10 p-3 text-sm text-destructive">
              {error}
            </p>
          )}
          <div className="flex justify-end">
            <Button type="submit" disabled={busy || !dirty} className="h-10 w-full rounded-xl px-5 sm:w-auto">
              {busy ? '正在保存…' : '保存设置'}
            </Button>
          </div>
        </div>
      </form>
      <Toast message={notice} onClose={() => setNotice('')} />
    </>
  );
}

export function AdminUsers({
  selfId,
  onSelfUsernameChange,
}: {
  selfId: string;
  onSelfUsernameChange?: (username: string) => void;
}) {
  const [users, setUsers] = useState<AdminUserInfo[]>();
  const [query, setQuery] = useState('');
  const [reload, setReload] = useState(0);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [removing, setRemoving] = useState<AdminUserInfo>();
  const [resetting, setResetting] = useState<AdminUserInfo>();
  const [resetPwd, setResetPwd] = useState('');
  const [renaming, setRenaming] = useState<AdminUserInfo>();
  const [renameUsername, setRenameUsername] = useState('');

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError('');
    api
      .adminUsers()
      .then((res) => {
        if (active) setUsers(res.users);
      })
      .catch((e) => {
        if (active) setError(explain(e));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [reload]);

  const term = query.trim().toLowerCase();
  const visible = users?.filter((u) => !term || u.username.toLowerCase().includes(term));
  const adminCount = users?.filter((u) => u.role === 'admin').length ?? 0;
  const totalDevices = users?.reduce((sum, u) => sum + u.deviceCount, 0) ?? 0;

  async function toggleRole(user: AdminUserInfo) {
    if (busyId) return;
    setBusyId(user.id);
    setError('');
    try {
      const nextRole = user.role === 'admin' ? 'user' : 'admin';
      const { user: updated } = await api.updateAdminUserRole(user.id, nextRole);
      setUsers((list) => list?.map((item) => (item.id === updated.id ? updated : item)));
      setNotice(`已将「${updated.username}」设为${nextRole === 'admin' ? '管理员' : '普通成员'}`);
    } catch (e) {
      setError(explain(e));
    } finally {
      setBusyId('');
    }
  }

  async function confirmRemove() {
    if (!removing || busyId) return;
    setBusyId(removing.id);
    setError('');
    try {
      await api.deleteAdminUser(removing.id);
      setUsers((list) => list?.filter((item) => item.id !== removing.id));
      setNotice(`已移除成员「${removing.username}」`);
      setRemoving(undefined);
    } catch (e) {
      setError(explain(e));
    } finally {
      setBusyId('');
    }
  }

  async function confirmResetPassword(e: FormEvent) {
    e.preventDefault();
    if (!resetting || busyId) return;
    if (!resetPwd) {
      setError('请输入新密码');
      return;
    }
    setBusyId(resetting.id);
    setError('');
    try {
      await api.adminResetUserPassword(resetting.id, { newPassword: resetPwd });
      setNotice(`已重置成员「${resetting.username}」的登录密码并使其旧会话失效`);
      setResetting(undefined);
      setResetPwd('');
    } catch (err) {
      setError(explain(err));
    } finally {
      setBusyId('');
    }
  }

  async function confirmRenameUsername(e: FormEvent) {
    e.preventDefault();
    if (!renaming || busyId) return;
    const nextUsername = renameUsername.trim();
    const parsed = usernameSchema.safeParse(nextUsername);
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? '用户名格式不正确');
      return;
    }
    if (nextUsername === renaming.username) {
      setRenaming(undefined);
      setRenameUsername('');
      return;
    }
    setBusyId(renaming.id);
    setError('');
    try {
      const { user: updated } = await api.updateAdminUserUsername(renaming.id, nextUsername);
      setUsers((list) => list?.map((item) => (item.id === updated.id ? updated : item)));
      if (updated.id === selfId) onSelfUsernameChange?.(updated.username);
      setNotice(`已将用户名修改为「${updated.username}」`);
      setRenaming(undefined);
      setRenameUsername('');
    } catch (err) {
      setError(explain(err));
    } finally {
      setBusyId('');
    }
  }

  return (
    <div className="grid min-w-0 gap-6">
      {/* 裸落画布的水平指标带 */}
      <dl className="grid grid-cols-3 divide-x divide-border/75 border-b border-border/75 pb-4 md:pb-5">
        <div className="pr-3 md:pr-4">
          <dt className="text-xs text-muted-foreground">成员总数</dt>
          <dd className="mt-1.5 text-[22px] font-medium leading-none tracking-[-0.03em] tabular-nums md:text-[28px]">
            {users ? users.length : '—'}
          </dd>
        </div>
        <div className="px-3 md:px-5">
          <dt className="text-xs text-muted-foreground">管理员</dt>
          <dd className="mt-1.5 text-[22px] font-medium leading-none tracking-[-0.03em] tabular-nums md:text-[28px]">
            {users ? adminCount : '—'}
          </dd>
        </div>
        <div className="pl-3 md:pl-5">
          <dt className="text-xs text-muted-foreground">已注册设备</dt>
          <dd className="mt-1.5 text-[22px] font-medium leading-none tracking-[-0.03em] tabular-nums md:text-[28px]">
            {users ? totalDevices : '—'}
          </dd>
        </div>
      </dl>

      {/* 工具栏 */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-48 flex-1 items-center gap-2 rounded-xl bg-muted/75 px-3 text-muted-foreground focus-within:bg-background focus-within:ring-2 focus-within:ring-primary/18 sm:max-w-xs">
          <Search size={15} />
          <input
            type="text"
            aria-label="搜索成员"
            placeholder="搜索用户名…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            className="h-9 min-w-0 flex-1 bg-transparent text-sm text-foreground outline-none placeholder:text-muted-foreground/75"
          />
          {query && (
            <button
              type="button"
              aria-label="清除搜索"
              onClick={() => setQuery('')}
              className="grid size-6 place-items-center rounded-full hover:bg-muted"
            >
              <X size={13} />
            </button>
          )}
        </div>
        <Button
          variant="ghost"
          aria-label="刷新成员列表"
          className="size-8.5 min-h-0 min-w-0 rounded-full p-0 text-muted-foreground"
          disabled={loading}
          onClick={() => setReload((n) => n + 1)}
        >
          <RefreshCw size={15} className={loading ? 'animate-spin' : undefined} />
        </Button>
      </div>

      {error && !removing && !resetting && !renaming && (
        <p role="alert" className="rounded-xl bg-destructive/10 p-3 text-sm text-destructive">
          {error}
          {!users && (
            <Button variant="link" onClick={() => setReload((n) => n + 1)}>
              重试
            </Button>
          )}
        </p>
      )}
      {!users && !error && (
        <div className="space-y-2.5">
          <Skeleton className="h-12 rounded-xl" />
          <Skeleton className="h-12 rounded-xl" />
          <Skeleton className="h-12 rounded-xl" />
        </div>
      )}
      {visible && visible.length === 0 && (
        <p role="status" className="py-12 text-center text-sm text-muted-foreground">
          {term ? '没有匹配的成员' : '暂无成员账号'}
        </p>
      )}
      {visible && visible.length > 0 && (
        <>
          {/* 手机端重排成员列表（零横向滚动、44px 触控） */}
          <ul className="divide-y divide-border/70 border-y border-border/80 md:hidden">
            {visible.map((u) => {
              const isSelf = u.id === selfId;
              const busy = busyId === u.id;
              return (
                <li key={u.id} className="space-y-3 py-4">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-2.5">
                      <EntityAvatar seed={u.id} name={u.username} avatarId={u.avatarId} size="sm" />
                      <div className="min-w-0">
                        <p className="truncate text-sm font-medium">
                          {u.username}
                          {isSelf && <span className="ml-1 text-xs text-muted-foreground">（我）</span>}
                        </p>
                        <p className="text-xs text-muted-foreground">
                          {formatDateTime(u.createdAt)}
                        </p>
                      </div>
                    </div>
                    {u.role === 'admin' ? (
                      <span className="shrink-0 rounded-md bg-accent px-2 py-0.5 text-xs font-medium text-accent-foreground">
                        管理员
                      </span>
                    ) : (
                      <span className="shrink-0 text-xs text-muted-foreground">成员</span>
                    )}
                  </div>
                  <div className="flex items-center gap-4 text-xs text-muted-foreground tabular-nums">
                    <span>设备 {u.deviceCount}</span>
                    <span>群聊 {u.groupCount}</span>
                    <span>消息 {u.messageCount}</span>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <Button
                      variant="outline"
                      disabled={!!busyId}
                      aria-label={`修改 ${u.username} 用户名`}
                      className="h-10 rounded-xl px-3 text-xs"
                      onClick={() => {
                        setError('');
                        setRenameUsername(u.username);
                        setRenaming(u);
                      }}
                    >
                      <Pencil size={14} />
                      改用户名
                    </Button>
                    {!isSelf && (
                      <>
                        <Button
                          variant="outline"
                          disabled={!!busyId}
                          className="h-10 flex-1 rounded-xl text-xs"
                          onClick={() => void toggleRole(u)}
                        >
                          <UserCog size={14} />
                          {busy ? '处理中…' : u.role === 'admin' ? '降为成员' : '设为管理员'}
                        </Button>
                        <Button
                          variant="outline"
                          disabled={!!busyId}
                          aria-label={`重置 ${u.username} 密码`}
                          className="h-10 rounded-xl px-3 text-xs"
                          onClick={() => {
                            setError('');
                            setResetPwd('');
                            setResetting(u);
                          }}
                        >
                          <KeyRound size={14} />
                          重置密码
                        </Button>
                        <Button
                          variant="outline"
                          disabled={!!busyId}
                          aria-label={`移除成员 ${u.username}`}
                          className="h-10 rounded-xl border-destructive/35 px-3.5 text-xs text-destructive hover:bg-destructive/10"
                          onClick={() => {
                            setError('');
                            setRemoving(u);
                          }}
                        >
                          <Trash2 size={14} />
                          移除
                        </Button>
                      </>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>

          {/* 桌面端完整数据表（保持原样） */}
          <div className="hidden overflow-x-auto border-y border-border/80 md:block">
            <table className="w-full min-w-[44rem] text-left text-sm text-foreground">
            <thead className="border-b border-border/75 text-xs text-muted-foreground">
              <tr className="whitespace-nowrap">
                <th className="py-2.5 pr-3 font-medium">成员</th>
                <th className="px-3 py-2.5 font-medium">角色</th>
                <th className="px-3 py-2.5 text-right font-medium">设备</th>
                <th className="px-3 py-2.5 text-right font-medium">群聊</th>
                <th className="px-3 py-2.5 text-right font-medium">消息</th>
                <th className="px-3 py-2.5 font-medium">注册时间</th>
                <th className="py-2.5 pl-3 text-right font-medium">操作</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border/60">
              {visible.map((u) => {
                const isSelf = u.id === selfId;
                const busy = busyId === u.id;
                return (
                  <tr key={u.id} className="align-middle transition-colors hover:bg-surface/65">
                    <td className="py-3 pr-3">
                      <div className="flex items-center gap-2.5">
                        <EntityAvatar seed={u.id} name={u.username} avatarId={u.avatarId} size="xs" />
                        <span className="font-medium">{u.username}</span>
                        {isSelf && (
                          <span className="text-xs text-muted-foreground">（我）</span>
                        )}
                      </div>
                    </td>
                    <td className="px-3 py-3 text-xs whitespace-nowrap">
                      {u.role === 'admin' ? (
                        <span className="rounded-md bg-accent px-2 py-0.5 font-medium text-accent-foreground">
                          管理员
                        </span>
                      ) : (
                        <span className="text-muted-foreground">成员</span>
                      )}
                    </td>
                    <td className="px-3 py-3 text-right whitespace-nowrap tabular-nums">
                      {u.deviceCount}
                    </td>
                    <td className="px-3 py-3 text-right whitespace-nowrap tabular-nums">
                      {u.groupCount}
                    </td>
                    <td className="px-3 py-3 text-right whitespace-nowrap tabular-nums">
                      {u.messageCount}
                    </td>
                    <td className="px-3 py-3 text-xs whitespace-nowrap text-muted-foreground">
                      {formatDateTime(u.createdAt)}
                    </td>
                    <td className="py-3 pl-3 text-right whitespace-nowrap">
                      <div className="inline-flex items-center justify-end gap-1">
                        <Button
                          variant="outline"
                          disabled={isSelf || !!busyId}
                          className="h-8 min-h-0 rounded-lg px-2.5 text-xs whitespace-nowrap"
                          onClick={() => void toggleRole(u)}
                        >
                          <UserCog size={13.5} />
                          {busy ? '处理中…' : u.role === 'admin' ? '降为成员' : '设为管理员'}
                        </Button>
                        <Button
                          variant="ghost"
                          disabled={!!busyId}
                          aria-label={`修改 ${u.username} 用户名`}
                          title="修改用户名"
                          className="size-8 min-h-0 min-w-0 rounded-lg p-0 text-muted-foreground hover:bg-muted hover:text-foreground"
                          onClick={() => {
                            setError('');
                            setRenameUsername(u.username);
                            setRenaming(u);
                          }}
                        >
                          <Pencil size={14.5} />
                        </Button>
                        <Button
                          variant="ghost"
                          disabled={isSelf || !!busyId}
                          aria-label={`重置 ${u.username} 密码`}
                          title="重置登录密码"
                          className="size-8 min-h-0 min-w-0 rounded-lg p-0 text-muted-foreground hover:bg-muted hover:text-foreground"
                          onClick={() => {
                            setError('');
                            setResetPwd('');
                            setResetting(u);
                          }}
                        >
                          <KeyRound size={14.5} />
                        </Button>
                        <Button
                          variant="ghost"
                          disabled={isSelf || !!busyId}
                          aria-label={`移除成员 ${u.username}`}
                          title={`移除成员 ${u.username}`}
                          className="size-8 min-h-0 min-w-0 rounded-lg p-0 text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                          onClick={() => {
                            setError('');
                            setRemoving(u);
                          }}
                        >
                          <Trash2 size={14.5} />
                        </Button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          </div>
        </>
      )}

      <Sheet
        open={!!renaming}
        onOpenChange={(open) => {
          if (!open && !busyId) {
            setRenaming(undefined);
            setRenameUsername('');
            setError('');
          }
        }}
      >
        <SheetContent>
          <SheetTitle>修改「{renaming?.username}」的用户名</SheetTitle>
          <SheetDescription className="text-pretty">
            用户名须为 3–32 位字母、数字或下划线，修改后该成员下次登录需使用新用户名。
          </SheetDescription>
          <form onSubmit={(e) => void confirmRenameUsername(e)} className="mt-4 space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="admin-rename-username">新用户名</Label>
              <Input
                id="admin-rename-username"
                autoFocus
                required
                minLength={3}
                maxLength={32}
                disabled={!!busyId}
                value={renameUsername}
                onChange={(e) => setRenameUsername(e.target.value)}
                placeholder="输入新用户名"
              />
            </div>
            {error && (
              <p role="alert" className="rounded-xl bg-destructive/10 p-3 text-sm text-destructive">
                {error}
              </p>
            )}
            <div className="flex justify-end gap-2">
              <SheetClose asChild>
                <Button type="button" variant="outline" disabled={!!busyId}>
                  取消
                </Button>
              </SheetClose>
              <Button
                type="submit"
                disabled={!!busyId || !renameUsername.trim() || renameUsername.trim() === renaming?.username}
              >
                {busyId ? '正在保存…' : '确认修改'}
              </Button>
            </div>
          </form>
        </SheetContent>
      </Sheet>

      <Sheet
        open={!!resetting}
        onOpenChange={(open) => {
          if (!open && !busyId) {
            setResetting(undefined);
            setResetPwd('');
            setError('');
          }
        }}
      >
        <SheetContent>
          <SheetTitle>重置「{resetting?.username}」的登录密码</SheetTitle>
          <SheetDescription className="text-pretty">
            重置后该成员当前所有登录会话将立即失效，需要使用新密码重新登录。
          </SheetDescription>
          <form onSubmit={(e) => void confirmResetPassword(e)} className="mt-4 space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="admin-reset-pwd">新密码</Label>
              <Input
                id="admin-reset-pwd"
                type="password"
                autoFocus
                required
                disabled={!!busyId}
                value={resetPwd}
                onChange={(e) => setResetPwd(e.target.value)}
                placeholder="输入临时新密码"
              />
            </div>
            {error && (
              <p role="alert" className="rounded-xl bg-destructive/10 p-3 text-sm text-destructive">
                {error}
              </p>
            )}
            <div className="flex justify-end gap-2">
              <SheetClose asChild>
                <Button type="button" variant="outline" disabled={!!busyId}>
                  取消
                </Button>
              </SheetClose>
              <Button type="submit" disabled={!!busyId || !resetPwd}>
                {busyId ? '正在重置…' : '确认重置'}
              </Button>
            </div>
          </form>
        </SheetContent>
      </Sheet>

      <Sheet
        open={!!removing}
        onOpenChange={(open) => {
          if (!open && !busyId) {
            setRemoving(undefined);
            setError('');
          }
        }}
      >
        <SheetContent>
          <SheetTitle>移除成员「{removing?.username}」？</SheetTitle>
          <SheetDescription className="text-pretty">
            将删除该账号及其所有设备与登录会话；其名下若还有其他成员的群聊将自动移交群主，仅其一人的群聊会一并清理。
          </SheetDescription>
          {error && (
            <p role="alert" className="rounded-xl bg-destructive/10 p-3 text-sm text-destructive">
              {error}
            </p>
          )}
          <div className="grid grid-cols-2 gap-3">
            <SheetClose asChild>
              <Button variant="outline" disabled={!!busyId}>
                取消
              </Button>
            </SheetClose>
            <Button variant="destructive" disabled={!!busyId} onClick={() => void confirmRemove()}>
              {busyId ? '处理中…' : '确认移除'}
            </Button>
          </div>
        </SheetContent>
      </Sheet>
      <Toast message={notice} onClose={() => setNotice('')} />
    </div>
  );
}

export function AdminGroups() {
  const [groups, setGroups] = useState<AdminGroupInfo[]>();
  const [summary, setSummary] = useState<{
    totalGroups: number;
    totalMessages: number;
    activeMessages: number;
    totalStorageBytes: number;
  }>();
  const [query, setQuery] = useState('');
  const [reload, setReload] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [editing, setEditing] = useState<AdminGroupInfo>();
  const [clearing, setClearing] = useState<AdminGroupInfo>();
  const [deleting, setDeleting] = useState<AdminGroupInfo>();
  const [busyDelete, setBusyDelete] = useState(false);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError('');
    api
      .adminGroups()
      .then((res) => {
        if (!active) return;
        setGroups(res.groups);
        setSummary(res.summary);
      })
      .catch((e) => {
        if (active) setError(explain(e));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [reload]);

  const term = query.trim().toLowerCase();
  const visible = groups?.filter(
    (g) =>
      !term ||
      g.name.toLowerCase().includes(term) ||
      g.ownerName.toLowerCase().includes(term),
  );

  async function confirmDelete() {
    if (!deleting || busyDelete) return;
    setBusyDelete(true);
    setError('');
    try {
      await api.deleteAdminGroup(deleting.id);
      setNotice(`已解散群聊「${deleting.name}」`);
      setDeleting(undefined);
      setReload((n) => n + 1);
    } catch (e) {
      setError(explain(e));
    } finally {
      setBusyDelete(false);
    }
  }

  return (
    <div className="grid min-w-0 gap-6">
      {/* 裸落画布的水平指标带 */}
      <dl className="grid grid-cols-3 divide-x divide-border/75 border-b border-border/75 pb-4 md:pb-5">
        <div className="pr-3 md:pr-4">
          <dt className="text-xs text-muted-foreground">群聊总数</dt>
          <dd className="mt-1.5 text-[22px] font-medium leading-none tracking-[-0.03em] tabular-nums md:text-[28px]">
            {summary ? summary.totalGroups : '—'}
          </dd>
        </div>
        <div className="px-3 md:px-5">
          <dt className="text-xs text-muted-foreground">群消息</dt>
          <dd className="mt-1.5 flex flex-wrap items-baseline gap-x-1.5 gap-y-0.5">
            <span className="text-[22px] font-medium leading-none tracking-[-0.03em] tabular-nums md:text-[28px]">
              {summary ? summary.totalMessages : '—'}
            </span>
            {summary && (
              <span className="text-[11px] text-muted-foreground md:text-xs">
                有效 {summary.activeMessages}
              </span>
            )}
          </dd>
        </div>
        <div className="pl-3 md:pl-5">
          <dt className="text-xs text-muted-foreground">附件空间</dt>
          <dd className="mt-1.5 text-[20px] font-medium leading-none tracking-[-0.03em] tabular-nums md:text-[28px]">
            {summary ? formatBytes(summary.totalStorageBytes) : '—'}
          </dd>
        </div>
      </dl>

      {/* 工具栏 */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-48 flex-1 items-center gap-2 rounded-xl bg-muted/75 px-3 text-muted-foreground focus-within:bg-background focus-within:ring-2 focus-within:ring-primary/18 sm:max-w-xs">
          <Search size={15} />
          <input
            type="text"
            aria-label="搜索群聊"
            placeholder="搜索群名或群主…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            className="h-9 min-w-0 flex-1 bg-transparent text-sm text-foreground outline-none placeholder:text-muted-foreground/75"
          />
          {query && (
            <button
              type="button"
              aria-label="清除搜索"
              onClick={() => setQuery('')}
              className="grid size-6 place-items-center rounded-full hover:bg-muted"
            >
              <X size={13} />
            </button>
          )}
        </div>
        <Button
          variant="ghost"
          aria-label="刷新群聊列表"
          className="size-8.5 min-h-0 min-w-0 rounded-full p-0 text-muted-foreground"
          disabled={loading}
          onClick={() => setReload((n) => n + 1)}
        >
          <RefreshCw size={15} className={loading ? 'animate-spin' : undefined} />
        </Button>
      </div>

      {error && !deleting && (
        <p role="alert" className="rounded-xl bg-destructive/10 p-3 text-sm text-destructive">
          {error}
          {!groups && (
            <Button variant="link" onClick={() => setReload((n) => n + 1)}>
              重试
            </Button>
          )}
        </p>
      )}
      {!groups && !error && (
        <div className="space-y-2.5">
          <Skeleton className="h-12 rounded-xl" />
          <Skeleton className="h-12 rounded-xl" />
        </div>
      )}
      {visible && visible.length === 0 && (
        <p role="status" className="py-12 text-center text-sm text-muted-foreground">
          {term ? '没有匹配的群聊' : '服务器暂时没有群聊'}
        </p>
      )}
      {visible && visible.length > 0 && (
        <>
          {/* 手机端重排群聊列表（完整展示清空策略与操作按钮，零横向滚动） */}
          <ul className="divide-y divide-border/70 border-y border-border/80 md:hidden">
            {visible.map((g) => (
              <li key={g.id} className="space-y-3 py-4">
                <div className="flex items-start justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-2.5">
                    <EntityAvatar seed={g.id} name={g.name} avatarId={g.avatarId} group size="sm" />
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium">{g.name}</p>
                      <p className="truncate text-xs text-muted-foreground">群主：{g.ownerName}</p>
                    </div>
                  </div>
                  {g.autoClearDays ? (
                    <span className="inline-flex shrink-0 items-center gap-1 rounded-md bg-accent px-2 py-0.5 text-[11.5px] font-medium text-accent-foreground">
                      <Clock size={11} />
                      {autoClearLabel(g.autoClearDays)}
                    </span>
                  ) : (
                    <span className="shrink-0 text-xs text-muted-foreground">不自动清空</span>
                  )}
                </div>
                <div className="grid grid-cols-3 gap-2 rounded-xl bg-surface/80 px-3 py-2 text-xs tabular-nums">
                  <div>
                    <span className="block text-[11px] text-muted-foreground">成员</span>
                    <span className="font-medium text-foreground">{g.memberCount} 人</span>
                  </div>
                  <div>
                    <span className="block text-[11px] text-muted-foreground">有效/总消息</span>
                    <span className="font-medium text-foreground">
                      {g.activeMessageCount} / {g.messageCount}
                    </span>
                  </div>
                  <div>
                    <span className="block text-[11px] text-muted-foreground">占用空间</span>
                    <span className="font-medium text-foreground">
                      {formatBytes(g.storageBytes)}
                    </span>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    variant="outline"
                    className="h-10 flex-1 rounded-xl text-xs"
                    onClick={() => setEditing(g)}
                  >
                    <Clock size={14} />
                    定时清空
                  </Button>
                  <Button
                    variant="outline"
                    className="h-10 flex-1 rounded-xl text-xs"
                    onClick={() => setClearing(g)}
                  >
                    <Eraser size={14} />
                    留痕清理
                  </Button>
                  <Button
                    variant="outline"
                    aria-label={`解散群聊 ${g.name}`}
                    className="h-10 rounded-xl border-destructive/35 px-3.5 text-xs text-destructive hover:bg-destructive/10"
                    onClick={() => {
                      setError('');
                      setDeleting(g);
                    }}
                  >
                    <Trash2 size={14} />
                    解散
                  </Button>
                </div>
              </li>
            ))}
          </ul>

          {/* 桌面端完整数据表（保持原样） */}
          <div className="hidden overflow-x-auto border-y border-border/80 md:block">
            <table className="w-full min-w-[46rem] text-left text-sm text-foreground">
            <thead className="border-b border-border/75 text-xs text-muted-foreground">
              <tr className="whitespace-nowrap">
                <th className="py-2.5 pr-3 font-medium">群聊</th>
                <th className="px-3 py-2.5 text-right font-medium">成员</th>
                <th className="px-3 py-2.5 text-right font-medium">消息</th>
                <th className="px-3 py-2.5 text-right font-medium">占用空间</th>
                <th className="px-3 py-2.5 font-medium">清空策略</th>
                <th className="px-3 py-2.5 font-medium">最近消息</th>
                <th className="py-2.5 pl-3 text-right font-medium">操作</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border/60">
              {visible.map((g) => (
                <tr key={g.id} className="align-middle transition-colors hover:bg-surface/65">
                  <td className="max-w-[13rem] py-3 pr-3">
                    <div className="flex items-center gap-2.5">
                      <EntityAvatar seed={g.id} name={g.name} avatarId={g.avatarId} group size="xs" />
                      <div className="min-w-0">
                        <p className="truncate font-medium" title={g.name}>
                          {g.name}
                        </p>
                        <p className="truncate text-xs text-muted-foreground">
                          群主：{g.ownerName}
                        </p>
                      </div>
                    </div>
                  </td>
                  <td className="px-3 py-3 text-right whitespace-nowrap tabular-nums">
                    {g.memberCount}
                  </td>
                  <td className="px-3 py-3 text-right whitespace-nowrap tabular-nums">
                    <span className="font-medium">{g.activeMessageCount}</span>
                    <span className="text-muted-foreground"> / {g.messageCount}</span>
                  </td>
                  <td className="px-3 py-3 text-right whitespace-nowrap tabular-nums">
                    <span className="block font-medium">{formatBytes(g.storageBytes)}</span>
                    <span className="block text-[11px] text-muted-foreground">
                      {g.attachmentCount} 个附件
                    </span>
                  </td>
                  <td className="px-3 py-3 text-xs whitespace-nowrap">
                    {g.autoClearDays ? (
                      <span className="inline-flex items-center gap-1 rounded-md bg-accent px-2 py-0.5 font-medium text-accent-foreground">
                        <Clock size={11} />
                        {autoClearLabel(g.autoClearDays)}
                      </span>
                    ) : (
                      <span className="text-muted-foreground">不自动清空</span>
                    )}
                  </td>
                  <td className="px-3 py-3 text-xs whitespace-nowrap text-muted-foreground">
                    {g.lastMessageAt ? formatDateTime(g.lastMessageAt) : '暂无消息'}
                  </td>
                  <td className="py-3 pl-3 text-right whitespace-nowrap">
                    <div className="inline-flex items-center justify-end gap-1">
                      <Button
                        variant="outline"
                        className="h-8 min-h-0 rounded-lg px-2.5 text-xs whitespace-nowrap"
                        onClick={() => setEditing(g)}
                      >
                        <Clock size={13} />
                        定时清空
                      </Button>
                      <Button
                        variant="outline"
                        className="h-8 min-h-0 rounded-lg px-2.5 text-xs whitespace-nowrap"
                        onClick={() => setClearing(g)}
                      >
                        <Eraser size={13} />
                        留痕清理
                      </Button>
                      <Button
                        variant="ghost"
                        aria-label={`解散群聊 ${g.name}`}
                        title={`解散群聊 ${g.name}`}
                        className="size-8 min-h-0 min-w-0 rounded-lg p-0 text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                        onClick={() => {
                          setError('');
                          setDeleting(g);
                        }}
                      >
                        <Trash2 size={14.5} />
                      </Button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          </div>
        </>
      )}

      {editing && (
        <GroupAutoClearPanel
          groupName={editing.name}
          currentDays={editing.autoClearDays}
          close={() => setEditing(undefined)}
          onSave={async (autoClearDays, applyToExisting) => {
            await api.updateAdminGroup(editing.id, { autoClearDays, applyToExisting });
            setNotice(
              `已更新「${editing.name}」的清空策略：${autoClearLabel(autoClearDays)}${applyToExisting ? '（已同步清理超期历史）' : ''}`,
            );
            setReload((n) => n + 1);
          }}
        />
      )}

      {clearing && (
        <ClearGroupHistoryPanel
          groupName={clearing.name}
          close={() => setClearing(undefined)}
          onClear={async (req) => {
            const res = await api.clearAdminGroupHistory(clearing.id, req);
            setNotice(`已留痕清理「${clearing.name}」的 ${res.clearedCount} 条历史消息`);
            setReload((n) => n + 1);
          }}
        />
      )}

      <Sheet
        open={!!deleting}
        onOpenChange={(open) => {
          if (!open && !busyDelete) {
            setDeleting(undefined);
            setError('');
          }
        }}
      >
        <SheetContent>
          <SheetTitle>解散群聊「{deleting?.name}」？</SheetTitle>
          <SheetDescription className="text-pretty">
            解散后将永久删除该群的所有消息记录与服务器附件，所有成员将立即退出该群。
          </SheetDescription>
          {error && (
            <p role="alert" className="rounded-xl bg-destructive/10 p-3 text-sm text-destructive">
              {error}
            </p>
          )}
          <div className="grid grid-cols-2 gap-3">
            <SheetClose asChild>
              <Button variant="outline" disabled={busyDelete}>
                取消
              </Button>
            </SheetClose>
            <Button variant="destructive" disabled={busyDelete} onClick={() => void confirmDelete()}>
              {busyDelete ? '处理中…' : '确认解散'}
            </Button>
          </div>
        </SheetContent>
      </Sheet>
      <Toast message={notice} onClose={() => setNotice('')} />
    </div>
  );
}

export function AdminPermissions({
  onPermissionsChange,
}: {
  onPermissionsChange?: (perms: MemberPermissions) => void;
}) {
  const [saved, setSaved] = useState<AdminSettings>();
  const [reload, setReload] = useState(0);
  const [busyKey, setBusyKey] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  useEffect(() => {
    let active = true;
    setError('');
    api
      .adminSettings()
      .then((res) => {
        if (active) setSaved(res);
      })
      .catch((e) => {
        if (active) setError(explain(e));
      });
    return () => {
      active = false;
    };
  }, [reload]);

  async function toggle(key: keyof MemberPermissions, nextVal: boolean) {
    if (!saved || busyKey) return;
    setBusyKey(key);
    setError('');
    try {
      const updated = await api.updateAdminSettings({
        ...saved,
        [key]: nextVal,
      });
      setSaved(updated);
      onPermissionsChange?.({
        allowMemberPrivateChat: updated.allowMemberPrivateChat,
        allowMemberAdminChat: updated.allowMemberAdminChat,
        allowGroupCreate: updated.allowGroupCreate,
      });
      setNotice('权限策略已更新并立即生效');
    } catch (e) {
      setError(explain(e));
    } finally {
      setBusyKey('');
    }
  }

  if (!saved) {
    return (
      <div className="grid max-w-2xl min-w-0 gap-4">
        {error ? (
          <p role="alert" className="rounded-xl bg-destructive/10 p-3 text-sm text-destructive">
            {error}
            <Button variant="link" onClick={() => setReload((n) => n + 1)}>
              重试
            </Button>
          </p>
        ) : (
          <Skeleton className="h-56 rounded-xl" />
        )}
      </div>
    );
  }

  const items: Array<{
    key: keyof MemberPermissions;
    title: string;
    desc: string;
  }> = [
    {
      key: 'allowMemberPrivateChat',
      title: '允许普通成员互相私聊',
      desc: '关闭后，普通成员之间将无法发起或发送 1:1 私聊消息（管理员不受限制）。',
    },
    {
      key: 'allowMemberAdminChat',
      title: '允许普通成员私聊管理员',
      desc: '关闭后，普通成员将无法向管理员发起或发送私聊；管理员仍可主动私聊任意成员。',
    },
    {
      key: 'allowGroupCreate',
      title: '允许普通成员创建群聊',
      desc: '关闭后，仅系统管理员可以新建群聊，普通成员的建群入口将隐藏且接口拒绝。',
    },
  ];

  return (
    <div className="grid max-w-2xl min-w-0 gap-4">
      <p className="text-sm text-muted-foreground">
        以下权限仅约束普通成员，系统管理员始终保留完整的私聊、建群与查看消息编辑历史权限。切换后即时生效并同步到在线客户端。
      </p>
      {error && (
        <p role="alert" className="rounded-xl bg-destructive/10 p-3 text-sm text-destructive">
          {error}
        </p>
      )}
      <div className="divide-y divide-border/75 border-y border-border/80">
        {items.map(({ key, title, desc }) => (
          <div key={key} className="flex items-start justify-between gap-4 py-5">
            <div className="min-w-0 flex-1">
              <Label htmlFor={`perm-${key}`} className="text-sm font-medium">
                {title}
              </Label>
              <p className="mt-1 text-xs leading-5 text-muted-foreground">{desc}</p>
            </div>
            <input
              id={`perm-${key}`}
              type="checkbox"
              role="switch"
              aria-label={title}
              className="mt-0.5 h-6 w-11 shrink-0 cursor-pointer appearance-none rounded-full bg-input p-0.5 transition-colors before:block before:size-5 before:rounded-full before:bg-white before:shadow-sm before:transition-transform checked:bg-primary checked:before:translate-x-5 focus-visible:outline-2 focus-visible:outline-primary disabled:opacity-50"
              checked={saved[key]}
              disabled={!!busyKey}
              onChange={(e) => void toggle(key, e.target.checked)}
            />
          </div>
        ))}
      </div>
      <Toast message={notice} onClose={() => setNotice('')} />
    </div>
  );
}

const TECH_STACK_BADGES = [
  { label: 'React', value: '19', color: '#087EA4' },
  { label: 'Tailwind CSS', value: '4', color: '#06B6D4' },
  { label: 'TypeScript', value: '5', color: '#3178C6' },
  { label: 'Node.js', value: '22+', color: '#339933' },
  { label: 'Fastify', value: '5', color: '#1F2328' },
  { label: 'SQLite', value: '3', color: '#003B57' },
] as const;

const DOCKER_PULL_COMMAND = 'docker pull ghcr.io/hyrchen/seplex:latest';

function ShieldBadge({
  label,
  value,
  color,
}: {
  label: string;
  value: string;
  color: string;
}) {
  return (
    <span className="inline-flex overflow-hidden rounded-[3px] text-[11.5px] leading-none font-medium tracking-[0.01em] select-none shadow-2xs">
      <span className="bg-[#555555] px-2 py-1.5 text-white">{label}</span>
      <span className="px-2 py-1.5 text-white" style={{ backgroundColor: color }}>
        {value}
      </span>
    </span>
  );
}

export function AdminAbout() {
  const [data, setData] = useState<AdminAboutInfo>();
  const [updateResult, setUpdateResult] = useState<AdminUpdateCheckResult | null>(null);
  const [reload, setReload] = useState(0);
  const [error, setError] = useState('');
  const [checking, setChecking] = useState(false);
  const [checkError, setCheckError] = useState('');
  const [copiedCmd, setCopiedCmd] = useState(false);
  const [notice, setNotice] = useState('');

  useEffect(() => {
    let active = true;
    setError('');
    api
      .adminAbout()
      .then((res) => {
        if (!active) return;
        setData(res);
        setUpdateResult(res.lastUpdateCheck);
      })
      .catch((e) => {
        if (active) setError(explain(e));
      });
    return () => {
      active = false;
    };
  }, [reload]);

  async function handleCheckUpdate() {
    if (checking) return;
    setChecking(true);
    setCheckError('');
    try {
      const result = await api.checkAdminUpdate();
      setUpdateResult(result);
      if (result.status === 'update_available' && result.latestVersion) {
        setNotice(`发现新版本 ${result.latestVersion}`);
      } else if (result.status === 'up_to_date') {
        setNotice('当前已是最新版本');
      }
    } catch (e) {
      setCheckError(explain(e));
    } finally {
      setChecking(false);
    }
  }

  async function copyUpdateCommand() {
    try {
      await navigator.clipboard.writeText(DOCKER_PULL_COMMAND);
      setCopiedCmd(true);
      setNotice('已复制 Docker 拉取命令');
      setTimeout(() => setCopiedCmd(false), 2000);
    } catch {
      setNotice('复制失败，请手动选中命令复制');
    }
  }

  if (!data) {
    return (
      <div className="grid max-w-3xl min-w-0 gap-6">
        {error ? (
          <p role="alert" className="rounded-xl bg-destructive/10 p-3 text-sm text-destructive">
            {error}
            <Button variant="link" onClick={() => setReload((n) => n + 1)}>
              重试
            </Button>
          </p>
        ) : (
          <>
            <Skeleton className="h-64 rounded-2xl" />
            <Skeleton className="h-44 rounded-2xl" />
          </>
        )}
      </div>
    );
  }

  const repoPath = data.repositoryUrl.replace(/^https?:\/\/github\.com\//i, '');

  return (
    <div className="grid max-w-3xl min-w-0 gap-7">
      {/* GitHub 首图展示卡（纯本地资源与样式，兼容严格 CSP 与深浅色主题） */}
      <section className="overflow-hidden rounded-2xl border border-border/80 bg-card px-6 py-8 text-center sm:px-10 sm:py-10">
        <img
          src="/icon-512.png"
          alt="Seplex Logo"
          width={108}
          height={108}
          className="mx-auto size-[104px] rounded-[24px] shadow-md select-none sm:size-[112px]"
        />
        <h3 className="mt-4 text-[30px] font-semibold tracking-[-0.03em] text-foreground">
          Seplex
        </h3>
        <div className="mx-auto mt-4 max-w-2xl border-t border-border/75 pt-4">
          <p className="text-sm leading-7 text-balance text-foreground/90 sm:text-[15px]">
            安全（<strong className="font-semibold text-foreground">Se</strong>cure）、私密（
            <strong className="font-semibold text-foreground">P</strong>rivate）、轻量（
            <strong className="font-semibold text-foreground">L</strong>ight）、可扩展（
            <strong className="font-semibold text-foreground">Ex</strong>
            tensible）的自托管即时通讯平台
          </p>
        </div>

        <div className="mt-5 flex flex-wrap items-center justify-center gap-1.5">
          {TECH_STACK_BADGES.map((badge) => (
            <ShieldBadge
              key={badge.label}
              label={badge.label}
              value={badge.value}
              color={badge.color}
            />
          ))}
        </div>
      </section>

      {/* 平台版本与仓库信息 */}
      <section className="space-y-4">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h3 className="text-base font-semibold tracking-[-0.015em]">平台信息与更新</h3>
            <p className="mt-0.5 text-xs text-muted-foreground">
              检查更新时由服务器按需访问 GitHub Releases，默认不主动发起外部请求。
            </p>
          </div>
          <Button
            type="button"
            variant="outline"
            disabled={checking}
            className="h-9 min-h-0 rounded-xl px-3.5 text-xs"
            onClick={() => void handleCheckUpdate()}
          >
            <RefreshCw size={14} className={checking ? 'animate-spin' : undefined} />
            {checking ? '正在检查…' : updateResult ? '重新检查' : '检查更新'}
          </Button>
        </div>

        <dl className="grid grid-cols-1 gap-px overflow-hidden rounded-2xl border border-border/80 bg-border/75 sm:grid-cols-2">
          <div className="bg-background px-5 py-4">
            <dt className="text-xs font-medium text-muted-foreground">当前版本</dt>
            <dd className="mt-1.5 font-mono text-lg font-semibold tracking-[-0.02em] tabular-nums">
              {data.version}
            </dd>
          </div>
          <div className="bg-background px-5 py-4">
            <dt className="text-xs font-medium text-muted-foreground">GitHub 仓库</dt>
            <dd className="mt-1.5 text-base font-medium">
              <a
                href={data.repositoryUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 text-primary hover:underline"
              >
                {repoPath}
                <ExternalLink size={14} />
              </a>
            </dd>
          </div>
        </dl>

        {checkError && (
          <div
            role="alert"
            className="flex items-start gap-2.5 rounded-2xl bg-destructive/10 px-4 py-3 text-sm text-destructive"
          >
            <CircleAlert size={16} className="mt-0.5 shrink-0" />
            <div className="min-w-0 flex-1">
              <p className="font-medium">检查更新失败</p>
              <p className="mt-0.5 text-xs leading-5 text-destructive/90">{checkError}</p>
            </div>
          </div>
        )}

        {updateResult && (
          <div
            role="status"
            className={cn(
              'space-y-3 rounded-2xl border px-4.5 py-4 text-sm',
              updateResult.status === 'update_available'
                ? 'border-primary/35 bg-accent/60'
                : 'border-border/80 bg-surface/80',
            )}
          >
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="flex min-w-0 items-start gap-2.5">
                {updateResult.status === 'update_available' ? (
                  <ArrowUpCircle size={18} className="mt-0.5 shrink-0 text-primary" />
                ) : updateResult.status === 'up_to_date' ? (
                  <CheckCircle2 size={18} className="mt-0.5 shrink-0 text-success" />
                ) : (
                  <Info size={18} className="mt-0.5 shrink-0 text-muted-foreground" />
                )}
                <div className="min-w-0">
                  <p className="font-medium text-foreground">
                    {updateResult.status === 'update_available' && updateResult.latestVersion
                      ? `发现新版本 ${updateResult.latestVersion}`
                      : updateResult.status === 'up_to_date'
                        ? `当前已是最新版本（${updateResult.currentVersion}）`
                        : updateResult.status === 'ahead' && updateResult.latestVersion
                          ? `当前版本（${updateResult.currentVersion}）高于最新正式版（${updateResult.latestVersion}）`
                          : updateResult.latestVersion
                            ? `最新正式版为 ${updateResult.latestVersion}（当前版本 ${updateResult.currentVersion} 无法自动对比）`
                            : '仓库暂未发布正式版本'}
                  </p>
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    检查于 {formatDateTime(updateResult.checkedAt)}
                    {updateResult.cached ? '（缓存）' : ''}
                    {updateResult.publishedAt
                      ? ` · 发布于 ${formatDateTime(updateResult.publishedAt)}`
                      : ''}
                  </p>
                </div>
              </div>
              {updateResult.releaseUrl && (
                <a
                  href={updateResult.releaseUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex h-8 items-center gap-1 rounded-xl border border-border/80 bg-background px-3 text-xs font-medium text-foreground transition-colors hover:bg-muted"
                >
                  查看 Release
                  <ExternalLink size={12.5} />
                </a>
              )}
            </div>

            {updateResult.status === 'update_available' && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-background/85 px-3 py-2 text-xs">
                <code className="truncate font-mono text-foreground/90">{DOCKER_PULL_COMMAND}</code>
                <Button
                  type="button"
                  variant="ghost"
                  className="h-7 min-h-0 rounded-lg px-2 text-xs text-muted-foreground hover:text-foreground"
                  onClick={() => void copyUpdateCommand()}
                >
                  {copiedCmd ? <Check size={13} className="text-success" /> : <Copy size={13} />}
                  {copiedCmd ? '已复制' : '复制命令'}
                </Button>
              </div>
            )}

            {updateResult.releaseNotes && (
              <details className="group">
                <summary className="cursor-pointer text-xs font-medium text-muted-foreground transition-colors hover:text-foreground">
                  查看更新说明
                </summary>
                <div className="mt-2 max-h-72 overflow-auto rounded-xl border border-border/70 bg-background/80 p-4 text-[13px] leading-6 text-foreground/90">
                  <Markdown text={updateResult.releaseNotes} />
                </div>
              </details>
            )}
          </div>
        )}
      </section>

      <Toast message={notice} onClose={() => setNotice('')} />
    </div>
  );
}
