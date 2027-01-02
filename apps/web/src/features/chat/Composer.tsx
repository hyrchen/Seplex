import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Film, Flame, Paperclip, Send, Smile, Timer, UploadCloud, X } from 'lucide-react';
import { Popover } from 'radix-ui';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { resolveRetention } from '@/core/policy';
import type { Payload } from '@/core/messaging';
import { explain } from '@/lib/account';
import { cn } from '@/lib/utils';
import { type Hub, type Room, type Message, roomKey } from './model';
import { OptionsPanel, type Options, burnLabel, retentionLabel } from './Options';
import { upload } from './Media';

const EMOJI_GROUPS = [
  {
    id: 'common',
    label: '常用',
    items: [
      '😀', '😂', '🥹', '🥰', '😍', '😎',
      '🤔', '😅', '😭', '😮', '😴', '🤗',
      '👍', '👏', '🙏', '👌', '❤️', '🔥',
    ],
  },
  {
    id: 'faces',
    label: '表情',
    items: [
      '😊', '😉', '😋', '😜', '🤪', '🤩',
      '🥳', '😏', '😒', '🙄', '😬', '😌',
      '😔', '😢', '😡', '🤯', '😱', '🫡',
    ],
  },
  {
    id: 'gestures',
    label: '手势',
    items: [
      '👋', '🤚', '✌️', '🤞', '🤟', '🤙',
      '💪', '🤝', '🙌', '🫶', '👀', '🧠',
      '🎉', '✨', '💯', '⚡', '🎯', '🚀',
    ],
  },
  {
    id: 'symbols',
    label: '生活',
    items: [
      '☕', '🍵', '🍺', '🎂', '🍕', '🍜',
      '💻', '📱', '🔒', '🔑', '📌', '📝',
      '🌙', '☀️', '🌈', '⭐', '✅', '❌',
    ],
  },
] as const;

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1048576) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1048576).toFixed(2)} MB`;
}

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
    [draftFile, setDraftFile] = useState<File | null>(null),
    [draftPreview, setDraftPreview] = useState(''),
    [error, fail] = useState(''),
    [attempt, retry] = useState(0),
    [dragging, setDragging] = useState(false),
    [emojiTab, setEmojiTab] = useState<(typeof EMOJI_GROUPS)[number]['id']>('common');
  const input = useRef<HTMLTextAreaElement>(null),
    picker = useRef<HTMLInputElement>(null),
    live = useRef(true),
    dragDepth = useRef(0);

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

  useEffect(() => {
    if (!draftFile || !draftFile.type.startsWith('image/')) {
      setDraftPreview('');
      return;
    }
    const url = URL.createObjectURL(draftFile);
    // 对象 URL 不应包含 HTML 元字符；发现异常时放弃预览，避免 DOM 来源文本被解释为 HTML
    if (/["'&<>]/.test(url)) {
      URL.revokeObjectURL(url);
      setDraftPreview('');
      return;
    }
    setDraftPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [draftFile]);

  function attachFile(file: File) {
    if (
      (!file.type.startsWith('image/') && !file.type.startsWith('video/')) ||
      file.type === 'image/svg+xml'
    ) {
      fail('请选择照片或视频');
      return;
    }
    fail('');
    setDraftFile(file);
    input.current?.focus();
  }

  async function send() {
    const file = draftFile ?? undefined;
    const trimmed = text.trim();
    if (!options || busy || (!file && !trimmed)) return;
    progress(file ? `上传中… ${formatFileSize(file.size)}` : '发送中…');
    fail('');
    try {
      const { global, pref, single, burn } = options;
      resolveRetention(global, pref, single);
      const payload: Payload = file
        ? await upload(file, trimmed || undefined)
        : { type: 'text', text: trimmed };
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
      setDraftFile(null);
      edit('');
      if (input.current) input.current.style.height = 'auto';
    } catch (e) {
      fail(explain(e));
    } finally {
      progress('');
      if (live.current) input.current?.focus();
    }
  }

  function updateDraft(field: HTMLTextAreaElement) {
    edit(field.value);
    field.style.height = 'auto';
    field.style.height = `${Math.min(field.scrollHeight, 160)}px`;
  }

  const inserted = useRef(false);
  const disabled = !!busy || !options;
  const canSend = !disabled && (!!draftFile || !!text.trim());
  const effectiveRetention = options ? (options.single ?? options.pref ?? options.global) : undefined;
  const hasSpecialPolicy =
    options && (options.burn.mode !== 'off' || effectiveRetention?.mode !== 'forever');
  const activeEmojiGroup = EMOJI_GROUPS.find((g) => g.id === emojiTab) ?? EMOJI_GROUPS[0];

  return (
    <div
      className="relative flex min-h-0 min-w-0 flex-1 flex-col"
      onDragEnter={(e) => {
        if (!e.dataTransfer.types.includes('Files')) return;
        e.preventDefault();
        dragDepth.current += 1;
        setDragging(true);
      }}
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes('Files')) e.preventDefault();
      }}
      onDragLeave={(e) => {
        if (!e.dataTransfer.types.includes('Files')) return;
        dragDepth.current = Math.max(0, dragDepth.current - 1);
        if (dragDepth.current === 0) setDragging(false);
      }}
      onDrop={(e) => {
        e.preventDefault();
        dragDepth.current = 0;
        setDragging(false);
        const files = e.dataTransfer.files;
        if (files.length === 1 && files[0]) attachFile(files[0]);
        else if (files.length > 1) fail('请一次拖入一个图片或视频');
      }}
    >
      {children}

      {dragging && (
        <div className="tg-glass pointer-events-none absolute inset-3 z-30 flex flex-col items-center justify-center rounded-3xl border-2 border-dashed border-primary text-center">
          <div className="grid size-14 place-items-center rounded-2xl bg-primary/14 text-primary">
            <UploadCloud size={28} />
          </div>
          <p className="mt-3 text-base font-semibold">松开以添加图片或视频</p>
          <p className="mt-1 text-xs text-muted-foreground">添加后可继续输入配文，合并为同一条消息发送</p>
        </div>
      )}

      {/* 底部输入区：悬浮圆角输入岛 + 圆形发送按钮 */}
      <footer className="shrink-0 px-2.5 pt-1.5 pb-[max(0.65rem,env(safe-area-inset-bottom))] md:px-5 md:pb-4">
        <div className="mx-auto max-w-[46rem]">
          {/* 特殊策略 / 上传 / 错误提示条 */}
          {(hasSpecialPolicy || busy || error) && (
            <div className="mb-1.5 flex flex-wrap items-center gap-1.5 px-1">
              {options && options.burn.mode !== 'off' && (
                <span className="inline-flex items-center gap-1.5 rounded-full bg-orange-500/16 px-3 py-1 text-xs font-medium text-orange-700 backdrop-blur-sm dark:bg-orange-400/20 dark:text-orange-200">
                  <Flame size={13} />
                  下一条阅后即焚：{burnLabel(options.burn)}
                  <button
                    type="button"
                    aria-label="取消阅后即焚"
                    className="ml-0.5 rounded-full p-0.5 hover:bg-black/10 dark:hover:bg-white/10"
                    onClick={() => set({ ...options, burn: { mode: 'off' } })}
                  >
                    <X size={12} />
                  </button>
                </span>
              )}
              {effectiveRetention && effectiveRetention.mode !== 'forever' && (
                <button
                  type="button"
                  onClick={() => show(true)}
                  className="inline-flex items-center gap-1 rounded-full bg-card/90 px-3 py-1 text-xs font-medium text-muted-foreground shadow-xs backdrop-blur-sm transition-colors hover:text-primary"
                >
                  <Timer size={12.5} />
                  {options?.single ? '本条保留：' : '自动删除：'}
                  {retentionLabel(effectiveRetention)}
                </button>
              )}
              {busy && (
                <span
                  role="status"
                  className="inline-flex items-center gap-1.5 rounded-full bg-card/90 px-3 py-1 text-xs font-medium text-primary shadow-xs backdrop-blur-sm"
                >
                  <span className="size-2 animate-pulse rounded-full bg-primary" />
                  {busy}
                </span>
              )}
              {error && (
                <span
                  role="alert"
                  className="inline-flex items-center gap-1.5 rounded-full bg-destructive/14 px-3 py-1 text-xs font-medium text-destructive backdrop-blur-sm"
                >
                  {error}
                  {!options && (
                    <button
                      type="button"
                      className="underline"
                      onClick={() => {
                        fail('');
                        retry((n) => n + 1);
                      }}
                    >
                      重试
                    </button>
                  )}
                </span>
              )}
            </div>
          )}

          {/* 待发送图片/视频预览条（支持图文同一条消息发送） */}
          {draftFile && (
            <div className="tg-animate-in tg-float mb-2 flex items-center gap-3 rounded-2xl border border-border/65 bg-card px-3 py-2">
              {draftPreview ? (
                <img
                  src={draftPreview}
                  alt="待发送图片预览"
                  className="size-12 shrink-0 rounded-xl object-cover"
                />
              ) : (
                <span className="grid size-12 shrink-0 place-items-center rounded-xl bg-muted text-muted-foreground">
                  <Film size={20} />
                </span>
              )}
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium">{draftFile.name || '已选择媒体'}</p>
                <p className="text-xs text-muted-foreground">
                  {formatFileSize(draftFile.size)} · 可继续输入文字作为配文
                </p>
              </div>
              <Button
                type="button"
                variant="ghost"
                aria-label="移除待发附件"
                title="移除待发附件"
                disabled={!!busy}
                className="size-8 min-h-0 min-w-0 shrink-0 rounded-full p-0 text-muted-foreground hover:text-foreground"
                onClick={() => setDraftFile(null)}
              >
                <X size={16} />
              </Button>
            </div>
          )}

          <div className="flex min-w-0 items-end gap-2">
            {/* 左侧输入岛（同心圆角 + 双层环境阴影） */}
            <div className="tg-float flex min-w-0 flex-1 items-end gap-0.5 rounded-[24px] border border-border/60 bg-card p-1 transition-[border-color,box-shadow] focus-within:border-primary/50">
              <Popover.Root>
                <Popover.Trigger asChild>
                  <Button
                    type="button"
                    variant="ghost"
                    aria-label="插入表情"
                    title="插入表情"
                    disabled={!!busy}
                    className="size-10 min-h-0 min-w-0 shrink-0 rounded-full p-0 text-muted-foreground hover:text-primary"
                  >
                    <Smile size={21} />
                  </Button>
                </Popover.Trigger>
                <Popover.Portal>
                  <Popover.Content
                    aria-label="常用表情"
                    side="top"
                    align="start"
                    sideOffset={10}
                    collisionPadding={10}
                    className="tg-animate-pop z-50 w-[min(20rem,92vw)] overflow-hidden rounded-2xl border border-border/80 bg-card shadow-2xl"
                    onCloseAutoFocus={(e) => {
                      if (!inserted.current) return;
                      inserted.current = false;
                      e.preventDefault();
                      input.current?.focus();
                    }}
                  >
                    <div className="flex border-b border-border/70 px-1.5 pt-1.5">
                      {EMOJI_GROUPS.map((g) => (
                        <button
                          key={g.id}
                          type="button"
                          onClick={() => setEmojiTab(g.id)}
                          className={cn(
                            'flex-1 rounded-t-xl px-2 py-2 text-xs font-medium transition-colors',
                            emojiTab === g.id
                              ? 'border-b-2 border-primary text-primary'
                              : 'text-muted-foreground hover:text-foreground',
                          )}
                        >
                          {g.label}
                        </button>
                      ))}
                    </div>
                    <div className="grid max-h-52 grid-cols-6 gap-0.5 overflow-y-auto p-2">
                      {activeEmojiGroup.items.map((emoji) => (
                        <Popover.Close
                          key={emoji}
                          className="grid h-10 place-items-center rounded-xl text-xl transition-transform hover:scale-110 hover:bg-muted"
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
                    </div>
                  </Popover.Content>
                </Popover.Portal>
              </Popover.Root>

              <input
                ref={picker}
                type="file"
                className="hidden"
                accept="image/*,video/*"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  e.target.value = '';
                  if (file) attachFile(file);
                }}
              />

              <Textarea
                ref={input}
                rows={1}
                aria-label="消息内容"
                placeholder={draftFile ? '添加说明文字（可选，支持 Markdown）…' : '输入消息（支持 Markdown）…'}
                className="max-h-40 min-h-10 min-w-0 flex-1 resize-none border-0 bg-transparent px-2 py-2 text-[15px] leading-6 focus-visible:outline-none md:text-[14.5px]"
                value={text}
                readOnly={!!busy}
                onChange={(e) => updateDraft(e.currentTarget)}
                onPaste={(e) => {
                  const item = Array.from(e.clipboardData.items).find((it) =>
                    it.type.startsWith('image/'),
                  );
                  const pasted = item?.getAsFile();
                  if (pasted) {
                    e.preventDefault();
                    attachFile(pasted);
                  }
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
                type="button"
                variant="ghost"
                aria-label="发送选项"
                title="发送选项（阅后即焚 / 定时自动删除）"
                aria-haspopup="dialog"
                disabled={disabled}
                onClick={() => show(true)}
                className={cn(
                  'size-10 min-h-0 min-w-0 shrink-0 rounded-full p-0',
                  options && options.burn.mode !== 'off'
                    ? 'bg-orange-500/15 text-orange-600 hover:bg-orange-500/20 dark:text-orange-300'
                    : effectiveRetention && effectiveRetention.mode !== 'forever'
                      ? 'text-primary'
                      : 'text-muted-foreground hover:text-primary',
                )}
              >
                {options && options.burn.mode !== 'off' ? <Flame size={20} /> : <Timer size={20} />}
              </Button>

              <Button
                type="button"
                variant="ghost"
                aria-label="发送图片或视频"
                title="添加图片或视频（可与文字同发）"
                className={cn(
                  'size-10 min-h-0 min-w-0 shrink-0 rounded-full p-0',
                  draftFile ? 'text-primary' : 'text-muted-foreground hover:text-primary',
                )}
                disabled={disabled}
                onClick={() => picker.current?.click()}
              >
                <Paperclip size={20} />
              </Button>
            </div>

            {/* 独立圆形发送按钮 */}
            <Button
              type="button"
              aria-label="发送"
              title="发送消息"
              className="tg-float size-12 min-h-0 min-w-0 shrink-0 rounded-full p-0 transition-transform hover:scale-[1.03] disabled:scale-100 disabled:opacity-40"
              disabled={!canSend}
              onClick={() => void send()}
            >
              <Send size={19} className="-ml-0.5" />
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
