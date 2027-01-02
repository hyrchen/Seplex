import { useEffect, useState } from 'react';
import { AlertTriangle, Check, Copy, MonitorSmartphone, ShieldCheck } from 'lucide-react';
import { createSas } from '@/core/olm';
import { api } from '@/lib/device';
import { explain } from '@/lib/account';
import {
  clearVerifiedDevice,
  getVerifiedDeviceRecord,
  setVerifiedDevice,
  useLocalRoomMeta,
} from '@/lib/chat-prefs';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import type { Hub, Person, Signal } from './model';
import { Panel } from './Panel';

function CopyButton({ value, label }: { value: string; label: string }) {
  const [copied, setCopied] = useState(false);
  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // 剪贴板不可用时用户仍可手动选中复制
    }
  }
  return (
    <Button
      type="button"
      variant="ghost"
      aria-label={label}
      className="h-7 min-h-0 min-w-0 shrink-0 gap-1 rounded-lg px-2 text-xs text-primary"
      onClick={() => void copy()}
    >
      {copied ? <Check size={13} /> : <Copy size={13} />}
      {copied ? '已复制' : '复制'}
    </Button>
  );
}

export function Verify({
  hub,
  id,
  name,
  close,
}: {
  hub: Hub;
  id: string;
  name: string;
  close: () => void;
}) {
  const [person, set] = useState<Person>(),
    [selectedDevice, setSelectedDevice] = useState<{ id: string; identityKey: string } | null>(null),
    [error, fail] = useState('');
  useLocalRoomMeta();

  useEffect(() => {
    let live = true;
    api
      .users()
      .then(({ users }) => {
        if (live) set(users.find((u) => u.id === id));
      })
      .catch((e) => {
        if (live) fail(explain(e));
      });
    const changed = (e: Signal) => {
      if (e.type === 'device.key_changed' && e.data.userId === id) close();
    };
    hub.listeners.add(changed);
    return () => {
      live = false;
      hub.listeners.delete(changed);
    };
  }, [id, hub]);

  return (
    <Panel
      title={`核验设备安全码 · ${name}`}
      close={close}
      hint="请通过当面或可信独立渠道逐项核对，如安全码不一致请暂停发送敏感信息。"
    >
      <div className="rounded-2xl border border-primary/20 bg-accent/55 p-3.5">
        <div className="flex items-center justify-between gap-2">
          <span className="flex items-center gap-1.5 text-xs font-semibold text-primary">
            <ShieldCheck size={14} />
            本机身份公钥
          </span>
          <CopyButton value={hub.chat.identityKey} label="复制本机身份公钥" />
        </div>
        <code className="mt-1.5 block font-mono text-xs select-all break-all text-foreground/90">
          {hub.chat.identityKey}
        </code>
      </div>

      <div className="space-y-2">
        <p className="text-xs font-semibold text-muted-foreground">第 1 步：选择对方活跃设备</p>
        {error ? (
          <p role="alert" className="rounded-xl bg-destructive/10 p-3 text-sm text-destructive">
            {error}
          </p>
        ) : !person ? (
          <p role="status" className="py-5 text-center text-sm text-muted-foreground">
            加载设备中…
          </p>
        ) : !person.devices.length ? (
          <p className="py-5 text-center text-sm text-muted-foreground">暂无活跃设备</p>
        ) : (
          <div className="space-y-1.5">
            {person.devices.map((d) => {
              const isSelf = d.id === hub.chat.deviceId;
              const selected = selectedDevice?.id === d.id;
              const verifiedRec = isSelf ? null : getVerifiedDeviceRecord(id, d.id);
              const isTrusted = !!verifiedRec && verifiedRec.identityKey === d.identityKey;
              const keyChanged = !!verifiedRec && verifiedRec.identityKey !== d.identityKey;
              return (
                <button
                  key={d.id}
                  type="button"
                  disabled={isSelf}
                  aria-pressed={selected}
                  className={cn(
                    'flex w-full min-w-0 items-start gap-2.5 rounded-2xl border px-3.5 py-2.5 text-left text-sm transition-colors',
                    selected
                      ? 'border-primary bg-accent/65'
                      : 'border-border/80 bg-card enabled:hover:bg-muted/70 disabled:opacity-60',
                  )}
                  onClick={() => setSelectedDevice({ id: d.id, identityKey: d.identityKey })}
                >
                  <MonitorSmartphone
                    size={17}
                    className={cn('mt-0.5 shrink-0', selected ? 'text-primary' : 'text-muted-foreground')}
                  />
                  <span className="min-w-0 flex-1">
                    <span className="flex flex-wrap items-center gap-1.5 font-medium">
                      <span className="truncate">{d.name}</span>
                      {isTrusted && (
                        <span className="inline-flex shrink-0 items-center gap-0.5 rounded-md bg-emerald-500/14 px-1.5 py-0.5 text-[11px] font-semibold text-emerald-700 dark:text-emerald-300">
                          <ShieldCheck size={11} />
                          已核验
                        </span>
                      )}
                      {keyChanged && (
                        <span className="inline-flex shrink-0 items-center gap-0.5 rounded-md bg-amber-500/16 px-1.5 py-0.5 text-[11px] font-semibold text-amber-700 dark:text-amber-300">
                          <AlertTriangle size={11} />
                          公钥已变更
                        </span>
                      )}
                      <span className="shrink-0 rounded-md bg-muted px-1.5 py-0.5 text-[11px] font-normal text-muted-foreground">
                        {isSelf ? '本机' : selected ? '已选择' : '点击核验'}
                      </span>
                    </span>
                    <code className="mt-1 block font-mono text-[11.5px] break-all text-muted-foreground">
                      {d.identityKey}
                    </code>
                  </span>
                </button>
              );
            })}
          </div>
        )}
      </div>

      {selectedDevice && (
        <Exchange
          key={`${selectedDevice.id}:${selectedDevice.identityKey}`}
          userId={id}
          deviceId={selectedDevice.id}
          local={hub.chat.identityKey}
          remote={selectedDevice.identityKey}
          onVerified={() => hub.notify(`已将 ${name} 的该设备标记为已核验可信`)}
        />
      )}
    </Panel>
  );
}

