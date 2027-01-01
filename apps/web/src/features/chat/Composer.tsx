import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ImagePlus, Send, Smile, Timer, Flame } from 'lucide-react';
import { Popover } from 'radix-ui';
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
  function updateDraft(field: HTMLTextAreaElement) {
    edit(field.value);
    field.style.height = 'auto';
    field.style.height = field.scrollHeight + 'px';
  }
  const inserted = useRef(false);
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
      <footer className="shrink-0 bg-background px-2 pt-1 pb-[max(.5rem,env(safe-area-inset-bottom))] md:px-6 md:pb-5">
        <div className="mx-auto max-w-4xl rounded-2xl border border-border bg-card p-1.5 transition-colors focus-within:border-primary/50 focus-within:ring-2 focus-within:ring-primary/10">
          <div className="flex items-center text-sm text-muted-foreground">
            <Popover.Root>
              <Popover.Trigger asChild>
                <Button
                  variant="ghost"
                  aria-label="插入表情"
                  title="插入表情"
                  disabled={!!busy}
                  className="px-0 text-muted-foreground transition-colors hover:bg-muted hover:text-primary md:min-h-9 md:min-w-9"
                >
                  <Smile />
                </Button>
              </Popover.Trigger>
              <Popover.Portal>
                <Popover.Content
                  aria-label="常用表情"
                  side="top"
                  align="start"
                  sideOffset={8}
                  collisionPadding={8}
                  className="z-50 grid max-h-[var(--radix-popover-content-available-height)] w-[min(17.5rem,92vw)] grid-cols-6 overflow-y-auto rounded-xl border bg-card p-2 shadow-lg"
                  onCloseAutoFocus={(e) => {
                    if (!inserted.current) return;
                    inserted.current = false;
                    e.preventDefault();
                    input.current?.focus();
                  }}
                >
                  {[
                    '😀',
                    '😂',
                    '🥰',
                    '😉',
                    '😎',
                    '🤔',
                    '🥹',
                    '😭',
                    '😅',
                    '😮',
                    '😴',
                    '🤗',
                    '👍',
                    '👏',
                    '🙏',
                    '👌',
                    '❤️',
                    '🎉',
                  ].map((emoji) => (
                    <Popover.Close
                      key={emoji}
                      className="min-h-11 rounded-lg text-xl hover:bg-accent"
                      disabled={!!busy}
                      onClick={() => {
                        const field = input.current;
                        if (!field) return;
                        field.setRangeText(emoji, field.selectionStart, field.selectionEnd, 'end');
                        updateDraft(field);
                        inserted.current = true;
                      }}
                    >
                      {emoji}
                    </Popover.Close>
                  ))}
                </Popover.Content>
              </Popover.Portal>
            </Popover.Root>
            <Button
              variant="ghost"
              aria-label="发送图片或视频"
              title="发送图片或视频"
              className="px-0 text-muted-foreground transition-colors hover:bg-muted hover:text-primary md:min-h-9 md:min-w-9"
              disabled={disabled}
              onClick={() => picker.current?.click()}
            >
              <ImagePlus />
            </Button>
            <Button
              variant="ghost"
              aria-label="发送选项"
              title="发送选项"
              aria-haspopup="dialog"
              className="ml-auto min-w-0 gap-1 px-2 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-primary md:min-h-9 [&_svg]:size-4 [&_svg]:shrink-0"
              disabled={disabled}
              onClick={() => show(true)}
            >
              <Timer />
              <span className="truncate">
                {options && retentionLabel(options.single ?? options.pref ?? options.global)}
              </span>
              {options && options.burn.mode !== 'off' && (
                <span className="flex shrink-0 items-center gap-1 text-primary">
                  <Flame />
                  {burnLabel(options.burn)}
                </span>
              )}
            </Button>
          </div>
          {busy && (
            <p role="status" className="px-2 text-xs text-muted-foreground">
              {busy}
            </p>
          )}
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
            <Textarea
              ref={input}
              rows={1}
              aria-label="消息内容"
              placeholder="输入消息…"
              className="max-h-[22dvh] min-h-11 min-w-0 resize-none border-0 bg-transparent px-2.5 py-2.5 leading-6 focus-visible:outline-none md:text-sm"
              value={text}
              readOnly={!!busy}
              onChange={(e) => updateDraft(e.currentTarget)}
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
              className="shrink-0 rounded-xl px-3 whitespace-nowrap disabled:opacity-45 md:min-h-9"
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
