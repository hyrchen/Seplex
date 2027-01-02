import { useEffect, useMemo, useState } from 'react';
import {
  Ban,
  ChevronLeft,
  ChevronRight,
  Copy,
  History,
  Link2,
  RefreshCw,
  Search,
  Ticket,
  Trash2,
  X,
} from 'lucide-react';
import {
  INVITE_DEFAULT_EXPIRES_SECONDS,
  INVITE_MAX_BATCH_COUNT,
  INVITE_MAX_EXPIRES_SECONDS,
  INVITE_MAX_USES,
  INVITE_NOTE_MAX_LENGTH,
  type CleanupInviteScope,
  type InviteInfo,
  type InviteUsagesResponse,
} from '@seplex/shared';
import { api } from '@/lib/device';
import { explain, formatDateTime } from '@/lib/account';
import { cn } from '@/lib/utils';
import { Button } from './ui/button';
import { Label } from './ui/label';
import { Sheet, SheetClose, SheetContent, SheetDescription, SheetTitle } from './ui/sheet';
import { Skeleton } from './ui/skeleton';
import { Toast } from './ui/toast';

type InviteStatus = 'active' | 'exhausted' | 'expired' | 'revoked';
type StatusFilter = 'all' | InviteStatus;

const STATUS_META: Record<InviteStatus, { label: string; badge: string }> = {
  active: { label: '有效', badge: 'bg-success/12 text-success' },
  exhausted: { label: '已用完', badge: 'bg-muted text-foreground/80' },
  expired: { label: '已过期', badge: 'bg-muted text-muted-foreground' },
  revoked: { label: '已吊销', badge: 'bg-destructive/12 text-destructive' },
};

const shortTimeFormat = new Intl.DateTimeFormat('zh-CN', {
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});

function formatShortTime(value: string) {
  return shortTimeFormat.format(new Date(value));
}

function formatRemaining(expiresAt: string, now: number) {
  const diffMs = Date.parse(expiresAt) - now;
  if (diffMs <= 0) return '已过期';
  const minutes = Math.ceil(diffMs / 60_000);
  if (minutes < 60) return `${minutes} 分钟后过期`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} 小时后过期`;
  const days = Math.floor(hours / 24);
  return `${days} 天后过期`;
}

function statusOf(invite: InviteInfo, now: number): InviteStatus {
  if (invite.revokedAt) return 'revoked';
  if (invite.remainingUses === 0) return 'exhausted';
  return Date.parse(invite.expiresAt) <= now ? 'expired' : 'active';
}

function inviteLink(code: string) {
  return `${location.origin}${location.pathname}#/register?invite=${encodeURIComponent(code)}`;
}

const USAGES_PAGE_SIZE = 20;