function Exchange({
  userId,
  deviceId,
  local,
  remote,
  onVerified,
}: {
  userId: string;
  deviceId: string;
  local: string;
  remote: string;
  onVerified: () => void;
}) {
  const [sas, set] = useState<Awaited<ReturnType<typeof createSas>>>(),
    [pub, change] = useState(''),
    [code, result] = useState(''),
    [error, fail] = useState('');
  const verifiedRec = getVerifiedDeviceRecord(userId, deviceId);
  const alreadyTrusted = !!verifiedRec && verifiedRec.identityKey === remote;

  useEffect(() => {
    let live = true;
    const opening = createSas(local);
    opening.then(
      (s) => {
        if (live) set(s);
        else s.free();
      },
      (e) => fail(explain(e)),
    );
    return () => {
      live = false;
    };
  }, [local]);
  useEffect(() => () => sas?.free(), [sas]);

  const pubkey = sas?.getPubkey() ?? '';
  const groups = code ? code.trim().split(/\s+/) : [];

  return (
    <div className="grid min-w-0 gap-3 border-t border-border/70 pt-3 text-sm">
      <p className="text-xs font-semibold text-muted-foreground">
        第 2 步：交换临时公钥并生成安全码（请保持窗口开启）
      </p>
      <div className="rounded-2xl bg-muted/75 p-3">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-medium text-muted-foreground">本机本次临时公钥</span>
          {pubkey && <CopyButton value={pubkey} label="复制临时公钥" />}
        </div>
        <code className="mt-1 block font-mono text-xs select-all break-all">{pubkey || '生成中…'}</code>
      </div>

      {code ? (
        <div className="space-y-3 rounded-2xl border border-success/30 bg-success/10 p-4 text-center">
          <p className="text-xs font-semibold text-success">请与对方逐组核对以下安全码</p>
          <div role="status" className="grid grid-cols-3 gap-2">
            {groups.map((part, idx) => (
              <strong
                key={idx}
                className="rounded-xl bg-card px-2 py-2.5 font-mono text-lg tracking-wider text-foreground shadow-xs"
              >
                {part}
              </strong>
            ))}
          </div>
          <p className="text-xs text-muted-foreground">全部六组数字完全一致即表示设备身份可信。</p>
          {alreadyTrusted ? (
            <div className="flex items-center justify-center gap-2 pt-1">
              <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-3 py-1 text-xs font-semibold text-emerald-700 dark:text-emerald-300">
                <ShieldCheck size={14} />
                本机已标记为可信设备
              </span>
              <Button
                type="button"
                variant="ghost"
                className="h-7 min-h-0 rounded-full px-2.5 text-xs text-muted-foreground"
                onClick={() => clearVerifiedDevice(userId, deviceId)}
              >
                撤销标记
              </Button>
            </div>
          ) : (
            <Button
              type="button"
              className="w-full rounded-xl"
              onClick={() => {
                setVerifiedDevice(userId, deviceId, remote);
                onVerified();
              }}
            >
              <ShieldCheck size={15} />
              确认一致，标记为已核验可信
            </Button>
          )}
        </div>
      ) : (
        <>
          {alreadyTrusted && (
            <div className="flex items-center justify-between gap-2 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-700 dark:text-emerald-300">
              <span className="inline-flex items-center gap-1.5 font-medium">
                <ShieldCheck size={14} />
                此设备公钥已在本地标记为已核验可信
              </span>
              <button
                type="button"
                className="underline hover:opacity-80"
                onClick={() => clearVerifiedDevice(userId, deviceId)}
              >
                撤销标记
              </button>
            </div>
          )}
          <Input
            aria-label="对方临时公钥"
            placeholder="粘贴对方发来的临时公钥"
            value={pub}
            onChange={(e) => {
              change(e.target.value);
              if (error) fail('');
            }}
          />
          <Button
            className="rounded-xl"
            disabled={!sas || !pub.trim()}
            onClick={() => {
              try {
                if (!/^[A-Za-z0-9+/]{43}=?$/.test(pub.trim())) throw new Error();
                result(sas!.confirm(pub.trim(), remote));
              } catch {
                fail('临时公钥无效，请确认完整粘贴或关闭后重新核验');
              }
            }}
          >
            生成安全码
          </Button>
          {error && (
            <p role="alert" className="rounded-xl bg-destructive/10 px-3 py-2 text-xs text-destructive">
              {error}
            </p>
          )}
        </>
      )}
    </div>
  );
}
