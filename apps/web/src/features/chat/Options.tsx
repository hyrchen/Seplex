import { useState } from 'react';
import { Flame, ShieldAlert, Timer } from 'lucide-react';
import {
  BURN_PRESET_SECONDS,
  RETENTION_MAX_DURATION_SECONDS,
  type BurnPolicy,
  type RetentionPolicy,
} from '@seplex/shared';
import { resolveRetention, expiresAt } from '@/core/policy';
import { formatDateTime, retentionOptions } from '@/lib/account';
import { Input } from '@/components/ui/input';
import { Panel } from './Panel';
import { duration } from './model';

export type Options = {
  global: RetentionPolicy;
  pref?: RetentionPolicy;
  single?: RetentionPolicy;
  burn: BurnPolicy;
};
export const retentionLabel = (p: RetentionPolicy) =>
  p.mode === 'forever'
    ? '永久保留'
    : p.mode === 'at'
      ? formatDateTime(p.at)
      : (retentionOptions.find((o) => o.seconds === p.seconds)?.label ?? `${p.seconds} 秒`);
export const burnLabel = (p: BurnPolicy) =>
  p.mode === 'view_once'
    ? '查看一次'
    : p.mode === 'seconds'
      ? `查看后 ${p.seconds} 秒销毁`
      : '关闭';

const selectStyle =
  'min-h-11 min-w-0 w-full rounded-xl border border-input bg-card px-3.5 text-base font-normal transition-colors focus-visible:border-primary focus-visible:ring-2 focus-visible:ring-primary/15 focus-visible:outline-none md:min-h-10 md:text-sm';

function useChoice(p?: RetentionPolicy | BurnPolicy) {
  const seconds = p && (p.mode === 'duration' || p.mode === 'seconds') ? p.seconds : 0;
  const [value, set] = useState(
    !p
      ? 'default'
      : p.mode === 'duration' || p.mode === 'seconds'
        ? (
            p.mode === 'duration'
              ? retentionOptions.some((o) => o.seconds === seconds)
              : BURN_PRESET_SECONDS.some((n) => n === seconds)
          )
          ? String(seconds)
          : 'custom'
        : p.mode,
  );
  const [custom, edit] = useState(seconds ? String(seconds) : ''),
    [unit, units] = useState(1),
    [at, date] = useState(
      p?.mode === 'at'
        ? new Date(Date.parse(p.at) - new Date(p.at).getTimezoneOffset() * 60000)
            .toISOString()
            .slice(0, 16)
        : '',
    );
  const toSeconds = (max: number) =>
    value === 'custom' ? duration(custom, unit, max) : Number(value);

  function retention(): RetentionPolicy | undefined {
    if (value === 'default') return;
    if (value === 'forever') return { mode: 'forever' };
    if (value === 'at') {
      if (!at || Date.parse(at) <= Date.now()) throw new Error('请选择未来的时间');
      return { mode: 'at', at: new Date(at).toISOString() };
    }
    return { mode: 'duration', seconds: toSeconds(RETENTION_MAX_DURATION_SECONDS) };
  }

  function field(label: string, first: string, cap = Infinity, burn = false) {
    return (
      <div className="grid min-w-0 gap-2 rounded-2xl bg-muted/55 p-3.5">
        <label className="grid min-w-0 gap-1.5 text-sm font-semibold">
          <span className="flex items-center gap-1.5">
            {burn ? (
              <Flame size={15} className="text-orange-500" />
            ) : (
              <Timer size={15} className="text-primary" />
            )}
            {label}
          </span>
          <select className={selectStyle} value={value} onChange={(e) => set(e.target.value)}>
            {burn ? (
              <>
                <option value="off">关闭</option>
                <option value="view_once">查看一次（关闭后立即销毁）</option>
                {BURN_PRESET_SECONDS.map((s) => (
                  <option key={s} value={s}>
                    查看后 {s} 秒销毁
                  </option>
                ))}
              </>
            ) : (
              <>
                <option value="default">{first}</option>
                {retentionOptions.map((o) => (
                  <option
                    key={o.seconds}
                    value={o.seconds || 'forever'}
                    disabled={(o.seconds || Infinity) > cap}
                  >
                    {o.label}
                  </option>
                ))}
                <option value="at">指定日期时间</option>
              </>
            )}
            <option value="custom">自定义时长</option>
          </select>
        </label>
        {value === 'custom' && (
          <div className="flex gap-2">
            <Input
              aria-label={label + '时长'}
              inputMode="numeric"
              required
              placeholder="输入整数"
              value={custom}
              onChange={(e) => edit(e.target.value)}
            />
            <select
              aria-label={label + '单位'}
              className="w-24 rounded-xl border border-input bg-card px-2.5 text-sm"
              value={unit}
              onChange={(e) => units(Number(e.target.value))}
            >
              <option value={1}>秒</option>
              <option value={60}>分钟</option>
            </select>
          </div>
        )}
        {value === 'at' && (
          <Input
            aria-label="到期时间"
            className="min-w-0"
            type="datetime-local"
            required
            value={at}
            onChange={(e) => date(e.target.value)}
          />
        )}
      </div>
    );
  }

  return {
    field,
    retention,
    burn(): BurnPolicy {
      return value === 'off' || value === 'view_once'
        ? { mode: value }
        : { mode: 'seconds', seconds: toSeconds(86400) };
    },
  };
}

export function OptionsPanel({
  options,
  save,
  close,
}: {
  options: Options;
  save: (o: Options) => Promise<void>;
  close: () => void;
}) {
  const pref = useChoice(options.pref),
    single = useChoice(options.single),
    burn = useChoice(options.burn);
  let cap = Infinity;
  try {
    const now = Date.now();
    cap = ((expiresAt(pref.retention() ?? options.global, now) ?? Infinity) - now) / 1000;
  } catch {
    cap = 0;
  }
  return (
    <Panel
      title="发送与隐私选项"
      hint="会话默认仅保存在本机。单条保留不能超过会话默认；单条设置和阅后即焚仅对下一条消息生效。"
      submit={async () => {
        const next = {
          global: options.global,
          pref: pref.retention(),
          single: single.retention(),
          burn: burn.burn(),
        };
        resolveRetention(next.global, next.pref, next.single);
        await save(next);
      }}
      close={close}
      label="保存设置"
    >
      <div className="grid gap-3">
        {burn.field('阅后即焚（仅下一条）', '', Infinity, true)}
        {pref.field('会话默认保留时间', '跟随全局：' + retentionLabel(options.global))}
        {single.field('下一条消息保留时间', '跟随会话默认', cap)}
      </div>
      <p className="flex items-start gap-2 rounded-xl bg-accent/65 px-3.5 py-2.5 text-xs leading-5 text-accent-foreground">
        <ShieldAlert size={15} className="mt-0.5 shrink-0" />
        阅后即焚按账号独立计时，图片或视频本地解密就绪后才开始倒计时。
      </p>
    </Panel>
  );
}
