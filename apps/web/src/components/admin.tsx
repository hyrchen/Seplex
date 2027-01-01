import { useEffect, useState } from 'react';
import type { AdminFileScope, AdminFileStatus } from '@seplex/shared';
import {
  ChevronLeft,
  ChevronRight,
  CircleAlert,
  Database,
  FolderOpen,
  HardDrive,
  MessagesSquare,
  MonitorSmartphone,
  Paperclip,
  RefreshCw,
  Ticket,
  Users,
} from 'lucide-react';
import { api } from '@/lib/device';
import { explain, formatDateTime } from '@/lib/account';
import { Button } from './ui/button';
import { Card } from './ui/card';
import { Skeleton } from './ui/skeleton';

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
          hint: `管理员 ${data.counts.admins} 人`,
          Icon: Users,
        },
        {
          label: '群聊',
          value: data.counts.groups,
          hint: `已注册设备 ${data.counts.devices} 台`,
          Icon: MessagesSquare,
        },
        {
          label: '消息总数',
          value: data.counts.messages.private + data.counts.messages.group,
          hint: `私聊 ${data.counts.messages.private}，群聊 ${data.counts.messages.group}，有效 ${data.counts.messages.active}`,
          Icon: MonitorSmartphone,
        },
        {
          label: '有效邀请',
          value: data.counts.invitesActive,
          hint: data.system.publicRegistration ? '公开注册已开启' : '当前为邀请注册模式',
          Icon: Ticket,
        },
        {
          label: '附件记录',
          value: data.counts.attachments,
          hint: `磁盘文件 ${data.storage.blobFiles} 个`,
          Icon: Paperclip,
        },
        {
          label: '存储占用',
          value: formatBytes(data.storage.totalBytes),
          hint: `其中附件 ${formatBytes(data.storage.blobsBytes)}`,
          Icon: HardDrive,
        },
      ]
    : [];

  return (
    <div className="grid min-w-0 gap-5">
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
          {!data && (
            <Button variant="link" onClick={onRefresh}>
              重试
            </Button>
          )}
        </p>
      )}
      {!data && !error && (
        <>
          <div className="grid grid-cols-2 gap-px overflow-hidden rounded-2xl border border-border/80 bg-border lg:grid-cols-3">
            {Array.from({ length: 6 }, (_, index) => (
              <Skeleton key={index} className="h-28 rounded-none" />
            ))}
          </div>
          <Skeleton className="h-80 rounded-2xl" />
        </>
      )}
      {data && (
        <>
          <div className="grid grid-cols-2 gap-px overflow-hidden rounded-2xl border border-border/80 bg-border lg:grid-cols-3">
            {metrics.map(({ label, value, hint, Icon }) => (
              <div key={label} className="min-w-0 bg-card p-5">
                <p className="flex items-center gap-2 text-[13px] text-muted-foreground">
                  <Icon size={15} />
                  {label}
                </p>
                <p className="mt-2 text-3xl font-semibold tabular-nums tracking-tight">{value}</p>
                <p className="mt-1.5 text-xs leading-5 text-muted-foreground" title={hint}>
                  {hint}
                </p>
              </div>
            ))}
          </div>
          <Card className="p-5">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0">
                <h3 className="font-semibold">系统与存储</h3>
                <p className="mt-1 text-sm text-muted-foreground">
                  {data.system.title}，最近更新 {formatDateTime(data.generatedAt)}
                </p>
              </div>
              <Button variant="outline" className="px-3" onClick={onShowFiles}>
                查看文件列表
              </Button>
            </div>
            <dl className="mt-5 grid grid-cols-2 gap-x-6 gap-y-4 border-b border-border/70 pb-5 sm:grid-cols-4">
              <div>
                <dt className="text-xs text-muted-foreground">加密附件</dt>
                <dd className="mt-1 text-lg font-semibold tabular-nums">
                  {formatBytes(data.storage.blobsBytes)}
                </dd>
                <dd className="text-xs text-muted-foreground">{data.storage.blobFiles} 个文件</dd>
              </div>
              <div>
                <dt className="text-xs text-muted-foreground">数据库</dt>
                <dd className="mt-1 text-lg font-semibold tabular-nums">
                  {formatBytes(
                    data.storage.systemFiles.find((file) => file.key === 'database')?.size ?? 0,
                  )}
                </dd>
                <dd className="text-xs text-muted-foreground">seplex.db</dd>
              </div>
              <div>
                <dt className="text-xs text-muted-foreground">附件记录 / 磁盘文件</dt>
                <dd className="mt-1 text-lg font-semibold tabular-nums">
                  {data.storage.attachmentCount} / {data.storage.blobFiles}
                </dd>
                <dd className="text-xs text-muted-foreground">数据库记录与实际文件</dd>
              </div>
              <div>
                <dt className="text-xs text-muted-foreground">磁盘合计</dt>
                <dd className="mt-1 text-lg font-semibold tabular-nums">
                  {formatBytes(data.storage.totalBytes)}
                </dd>
                <dd className="text-xs text-muted-foreground">数据库与附件目录</dd>
              </div>
            </dl>
            <div className="mt-4 overflow-x-auto rounded-xl border border-border/80">
              <table className="w-full min-w-[28rem] text-left text-sm">
                <thead className="bg-muted/60 text-xs text-muted-foreground">
                  <tr>
                    <th className="px-3 py-2 font-medium">服务器数据文件</th>
                    <th className="px-3 py-2 font-medium">状态</th>
                    <th className="px-3 py-2 text-right font-medium">大小</th>
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {data.storage.systemFiles.map((file) => (
                    <tr key={file.key} className="transition-colors hover:bg-muted/30">
                      <td className="px-3 py-2.5">
                        <span className="inline-flex items-center gap-2">
                          <Database size={15} className="text-muted-foreground" />
                          <code>{file.name}</code>
                        </span>
                      </td>
                      <td className="px-3 py-2.5 text-xs text-muted-foreground">
                        {file.exists ? '已创建' : '未创建'}
                      </td>
                      <td className="px-3 py-2.5 text-right tabular-nums">
                        {formatBytes(file.size)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {data.storage.missingFiles > 0 || data.storage.orphanFiles > 0 ? (
              <p className="mt-3 flex items-start gap-2 text-xs leading-5 text-muted-foreground">
                <CircleAlert size={15} className="mt-0.5 shrink-0 text-destructive" />
                发现 {data.storage.missingFiles} 个缺失附件、{data.storage.orphanFiles}{' '}
                个未登记文件，可在服务器文件列表中核查。
              </p>
            ) : (
              <p className="mt-3 flex items-center gap-2 text-xs text-muted-foreground">
                <FolderOpen size={15} />
                附件记录与磁盘文件一致
              </p>
            )}
          </Card>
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
    <Card className="min-w-0">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b px-5 py-3">
        <p className="text-sm text-muted-foreground">附件以加密形式保存，仅列出文件信息。</p>
        <Button
          variant="ghost"
          className="px-2"
          aria-label="刷新文件列表"
          disabled={loading}
          onClick={() => setReload((n) => n + 1)}
        >
          <RefreshCw className={loading ? 'animate-spin' : undefined} />
        </Button>
      </div>
      <div className="grid gap-4 p-5">
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
            <Button variant="link" onClick={() => setReload((n) => n + 1)}>
              重试
            </Button>
          </p>
        )}
        {!data && !error && (
          <>
            <div className="overflow-hidden rounded-xl border">
              <Skeleton className="h-10 rounded-none" />
              {Array.from({ length: 5 }, (_, index) => (
                <Skeleton key={index} className="h-14 rounded-none border-t" />
              ))}
            </div>
            <Skeleton className="h-9 w-48" />
          </>
        )}
        {data && data.files.length === 0 && (
          <p role="status" className="py-8 text-center text-sm text-muted-foreground">
            服务器暂时没有附件文件
          </p>
        )}
        {data && data.files.length > 0 && (
          <div className="overflow-x-auto rounded-xl border border-border/80">
            <table className="w-full min-w-[46rem] text-left text-sm">
              <thead className="bg-muted/60 text-xs text-muted-foreground">
                <tr>
                  <th className="px-3 py-2 font-medium">文件 ID</th>
                  <th className="px-3 py-2 font-medium">类型</th>
                  <th className="px-3 py-2 font-medium">上传者</th>
                  <th className="px-3 py-2 text-right font-medium">大小</th>
                  <th className="px-3 py-2 font-medium">创建时间</th>
                  <th className="px-3 py-2 font-medium">状态</th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {data.files.map((file) => (
                  <tr key={file.id} className="align-middle transition-colors hover:bg-muted/30">
                    <td className="max-w-[12rem] px-3 py-3">
                      <code className="text-xs" title={file.id}>
                        {file.id.length > 14 ? `${file.id.slice(0, 12)}…` : file.id}
                      </code>
                    </td>
                    <td className="px-3 py-3">
                      <div className="grid justify-items-start gap-1">
                        <span>{scopeLabel[file.scope]}</span>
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
                      className="max-w-[9rem] truncate px-3 py-3"
                      title={file.ownerName ?? undefined}
                    >
                      {file.ownerName ?? '—'}
                    </td>
                    <td className="px-3 py-3 text-right tabular-nums">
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
                    <td className="px-3 py-3 text-xs text-muted-foreground">
                      {formatDateTime(file.createdAt)}
                    </td>
                    <td className="px-3 py-3">
                      <span
                        className={
                          file.status === 'missing' ? 'font-medium text-destructive' : undefined
                        }
                      >
                        {statusLabel[file.status]}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {data && (
          <div className="flex flex-wrap items-center justify-between gap-3 border-t pt-4 text-sm text-muted-foreground">
            <span>
              共 {data.total} 个文件
              {data.total > 0
                ? `，当前第 ${data.offset + 1}–${Math.min(data.offset + data.files.length, data.total)} 个`
                : ''}
            </span>
            <div className="flex gap-2">
              <Button
                variant="outline"
                className="px-3"
                disabled={loading || offset === 0}
                onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}
              >
                <ChevronLeft />
                上一页
              </Button>
              <Button
                variant="outline"
                className="px-3"
                disabled={loading || offset + PAGE_SIZE >= data.total}
                onClick={() => setOffset(offset + PAGE_SIZE)}
              >
                下一页
                <ChevronRight />
              </Button>
            </div>
          </div>
        )}
      </div>
    </Card>
  );
}
