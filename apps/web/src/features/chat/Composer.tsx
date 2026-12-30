import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ImagePlus, Send, Timer, Flame } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { resolveRetention } from '@/core/policy';
import type { Payload } from '@/core/messaging';
import { explain } from '@/lib/account';
import { type Hub, type Room, type Message, roomKey } from './model';
import { OptionsPanel, type Options, burnLabel, retentionLabel } from './Options';
import { upload } from './Media';

export function Composer({
  hub,
  room,
  sent,
  children,
}: {
  hub: Hub;
  room: Room;
  sent: (m: Message, p: Payload) => void;
  children: ReactNode;
}) {
  const { chat } = hub,
    key = roomKey(room);
  const [options, set] = useState<Options>(),
    [panel, show] = useState(false),
    [busy, progress] = useState(''),
    [text, edit] = useState(''),
    [error, fail] = useState(''),
    [attempt, retry] = useState(0);
  const input = useRef<HTMLTextAreaElement>(null),
    picker = useRef<HTMLInputElement>(null),
    live = useRef(true);
  useEffect(() => {
    live.current = true;
    Promise.all([chat.store.preference(), chat.store.preference(key)])
      .then(([global, pref]) =>
        set({ global: global ?? { mode: 'forever' }, pref, burn: { mode: 'off' } }),
      )
      .catch((e) => fail(explain(e)));
    return () => {
      live.current = false;
    };
  }, [chat, key, attempt]);
  async function send(file?: File) {
    if (!options || busy || (!file && !text.trim())) return;
    progress(file ? `加密上传中… ${(file.size / 1048576).toFixed(2)} MB` : '发送中…');
    fail('');
    try {
      const { global, pref, single, burn } = options;
      resolveRetention(global, pref, single);
      const payload: Payload = file ? await upload(file) : { type: 'text', text: text.trim() };
      if (!live.current) return;
      const m: Message = room.group
        ? {
            ...(await chat.groups.sendGroupMessage({
              groupId: room.id,
              senderDeviceId: chat.deviceId,
              payload,
              retention: single,
              burn,
            })),
            ciphertext: null,
          }
        : {
            ...(await chat.send(room.id, payload, single, burn)),
            direction: 'out',
            envelope: null,
          };
      if (!live.current) return;
      sent(m, payload);
      set({ global, pref, burn: { mode: 'off' } });
      if (!file) {
        edit('');
        if (input.current) input.current.style.height = 'auto';
      }
    } catch (e) {
      fail(explain(e));
    } finally {
      progress('');
      if (!file && live.current) input.current?.focus();
    }
  }
  const disabled = !!busy || !options;
  return (
    <div
      className="flex min-h-0 min-w-0 flex-1 flex-col"
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes('Files')) e.preventDefault();
      }}
      onDrop={(e) => {
        e.preventDefault();
        const files = e.dataTransfer.files;
        if (files.length === 1) void send(files[0]);
        else fail('请一次拖入一个图片或视频');
      }}
    >
      {children}
      <footer className="shrink-0 border-t bg-card px-3 pb-[max(.75rem,env(safe-area-inset-bottom))] md:px-5">
        <div className="mx-auto max-w-3xl">
          <div className="flex min-h-11 flex-wrap items-center justify-between gap-x-2 text-sm text-muted-foreground">
            <Button
              variant="ghost"
              aria-label="发送选项"
              className="min-w-0 px-1 text-xs"
              disabled={disabled}
              onClick={() => show(true)}
            >
              <Timer />
              {options && retentionLabel(options.single ?? options.pref ?? options.global)}
              {options?.burn.mode === 'off'
                ? ' · 阅后即焚关闭'
                : options && (
                    <span className="flex items-center gap-1 text-primary">
                      <Flame />
                      {burnLabel(options.burn)}
                    </span>
                  )}
            </Button>
            {busy && <span role="status">{busy}</span>}
          </div>
          {error && (
            <p role="alert" className="pb-2 text-sm text-destructive">
              {error}
              {!options && (
                <Button
                  onClick={() => {
                    fail('');
                    retry((n) => n + 1);
                  }}
                  variant="link"
                >
                  重试
                </Button>
              )}
            </p>
          )}
          <div className="flex min-w-0 items-end gap-2">
            <input
              ref={picker}
              type="file"
              className="hidden"
              accept="image/*,video/*"
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = '';
                if (file) void send(file);
              }}
            />
            <Button
              variant="ghost"
              aria-label="发送图片或视频"
              title="发送图片或视频"
              className="px-0"
              disabled={disabled}
              onClick={() => picker.current?.click()}
            >
              <ImagePlus />
            </Button>
            <Textarea
              ref={input}
              rows={1}
              aria-label="消息内容"
              placeholder="输入消息…"
              className="max-h-[22dvh] min-h-11 min-w-0 resize-none py-2.5"
              value={text}
              readOnly={!!busy}
              onChange={(e) => {
                edit(e.target.value);
                e.target.style.height = 'auto';
                e.target.style.height = e.target.scrollHeight + 2 + 'px';
              }}
              onKeyDown={(e) => {
                if (
                  e.key === 'Enter' &&
                  !e.shiftKey &&
                  !e.nativeEvent.isComposing &&
                  matchMedia('(min-width:768px) and (pointer:fine)').matches
                ) {
                  e.preventDefault();
                  void send();
                }
              }}
            />
            <Button
              aria-label="发送"
              className="shrink-0 whitespace-nowrap px-3"
              disabled={disabled || !text.trim()}
              onClick={() => void send()}
            >
              <Send />
              <span className="hidden lg:inline">发送</span>
            </Button>
          </div>
        </div>
      </footer>
      {panel && options && (
        <OptionsPanel
          close={() => show(false)}
          options={options}
          save={async (next) => {
            await chat.store.setPreference(next.pref, key);
            set(next);
            fail('');
          }}
        />
      )}
    </div>
  );
}