export function Invites() {
  const [items, setItems] = useState<InviteInfo[]>(),
    [seconds, setSeconds] = useState(INVITE_DEFAULT_EXPIRES_SECONDS),
    [uses, setUses] = useState('1'),
    [batchCount, setBatchCount] = useState('1'),
    [note, setNote] = useState(''),
    [minutes, setMinutes] = useState('30'),
    [open, setOpen] = useState<boolean>(),
    [filter, setFilter] = useState<StatusFilter>('all'),
    [query, setQuery] = useState(''),
    [createdBatch, setCreatedBatch] = useState<InviteInfo[]>([]),
    [revokeTarget, setRevokeTarget] = useState<InviteInfo>(),
    [deleteTarget, setDeleteTarget] = useState<InviteInfo>(),
    [cleanupOpen, setCleanupOpen] = useState(false),
    [usageTarget, setUsageTarget] = useState<InviteInfo>(),
    [usageData, setUsageData] = useState<InviteUsagesResponse>(),
    [usageLoading, setUsageLoading] = useState(false),
    [usageError, setUsageError] = useState(''),
    [usageOffset, setUsageOffset] = useState(0),
    [usageQuery, setUsageQuery] = useState(''),
    [usageDebouncedQuery, setUsageDebouncedQuery] = useState(''),
    [busy, setBusy] = useState(true),
    [error, setError] = useState(''),
    [notice, setNotice] = useState(''),
    [now, setNow] = useState(Date.now);

  useEffect(() => {
    void refresh();
    const timer = window.setInterval(() => setNow(Date.now()), 10_000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setUsageOffset(0);
      setUsageDebouncedQuery(usageQuery.trim());
    }, 250);
    return () => window.clearTimeout(timer);
  }, [usageQuery]);

  useEffect(() => {
    if (!usageTarget) return;
    let active = true;
    setUsageLoading(true);
    setUsageError('');
    api
      .inviteUsages(usageTarget.id, {
        limit: USAGES_PAGE_SIZE,
        offset: usageOffset,
        q: usageDebouncedQuery || undefined,
      })
      .then((res) => {
        if (active) setUsageData(res);
      })
      .catch((e) => {
        if (active) setUsageError(explain(e));
      })
      .finally(() => {
        if (active) setUsageLoading(false);
      });
    return () => {
      active = false;
    };
  }, [usageTarget, usageOffset, usageDebouncedQuery]);

  async function refresh() {
    setBusy(true);
    setError('');
    try {
      const [{ invites }, status] = await Promise.all([api.invites(), api.setupStatus()]);
      setOpen(status.publicRegistration);
      setItems(invites);
      setNow(Date.now());
    } catch (e) {
      setError(`邀请列表加载失败：${explain(e)}`);
    } finally {
      setBusy(false);
    }
  }

  async function toggleRegistration() {
    if (busy || open === undefined) return;
    setBusy(true);
    setError('');
    try {
      const { publicRegistration } = await api.setRegistration(!open);
      setOpen(publicRegistration);
      setNotice(publicRegistration ? '已开启公开注册' : '已关闭公开注册');
    } catch (e) {
      setError(explain(e));
    } finally {
      setBusy(false);
    }
  }

  async function createInvites() {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const duration = seconds || Number(minutes) * 60;
      const count = Number(batchCount);
      const maxUses = Number(uses);
      const trimmedNote = note.trim();
      const { invites: created } = await api.createInvite({
        expiresInSeconds: duration,
        maxUses,
        count,
        note: trimmedNote || null,
      });
      const fullCreated: InviteInfo[] = created.map((item) => ({
        ...item,
        usedAt: null,
        usedBy: null,
        usedByUsername: null,
        revokedAt: null,
      }));
      setItems((list) => [...fullCreated, ...(list ?? [])]);
      setCreatedBatch(fullCreated);
      setNote('');
      setNotice(
        fullCreated.length > 1
          ? `已生成 ${fullCreated.length} 张卡密，可一键复制分发`
          : '卡密已生成，点击卡密即可复制',
      );
      await refresh();
    } catch (e) {
      setError(explain(e));
      setBusy(false);
    }
  }

  async function confirmRevoke(invite: InviteInfo) {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const { invite: updated } = await api.revokeInvite(invite.id);
      setRevokeTarget(undefined);
      setItems((list) => list?.map((item) => (item.id === updated.id ? updated : item)));
      setCreatedBatch((batch) => batch.filter((item) => item.id !== updated.id));
      if (updated.revokedAt) {
        setNotice('卡密已吊销，现在可以彻底删除');
      } else {
        setError('卡密已被用完，无需吊销');
      }
      setNow(Date.now());
    } catch (e) {
      setError(explain(e));
    } finally {
      setBusy(false);
    }
  }

  async function confirmDelete(invite: InviteInfo) {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await api.deleteInvite(invite.id);
      setDeleteTarget(undefined);
      setItems((list) => list?.filter((item) => item.id !== invite.id));
      setCreatedBatch((batch) => batch.filter((item) => item.id !== invite.id));
      if (usageTarget?.id === invite.id) setUsageTarget(undefined);
      setNotice('卡密记录已删除');
    } catch (e) {
      setError(explain(e));
    } finally {
      setBusy(false);
    }
  }

  async function confirmCleanup(scope: CleanupInviteScope) {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const { deletedCount } = await api.cleanupInvites(scope);
      setCleanupOpen(false);
      setNotice(
        deletedCount > 0
          ? `已清理 ${deletedCount} 条${scope === 'revoked' ? '已吊销' : '已失效'}卡密`
          : '没有可清理的卡密',
      );
      await refresh();
    } catch (e) {
      setError(explain(e));
      setBusy(false);
    }
  }

  async function copy(value: string, label: string) {
    try {
      await navigator.clipboard.writeText(value);
      setNotice(`${label}已复制`);
    } catch {
      setNotice(`无法访问剪贴板，请选中${label}手动复制`);
    }
  }

  function openUsageDrawer(invite: InviteInfo) {
    setUsageData(undefined);
    setUsageError('');
    setUsageOffset(0);
    setUsageQuery('');
    setUsageDebouncedQuery('');
    setUsageTarget(invite);
  }

  const stats = useMemo(() => {
    const counts: Record<StatusFilter, number> = {
      all: 0,
      active: 0,
      exhausted: 0,
      expired: 0,
      revoked: 0,
    };
    if (!items) return counts;
    for (const item of items) {
      counts.all += 1;
      counts[statusOf(item, now)] += 1;
    }
    return counts;
  }, [items, now]);

  const inactiveCount = stats.revoked + stats.expired + stats.exhausted;

  const filteredItems = useMemo(() => {
    if (!items) return undefined;
    const kw = query.trim().toLowerCase();
    return items.filter((item) => {
      if (filter !== 'all' && statusOf(item, now) !== filter) return false;
      if (!kw) return true;
      return (
        item.code.toLowerCase().includes(kw) ||
        (item.note?.toLowerCase().includes(kw) ?? false) ||
        (item.usedByUsername?.toLowerCase().includes(kw) ?? false)
      );
    });
  }, [items, filter, query, now]);

  const alert = error && (
    <p role="alert" className="rounded-xl bg-destructive/10 p-3 text-sm text-destructive">
      {error}
    </p>
  );

  const filterTabs: Array<{ key: StatusFilter; label: string }> = [
    { key: 'all', label: '全部' },
    { key: 'active', label: '有效' },
    { key: 'exhausted', label: '已用完' },
    { key: 'expired', label: '已过期' },
    { key: 'revoked', label: '已吊销' },
  ];

  const usageTotalPages = usageData ? Math.max(1, Math.ceil(usageData.total / usageData.limit)) : 1;
  const usageCurrentPage = usageData ? Math.floor(usageData.offset / usageData.limit) + 1 : 1;

  return (
    <div className="grid min-w-0 max-w-5xl divide-y divide-border/75">
      {/* 公开注册开关 */}
      <div className="flex items-center justify-between gap-4 pb-6">
        <div>
          <Label htmlFor="public-registration" className="text-sm font-medium">
            公开注册
          </Label>
          <p className="mt-0.5 text-xs text-muted-foreground">
            开启后，访问站点的用户无需邀请卡密即可直接创建普通账号。
          </p>
        </div>
        <input
          id="public-registration"
          type="checkbox"
          role="switch"
          className="h-6 w-11 shrink-0 cursor-pointer appearance-none rounded-full bg-input p-0.5 transition-colors before:block before:size-5 before:rounded-full before:bg-white before:shadow-sm before:transition-transform checked:bg-primary checked:before:translate-x-5 focus-visible:outline-2 focus-visible:outline-primary disabled:opacity-50"
          checked={open ?? false}
          disabled={busy || open === undefined}
          onChange={() => void toggleRegistration()}
        />
      </div>

      {/* 发卡管理主区 */}
      <div className="min-w-0 space-y-5 pt-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="flex items-center gap-2 text-base font-semibold">
              <Ticket size={17} className="text-primary" />
              邀请卡密
            </h3>
            <p className="mt-0.5 text-xs text-muted-foreground">
              每次成功注册核销 1 次额度；有效卡密需先吊销后再彻底删除。
            </p>
          </div>
          <div className="flex items-center gap-2">
            {inactiveCount > 0 && (
              <Button
                variant="outline"
                className="h-8.5 min-h-0 rounded-full px-3 text-xs text-muted-foreground hover:text-destructive"
                disabled={busy}
                onClick={() => {
                  setError('');
                  setCleanupOpen(true);
                }}
              >
                <Trash2 size={13.5} />
                清理已失效 ({inactiveCount})
              </Button>
            )}
            <Button
              variant="ghost"
              className="size-8.5 min-h-0 min-w-0 rounded-full p-0 text-muted-foreground"
              aria-label="刷新卡密列表"
              disabled={busy}
              onClick={() => void refresh()}
            >
              <RefreshCw size={15} className={busy ? 'animate-spin' : undefined} />
            </Button>
          </div>
        </div>

        {/* 发卡表单 */}
        <form
          className="grid grid-cols-2 gap-3 rounded-2xl border border-border/80 bg-surface/40 p-4 sm:flex sm:flex-wrap sm:items-end"
          onSubmit={(event) => {
            event.preventDefault();
            void createInvites();
          }}
        >
          <div className="grid gap-1.5 sm:w-24">
            <Label htmlFor="invite-count" className="text-xs font-medium text-muted-foreground">
              生成数量
            </Label>
            <input
              id="invite-count"
              type="number"
              required
              min={1}
              max={INVITE_MAX_BATCH_COUNT}
              value={batchCount}
              disabled={busy}
              className="h-9.5 w-full rounded-xl border border-input bg-card px-3 text-sm tabular-nums transition-colors focus-visible:border-primary focus-visible:ring-2 focus-visible:ring-primary/15 focus-visible:outline-none disabled:opacity-55"
              onChange={(e) => setBatchCount(e.target.value)}
            />
          </div>
          <div className="grid gap-1.5 sm:w-24">
            <Label htmlFor="invite-uses" className="text-xs font-medium text-muted-foreground">
              单卡次数
            </Label>
            <input
              id="invite-uses"
              type="number"
              required
              min={1}
              max={INVITE_MAX_USES}
              value={uses}
              disabled={busy}
              className="h-9.5 w-full rounded-xl border border-input bg-card px-3 text-sm tabular-nums transition-colors focus-visible:border-primary focus-visible:ring-2 focus-visible:ring-primary/15 focus-visible:outline-none disabled:opacity-55"
              onChange={(e) => setUses(e.target.value)}
            />
          </div>
          <div className="col-span-2 grid gap-1.5 sm:w-32">
            <Label htmlFor="invite-duration" className="text-xs font-medium text-muted-foreground">
              有效期
            </Label>
            <select
              id="invite-duration"
              className="h-9.5 w-full rounded-xl border border-input bg-card px-3 text-sm transition-colors focus-visible:border-primary focus-visible:ring-2 focus-visible:ring-primary/15 focus-visible:outline-none disabled:opacity-55"
              value={seconds}
              disabled={busy}
              onChange={(e) => setSeconds(Number(e.target.value))}
            >
              <option value={3600}>1 小时</option>
              <option value={86400}>1 天</option>
              <option value={INVITE_DEFAULT_EXPIRES_SECONDS}>7 天</option>
              <option value={INVITE_MAX_EXPIRES_SECONDS}>30 天</option>
              <option value={0}>自定义</option>
            </select>
          </div>
          {seconds === 0 && (
            <div className="col-span-2 grid gap-1.5 sm:w-32">
              <Label htmlFor="invite-minutes" className="text-xs font-medium text-muted-foreground">
                有效分钟数
              </Label>
              <div className="flex items-center gap-1.5">
                <input
                  id="invite-minutes"
                  type="number"
                  required
                  min={1}
                  max={INVITE_MAX_EXPIRES_SECONDS / 60}
                  value={minutes}
                  disabled={busy}
                  className="h-9.5 w-full rounded-xl border border-input bg-card px-3 text-sm tabular-nums transition-colors focus-visible:border-primary focus-visible:ring-2 focus-visible:ring-primary/15 focus-visible:outline-none disabled:opacity-55"
                  onChange={(e) => setMinutes(e.target.value)}
                />
                <span className="shrink-0 text-xs text-muted-foreground">分</span>
              </div>
            </div>
          )}
          <div className="col-span-2 grid min-w-40 flex-1 gap-1.5">
            <Label htmlFor="invite-note" className="text-xs font-medium text-muted-foreground">
              备注（选填）
            </Label>
            <input
              id="invite-note"
              type="text"
              maxLength={INVITE_NOTE_MAX_LENGTH}
              placeholder="如：测试群批次、活动渠道"
              value={note}
              disabled={busy}
              className="h-9.5 w-full rounded-xl border border-input bg-card px-3 text-sm transition-colors focus-visible:border-primary focus-visible:ring-2 focus-visible:ring-primary/15 focus-visible:outline-none disabled:opacity-55"
              onChange={(e) => setNote(e.target.value)}
            />
          </div>
          <Button
            disabled={busy}
            type="submit"
            className="col-span-2 h-9.5 w-full rounded-full px-5 sm:w-auto"
          >
            {busy
              ? '处理中…'
              : Number(batchCount) > 1
                ? `生成 ${Math.min(INVITE_MAX_BATCH_COUNT, Number(batchCount))} 张卡密`
                : '生成卡密'}
          </Button>
        </form>

        {/* 本次发卡快捷复制面板 */}
        {createdBatch.length > 0 && (
          <div className="space-y-3 rounded-2xl border border-primary/25 bg-primary/5 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-sm font-medium text-foreground">
                本次新生成 <span className="tabular-nums text-primary">{createdBatch.length}</span>{' '}
                张卡密
                {createdBatch[0]?.note && (
                  <span className="ml-2 text-xs font-normal text-muted-foreground">
                    · {createdBatch[0].note}
                  </span>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  variant="outline"
                  className="h-8 min-h-0 rounded-full bg-card px-3 text-xs"
                  onClick={() =>
                    void copy(
                      createdBatch.map((i) => i.code).join('\n'),
                      createdBatch.length > 1 ? `全部 ${createdBatch.length} 张卡密` : '卡密',
                    )
                  }
                >
                  <Copy size={13} />
                  {createdBatch.length > 1 ? '复制全部卡密' : '复制卡密'}
                </Button>
                <Button
                  variant="outline"
                  className="h-8 min-h-0 rounded-full bg-card px-3 text-xs"
                  onClick={() =>
                    void copy(
                      createdBatch.map((i) => inviteLink(i.code)).join('\n'),
                      createdBatch.length > 1 ? `全部 ${createdBatch.length} 条链接` : '注册链接',
                    )
                  }
                >
                  <Link2 size={13} />
                  {createdBatch.length > 1 ? '复制全部链接' : '复制链接'}
                </Button>
                <Button
                  variant="ghost"
                  className="size-8 min-h-0 min-w-0 rounded-full p-0 text-muted-foreground"
                  aria-label="关闭发卡结果"
                  onClick={() => setCreatedBatch([])}
                >
                  <X size={14} />
                </Button>
              </div>
            </div>
            <div className="grid max-h-40 gap-1.5 overflow-y-auto sm:grid-cols-2">
              {createdBatch.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  title="点击复制卡密"
                  className="flex items-center justify-between gap-2 rounded-xl border border-border/70 bg-card px-3 py-1.5 text-left font-mono text-xs transition-colors hover:border-primary/50 hover:bg-surface/60"
                  onClick={() => void copy(item.code, '卡密')}
                >
                  <span className="truncate">{item.code}</span>
                  <Copy size={12} className="shrink-0 text-muted-foreground" />
                </button>
              ))}
            </div>
          </div>
        )}

        {!revokeTarget && !deleteTarget && !cleanupOpen && alert}

        {/* 状态筛选与搜索 */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-1.5" role="tablist" aria-label="卡密状态筛选">
            {filterTabs.map(({ key, label }) => {
              const active = filter === key;
              return (
                <button
                  key={key}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  className={cn(
                    'inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-xs font-medium transition-colors',
                    active
                      ? 'bg-primary text-primary-foreground'
                      : 'bg-muted/70 text-muted-foreground hover:bg-muted hover:text-foreground',
                  )}
                  onClick={() => setFilter(key)}
                >
                  <span>{label}</span>
                  <span
                    className={cn(
                      'tabular-nums text-[11px]',
                      active ? 'text-primary-foreground/85' : 'text-muted-foreground/80',
                    )}
                  >
                    {stats[key]}
                  </span>
                </button>
              );
            })}
          </div>
          <div className="relative w-full sm:w-56">
            <Search
              size={14}
              className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-muted-foreground"
            />
            <input
              type="text"
              value={query}
              placeholder="搜索卡密、备注或使用者"
              aria-label="搜索卡密"
              className="h-8.5 w-full rounded-full border border-input bg-card pr-8 pl-8 text-xs transition-colors focus-visible:border-primary focus-visible:ring-2 focus-visible:ring-primary/15 focus-visible:outline-none"
              onChange={(e) => setQuery(e.target.value)}
            />
            {query && (
              <button
                type="button"
                aria-label="清空搜索"
                className="absolute top-1/2 right-2.5 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                onClick={() => setQuery('')}
              >
                <X size={13} />
              </button>
            )}
          </div>
        </div>

        {/* 加载骨架 */}
        {items === undefined && !error && (
          <div aria-label="正在加载邀请卡密" className="space-y-2.5">
            {Array.from({ length: 3 }, (_, index) => (
              <Skeleton key={index} className="h-14 rounded-xl" />
            ))}
          </div>
        )}

        {/* 空状态 */}
        {filteredItems && filteredItems.length === 0 && (
          <p className="rounded-2xl border border-dashed border-border/80 py-10 text-center text-sm text-muted-foreground">
            {items && items.length > 0 ? '没有符合筛选条件的卡密' : '暂无邀请卡密，点击上方按钮即可生成'}
          </p>
        )}

        {/* 卡密列表：移动端紧凑卡片 + 桌面端发卡表格 */}
        {filteredItems && filteredItems.length > 0 && (
          <>
            {/* 移动端视图 */}
            <ul className="divide-y divide-border/70 border-y border-border/80 md:hidden">
              {filteredItems.map((item) => {
                const status = statusOf(item, now);
                const meta = STATUS_META[status];
                const isActive = status === 'active';
                const ratio = Math.min(100, Math.round((item.usedCount / item.maxUses) * 100));
                return (
                  <li key={item.id} data-invite-id={item.id} className="space-y-2.5 py-3.5">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0 space-y-1">
                        <button
                          type="button"
                          title="点击复制卡密"
                          className={cn(
                            'inline-flex max-w-full items-center gap-1.5 rounded-lg bg-muted px-2 py-1 font-mono text-xs transition-colors hover:bg-muted/80',
                            status === 'revoked'
                              ? 'text-muted-foreground line-through opacity-70'
                              : !isActive
                                ? 'text-muted-foreground'
                                : 'text-foreground',
                          )}
                          onClick={() => void copy(item.code, '卡密')}
                        >
                          <span className="truncate">{item.code}</span>
                          <Copy size={11.5} className="shrink-0 opacity-65" />
                        </button>
                        {item.note && (
                          <p className="truncate text-xs text-muted-foreground">{item.note}</p>
                        )}
                      </div>
                      <span
                        className={cn(
                          'shrink-0 rounded-full px-2.5 py-0.5 text-xs font-medium',
                          meta.badge,
                        )}
                      >
                        {meta.label}
                      </span>
                    </div>

                    {/* 核销进度 */}
                    <div className="flex items-center gap-2.5">
                      <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-muted">
                        <div
                          className={cn(
                            'h-full rounded-full transition-all',
                            status === 'revoked'
                              ? 'bg-destructive/50'
                              : status === 'exhausted'
                                ? 'bg-foreground/45'
                                : 'bg-primary',
                          )}
                          style={{ width: `${ratio}%` }}
                        />
                      </div>
                      <span className="shrink-0 text-xs font-medium tabular-nums text-foreground/85">
                        {item.usedCount} / {item.maxUses}
                      </span>
                    </div>

                    {/* 使用时间与有效期摘要 */}
                    <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-xs text-muted-foreground">
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                        {item.usedCount === 0 ? (
                          <span>未使用</span>
                        ) : item.maxUses === 1 ? (
                          <span>
                            使用于 {formatShortTime(item.usedAt!)}
                            {item.usedByUsername ? ` · @${item.usedByUsername}` : ' · 已删除账号'}
                          </span>
                        ) : (
                          <>
                            <span>最近 {formatShortTime(item.usedAt!)}</span>
                            <button
                              type="button"
                              className="inline-flex items-center gap-1 font-medium text-primary hover:underline"
                              onClick={() => openUsageDrawer(item)}
                            >
                              <History size={12} />
                              核销记录 ({item.usedCount})
                            </button>
                          </>
                        )}
                      </div>
                      <span>
                        {status === 'revoked'
                          ? `吊销于 ${formatShortTime(item.revokedAt!)}`
                          : isActive
                            ? formatRemaining(item.expiresAt, now)
                            : status === 'expired'
                              ? `过期于 ${formatShortTime(item.expiresAt)}`
                              : `创建于 ${formatShortTime(item.createdAt)}`}
                      </span>
                    </div>

                    {/* 操作按钮 */}
                    <div className="flex flex-wrap gap-2 pt-0.5">
                      {isActive && (
                        <Button
                          variant="outline"
                          className="h-8 min-h-0 rounded-full px-3 text-xs"
                          onClick={() => void copy(inviteLink(item.code), '注册链接')}
                        >
                          <Link2 size={13} />
                          复制链接
                        </Button>
                      )}
                      {item.usedCount > 0 && (
                        <Button
                          variant="outline"
                          className="h-8 min-h-0 rounded-full px-3 text-xs"
                          onClick={() => openUsageDrawer(item)}
                        >
                          <History size={13} />
                          记录 ({item.usedCount})
                        </Button>
                      )}
                      {isActive ? (
                        <Button
                          variant="ghost"
                          className="h-8 min-h-0 rounded-full px-3 text-xs text-destructive hover:bg-destructive/10"
                          disabled={busy}
                          onClick={() => {
                            setError('');
                            setRevokeTarget(item);
                          }}
                        >
                          <Ban size={13} />
                          吊销
                        </Button>
                      ) : (
                        <Button
                          variant="ghost"
                          className="h-8 min-h-0 rounded-full px-3 text-xs text-destructive hover:bg-destructive/10"
                          disabled={busy}
                          onClick={() => {
                            setError('');
                            setDeleteTarget(item);
                          }}
                        >
                          <Trash2 size={13} />
                          删除
                        </Button>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>

            {/* 桌面端发卡表格 */}
            <div className="hidden overflow-x-auto border-y border-border/80 md:block">
              <table className="w-full min-w-[46rem] text-left text-sm text-foreground">
                <thead className="border-b border-border/75 text-xs text-muted-foreground">
                  <tr className="whitespace-nowrap">
                    <th className="py-2.5 pr-3 font-medium">卡密 / 备注</th>
                    <th className="px-3 py-2.5 font-medium">状态</th>
                    <th className="px-3 py-2.5 font-medium">核销进度</th>
                    <th className="px-3 py-2.5 font-medium">使用时间 / 有效期</th>
                    <th className="py-2.5 pl-3 text-right font-medium">操作</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border/60">
                  {filteredItems.map((item) => {
                    const status = statusOf(item, now);
                    const meta = STATUS_META[status];
                    const isActive = status === 'active';
                    const ratio = Math.min(100, Math.round((item.usedCount / item.maxUses) * 100));
                    return (
                      <tr
                        key={item.id}
                        data-invite-id={item.id}
                        className="align-middle transition-colors hover:bg-surface/65"
                      >
                        <td className="max-w-[18rem] py-3 pr-3">
                          <div className="grid justify-items-start gap-1">
                            <button
                              type="button"
                              title="点击复制卡密"
                              className={cn(
                                'group inline-flex max-w-full items-center gap-1.5 rounded-lg bg-muted/90 px-2.5 py-1 font-mono text-xs transition-colors hover:bg-muted',
                                status === 'revoked'
                                  ? 'text-muted-foreground line-through opacity-70'
                                  : !isActive
                                    ? 'text-muted-foreground'
                                    : 'text-foreground',
                              )}
                              onClick={() => void copy(item.code, '卡密')}
                            >
                              <span className="truncate">{item.code}</span>
                              <Copy
                                size={12}
                                className="shrink-0 text-muted-foreground opacity-55 transition-opacity group-hover:opacity-100"
                              />
                            </button>
                            {item.note && (
                              <span
                                className="max-w-full truncate text-xs text-muted-foreground"
                                title={item.note}
                              >
                                {item.note}
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="px-3 py-3 whitespace-nowrap">
                          <span
                            className={cn(
                              'inline-flex rounded-full px-2.5 py-0.5 text-xs font-medium',
                              meta.badge,
                            )}
                          >
                            {meta.label}
                          </span>
                        </td>
                        <td className="px-3 py-3 whitespace-nowrap">
                          <div className="grid w-28 gap-1.5">
                            <div className="flex items-baseline justify-between text-xs tabular-nums">
                              <span className="font-medium text-foreground">
                                {item.usedCount} / {item.maxUses}
                              </span>
                              <span className="text-[11px] text-muted-foreground">
                                剩 {item.remainingUses}
                              </span>
                            </div>
                            <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
                              <div
                                className={cn(
                                  'h-full rounded-full transition-all',
                                  status === 'revoked'
                                    ? 'bg-destructive/50'
                                    : status === 'exhausted'
                                      ? 'bg-foreground/45'
                                      : 'bg-primary',
                                )}
                                style={{ width: `${ratio}%` }}
                              />
                            </div>
                          </div>
                        </td>
                        <td className="px-3 py-3">
                          <div className="grid gap-0.5 text-xs">
                            {item.usedCount === 0 ? (
                              <span className="text-muted-foreground">未使用</span>
                            ) : item.maxUses === 1 ? (
                              <span
                                className="text-foreground"
                                title={item.usedAt ? `使用于 ${formatDateTime(item.usedAt)}` : undefined}
                              >
                                使用于 {formatShortTime(item.usedAt!)}
                                <span className="ml-1.5 text-muted-foreground">
                                  {item.usedByUsername ? `@${item.usedByUsername}` : '已删除账号'}
                                </span>
                              </span>
                            ) : (
                              <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                                <span
                                  className="text-foreground"
                                  title={
                                    item.usedAt ? `最近使用于 ${formatDateTime(item.usedAt)}` : undefined
                                  }
                                >
                                  最近 {formatShortTime(item.usedAt!)}
                                </span>
                                <button
                                  type="button"
                                  className="inline-flex items-center gap-1 font-medium text-primary hover:underline"
                                  onClick={() => openUsageDrawer(item)}
                                >
                                  <History size={12} />
                                  核销记录 ({item.usedCount})
                                </button>
                              </div>
                            )}
                            <span
                              className="text-[11.5px] text-muted-foreground"
                              title={`创建于 ${formatDateTime(item.createdAt)} · 过期时间 ${formatDateTime(item.expiresAt)}`}
                            >
                              {status === 'revoked'
                                ? `吊销于 ${formatShortTime(item.revokedAt!)}`
                                : isActive
                                  ? `${formatRemaining(item.expiresAt, now)} · 过期 ${formatShortTime(item.expiresAt)}`
                                  : status === 'expired'
                                    ? `过期于 ${formatShortTime(item.expiresAt)}`
                                    : `创建于 ${formatShortTime(item.createdAt)}`}
                            </span>
                          </div>
                        </td>
                        <td className="py-3 pl-3 text-right whitespace-nowrap">
                          <div className="inline-flex items-center justify-end gap-1">
                            {isActive && (
                              <Button
                                variant="ghost"
                                className="h-8 min-h-0 rounded-full px-2.5 text-xs text-muted-foreground hover:text-foreground"
                                title="复制注册链接"
                                onClick={() => void copy(inviteLink(item.code), '注册链接')}
                              >
                                <Link2 size={14} />
                                链接
                              </Button>
                            )}
                            {item.usedCount > 0 && item.maxUses === 1 && (
                              <Button
                                variant="ghost"
                                className="h-8 min-h-0 rounded-full px-2.5 text-xs text-muted-foreground hover:text-foreground"
                                title="查看核销明细"
                                onClick={() => openUsageDrawer(item)}
                              >
                                <History size={14} />
                                明细
                              </Button>
                            )}
                            {isActive ? (
                              <Button
                                variant="ghost"
                                className="h-8 min-h-0 rounded-full px-2.5 text-xs text-destructive hover:bg-destructive/10"
                                disabled={busy}
                                onClick={() => {
                                  setError('');
                                  setRevokeTarget(item);
                                }}
                              >
                                吊销
                              </Button>
                            ) : (
                              <Button
                                variant="ghost"
                                className="h-8 min-h-0 rounded-full px-2.5 text-xs text-destructive hover:bg-destructive/10"
                                disabled={busy}
                                onClick={() => {
                                  setError('');
                                  setDeleteTarget(item);
                                }}
                              >
                                <Trash2 size={13.5} />
                                删除
                              </Button>
                            )}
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

        {/* 吊销确认 */}
        <Sheet
          open={!!revokeTarget}
          onOpenChange={(next) => {
            if (!next && !busy) {
              setRevokeTarget(undefined);
              setError('');
            }
          }}
        >
          <SheetContent>
            <SheetTitle>吊销卡密？</SheetTitle>
            <SheetDescription>
              吊销后，卡密「{revokeTarget?.code}」及对应注册链接将立即失效，后续可在列表中彻底删除该记录。
            </SheetDescription>
            {alert}
            <div className="grid grid-cols-2 gap-3">
              <SheetClose asChild>
                <Button variant="outline" disabled={busy}>
                  取消
                </Button>
              </SheetClose>
              <Button
                variant="destructive"
                disabled={busy}
                onClick={() => revokeTarget && void confirmRevoke(revokeTarget)}
              >
                {busy ? '处理中…' : '确认吊销'}
              </Button>
            </div>
          </SheetContent>
        </Sheet>

        {/* 单条删除确认 */}
        <Sheet
          open={!!deleteTarget}
          onOpenChange={(next) => {
            if (!next && !busy) {
              setDeleteTarget(undefined);
              setError('');
            }
          }}
        >
          <SheetContent>
            <SheetTitle>删除卡密记录？</SheetTitle>
            <SheetDescription>
              将永久删除卡密「{deleteTarget?.code}」及其核销流水。已通过该卡密注册的账号不受影响。
            </SheetDescription>
            {alert}
            <div className="grid grid-cols-2 gap-3">
              <SheetClose asChild>
                <Button variant="outline" disabled={busy}>
                  取消
                </Button>
              </SheetClose>
              <Button
                variant="destructive"
                disabled={busy}
                onClick={() => deleteTarget && void confirmDelete(deleteTarget)}
              >
                {busy ? '处理中…' : '永久删除'}
              </Button>
            </div>
          </SheetContent>
        </Sheet>

        {/* 批量清理确认 */}
        <Sheet
          open={cleanupOpen}
          onOpenChange={(next) => {
            if (!next && !busy) {
              setCleanupOpen(false);
              setError('');
            }
          }}
        >
          <SheetContent>
            <SheetTitle>清理已失效卡密</SheetTitle>
            <SheetDescription>
              仅清理终态卡密及其核销流水，有效中的卡密和已注册账号均不受影响。
            </SheetDescription>
            {alert}
            <div className="grid gap-2.5">
              {stats.revoked > 0 && (
                <Button
                  variant="outline"
                  disabled={busy}
                  className="justify-between"
                  onClick={() => void confirmCleanup('revoked')}
                >
                  <span>仅删除已吊销卡密</span>
                  <span className="tabular-nums text-muted-foreground">{stats.revoked} 条</span>
                </Button>
              )}
              <Button
                variant="destructive"
                disabled={busy || inactiveCount === 0}
                className="justify-between"
                onClick={() => void confirmCleanup('inactive')}
              >
                <span>删除全部已失效（已吊销 / 已过期 / 已用完）</span>
                <span className="tabular-nums">{inactiveCount} 条</span>
              </Button>
              <SheetClose asChild>
                <Button variant="ghost" disabled={busy}>
                  取消
                </Button>
              </SheetClose>
            </div>
          </SheetContent>
        </Sheet>

        {/* 高频核销明细分页弹窗 */}
        <Sheet
          open={!!usageTarget}
          onOpenChange={(next) => {
            if (!next) setUsageTarget(undefined);
          }}
        >
          <SheetContent className="sm:w-[min(36rem,92%)]">
            <SheetTitle>核销记录</SheetTitle>
            <SheetDescription className="sr-only">
              查看该邀请卡密的逐次核销时间与注册账号明细
            </SheetDescription>
            {usageTarget && (
              <div className="space-y-4">
                <div className="space-y-2 rounded-2xl border border-border/80 bg-surface/50 p-3.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <button
                      type="button"
                      title="点击复制卡密"
                      className="inline-flex items-center gap-1.5 rounded-lg bg-card px-2.5 py-1 font-mono text-xs hover:bg-muted"
                      onClick={() => void copy(usageTarget.code, '卡密')}
                    >
                      <span>{usageTarget.code}</span>
                      <Copy size={12} className="text-muted-foreground" />
                    </button>
                    <span className="text-xs font-medium tabular-nums">
                      已核销 {usageTarget.usedCount} / {usageTarget.maxUses} 次
                    </span>
                  </div>
                  {usageTarget.note && (
                    <p className="text-xs text-muted-foreground">备注：{usageTarget.note}</p>
                  )}
                  <div className="grid grid-cols-2 gap-2 pt-1 text-xs text-muted-foreground">
                    <div>
                      首次使用：
                      <span className="text-foreground">
                        {usageData?.firstUsedAt ? formatDateTime(usageData.firstUsedAt) : '—'}
                      </span>
                    </div>
                    <div>
                      最近使用：
                      <span className="text-foreground">
                        {usageData?.lastUsedAt ? formatDateTime(usageData.lastUsedAt) : '—'}
                      </span>
                    </div>
                  </div>
                </div>

                {/* 用户名筛选 */}
                <div className="relative">
                  <Search
                    size={14}
                    className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-muted-foreground"
                  />
                  <input
                    type="text"
                    value={usageQuery}
                    placeholder="按用户名或昵称搜索核销记录"
                    aria-label="按用户名或昵称搜索核销记录"
                    className="h-9 w-full rounded-xl border border-input bg-card pr-8 pl-8 text-xs transition-colors focus-visible:border-primary focus-visible:ring-2 focus-visible:ring-primary/15 focus-visible:outline-none"
                    onChange={(e) => setUsageQuery(e.target.value)}
                  />
                  {usageQuery && (
                    <button
                      type="button"
                      aria-label="清空核销搜索"
                      className="absolute top-1/2 right-2.5 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                      onClick={() => setUsageQuery('')}
                    >
                      <X size={13} />
                    </button>
                  )}
                </div>

                {usageError && (
                  <p role="alert" className="rounded-xl bg-destructive/10 p-3 text-xs text-destructive">
                    {usageError}
                  </p>
                )}

                {usageLoading && !usageData && (
                  <div className="space-y-2">
                    {Array.from({ length: 4 }, (_, index) => (
                      <Skeleton key={index} className="h-10 rounded-xl" />
                    ))}
                  </div>
                )}

                {usageData && usageData.usages.length === 0 && (
                  <p className="py-8 text-center text-xs text-muted-foreground">
                    {usageDebouncedQuery ? '没有匹配的核销记录' : '暂无核销流水'}
                  </p>
                )}

                {usageData && usageData.usages.length > 0 && (
                  <>
                    <ul className="max-h-72 divide-y divide-border/65 overflow-y-auto rounded-xl border border-border/75">
                      {usageData.usages.map((row) => (
                        <li
                          key={row.id}
                          className="flex items-center justify-between gap-3 px-3.5 py-2.5 text-xs"
                        >
                          <div className="flex min-w-0 items-center gap-2.5">
                            <span className="shrink-0 rounded-md bg-muted px-1.5 py-0.5 font-mono text-[11px] tabular-nums text-muted-foreground">
                              #{row.seq}
                            </span>
                            <div className="min-w-0 truncate">
                              {row.username ? (
                                <>
                                  <span className="font-medium text-foreground">
                                    {row.displayName?.trim() || row.username}
                                  </span>
                                  {row.displayName?.trim() && (
                                    <span className="ml-1.5 text-muted-foreground">
                                      @{row.username}
                                    </span>
                                  )}
                                </>
                              ) : (
                                <span className="text-muted-foreground">已删除账号</span>
                              )}
                            </div>
                          </div>
                          <span className="shrink-0 tabular-nums text-muted-foreground">
                            {formatDateTime(row.usedAt)}
                          </span>
                        </li>
                      ))}
                    </ul>

                    <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
                      <span className="tabular-nums">
                        第 {usageCurrentPage} / {usageTotalPages} 页 · 共 {usageData.total} 条
                      </span>
                      <div className="flex items-center gap-1.5">
                        <Button
                          variant="outline"
                          className="h-8 min-h-0 rounded-full px-2.5 text-xs"
                          disabled={usageLoading || usageOffset === 0}
                          onClick={() =>
                            setUsageOffset((prev) => Math.max(0, prev - USAGES_PAGE_SIZE))
                          }
                        >
                          <ChevronLeft size={14} />
                          上一页
                        </Button>
                        <Button
                          variant="outline"
                          className="h-8 min-h-0 rounded-full px-2.5 text-xs"
                          disabled={
                            usageLoading || usageOffset + usageData.limit >= usageData.total
                          }
                          onClick={() => setUsageOffset((prev) => prev + USAGES_PAGE_SIZE)}
                        >
                          下一页
                          <ChevronRight size={14} />
                        </Button>
                      </div>
                    </div>
                  </>
                )}
              </div>
            )}
          </SheetContent>
        </Sheet>

        <Toast message={notice} onClose={() => setNotice('')} />
      </div>
    </div>
  );
}
