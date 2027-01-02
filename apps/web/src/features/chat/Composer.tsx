import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  BellOff,
  Bold,
  Check,
  Code,
  EyeOff,
  FileText,
  Film,
  Flame,
  Italic,
  Link2,
  Lock,
  Mic,
  Paperclip,
  Pencil,
  Reply,
  Search,
  Send,
  Smile,
  Strikethrough,
  Timer,
  Trash2,
  UploadCloud,
  Users,
  X,
} from 'lucide-react';
import { Popover } from 'radix-ui';
import { Button } from '@/components/ui/button';
import { EntityAvatar } from '@/components/ui/entity-avatar';
import { Textarea } from '@/components/ui/textarea';
import { resolveRetention } from '@/core/policy';
import type { Payload, ReplyQuote } from '@/core/messaging';
import { explain, userDisplayName } from '@/lib/account';
import {
  getDraft,
  getRecentEmojis,
  recordRecentEmoji,
  setDraft,
  useAppearance,
} from '@/lib/chat-prefs';
import { cn } from '@/lib/utils';
import {
  hasMentionAllChineseText,
  hasMentionAllText,
  payloadPreview,
  type Hub,
  type Room,
  type Message,
  roomKey,
} from './model';
import { OptionsPanel, type Options, burnLabel, retentionLabel } from './Options';
import { isRasterImage, uploadFiles, uploadVoice } from './Media';

const EMOJI_KEYWORDS: Record<string, string> = {
  '😀': '笑 开心 smile happy grin',
  '😂': '笑哭 哈哈 lol laugh joy',
  '🥹': '感动 含泪 tear',
  '🥰': '爱 喜欢 love heart',
  '😍': '花痴 喜欢 love',
  '😎': '酷 墨镜 cool',
  '🤔': '思考 疑问 think',
  '😅': '尴尬 汗 sweat',
  '😭': '大哭 难过 cry sad',
  '😮': '惊讶 wow',
  '😴': '困 睡觉 sleep',
  '🤗': '拥抱 hug',
  '👍': '赞 好的 ok good like thumb',
  '👏': '鼓掌 棒 clap',
  '🙏': '感谢 拜托 thanks pray',
  '👌': '可以 ok',
  '❤️': '红心 爱 heart love',
  '🔥': '火 热 fire hot',
  '😊': '微笑 blush smile',
  '😉': '眨眼 wink',
  '😋': '好吃 yum',
  '😜': '调皮 wink',
  '🤪': '搞怪 crazy',
  '🤩': '星星眼 star',
  '🥳': '庆祝 派对 party',
  '😏': '坏笑 smirk',
  '😒': '无语 unamused',
  '🙄': '白眼 roll',
  '😬': '尴尬 grimace',
  '😌': '安心 relieved',
  '😔': '失落 sad',
  '😢': '哭泣 cry',
  '😡': '生气 angry',
  '🤯': '震惊 mindblown',
  '😱': '尖叫 scream',
  '🫡': '敬礼 salute',
  '👋': '挥手 再见 你好 wave hi bye',
  '🤚': '举手 hand',
  '✌️': '耶 胜利 victory',
  '🤞': '祈祷 luck',
  '🤟': '爱你 rock',
  '🤙': '打电话 call',
  '💪': '加油 肌肉 strong',
  '🤝': '合作 握手 handshake',
  '🙌': '欢呼 hooray',
  '🫶': '比心 heart',
  '👀': '看 围观 eyes look',
  '🧠': '大脑 brain',
  '🎉': '撒花 庆祝 party tada',
  '✨': '闪亮 星星 sparkle',
  '💯': '满分 100',
  '⚡': '闪电 快 zap',
  '🎯': '目标 精准 target',
  '🚀': '火箭 发布 rocket launch',
  '☕': '咖啡 coffee',
  '🍵': '茶 tea',
  '🍺': '啤酒 beer',
  '🎂': '生日 蛋糕 cake',
  '🍕': '披萨 pizza',
  '🍜': '面条 拉面 noodle',
  '💻': '电脑 代码 laptop code',
  '📱': '手机 phone',
  '🔒': '锁 加密 lock',
  '🔑': '钥匙 密钥 key',
  '📌': '置顶 图钉 pin',
  '📝': '笔记 文档 note',
  '🌙': '月亮 晚安 moon',
  '☀️': '太阳 晴天 sun',
  '🌈': '彩虹 rainbow',
  '⭐': '星星 star',
  '✅': '完成 对勾 check done ok',
  '❌': '错误 叉 cross no',
};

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

export interface MentionMember {
  userId: string;
  username: string;
  displayName?: string | null;
  avatarId?: string | null;
}

type MentionCandidate = { kind: 'all' } | { kind: 'member'; member: MentionMember };

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1048576) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1048576).toFixed(2)} MB`;
}

function formatRecTime(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}

export function Composer({
  hub,
  room,
  groupMembers,
  canMentionAll = false,
  replyTo,
  onCancelReply,
  editing,
  onCancelEdit,
  onEdited,
  onEditLastOwn,
  onQueued,
  disabledReason,
  children,
}: {
  hub: Hub;
  room: Room;
  groupMembers?: MentionMember[];
  canMentionAll?: boolean;
  replyTo?: ReplyQuote;
  onCancelReply?: () => void;
  editing?: { message: Message; payload: Payload };
  onCancelEdit?: () => void;
  onEdited?: (m: Message, p: Payload) => void;
  onEditLastOwn?: () => void;
  onQueued: () => void;
  disabledReason?: string;
  children: ReactNode;
}) {
  const { chat } = hub,
    key = roomKey(room);
  const { prefs } = useAppearance();
  const [options, set] = useState<Options>(),
    [panel, show] = useState(false),
    [busy, progress] = useState(''),
    [originalImage, setOriginalImage] = useState(false),
    [text, edit] = useState(() => getDraft(key)),
    [draftFiles, setDraftFiles] = useState<File[]>([]),
    [draftPreviews, setDraftPreviews] = useState<string[]>([]),
    [error, fail] = useState(''),
    [attempt, retry] = useState(0),
    [dragging, setDragging] = useState(false),
    [emojiTab, setEmojiTab] = useState<'recent' | (typeof EMOJI_GROUPS)[number]['id']>('common'),
    [emojiQuery, setEmojiQuery] = useState(''),
    [recentEmojis, setRecentEmojis] = useState<string[]>(() => getRecentEmojis()),
    [hasSelection, setHasSelection] = useState(false),
    [sendMenuOpen, setSendMenuOpen] = useState(false);

  // @提及自动补全状态
  const [mentionQuery, setMentionQuery] = useState<string | null>(null);
  const [mentionIdx, setMentionIdx] = useState(0);
  const mentionedIds = useRef(new Set<string>());
  const mentionAllSelected = useRef(false);

  // 语音录制状态
  const [recording, setRecording] = useState(false);
  const [recSec, setRecSec] = useState(0);
  const [recBars, setRecBars] = useState<number[]>([]);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const recStreamRef = useRef<MediaStream | null>(null);
  const recChunksRef = useRef<Blob[]>([]);
  const recWaveformRef = useRef<number[]>([]);
  const recStartRef = useRef(0);
  const recTimerRef = useRef<number | null>(null);
  const recAnalyserCleanup = useRef<(() => void) | null>(null);

  const input = useRef<HTMLTextAreaElement>(null),
    picker = useRef<HTMLInputElement>(null),
    live = useRef(true),
    dragDepth = useRef(0),
    lastTypingAt = useRef(0);

  // 切换房间时恢复该房间的草稿
  useEffect(() => {
    const saved = getDraft(key);
    edit(saved);
    setDraftFiles([]);
    mentionedIds.current.clear();
    mentionAllSelected.current = false;
    setMentionQuery(null);
    requestAnimationFrame(() => {
      const field = input.current;
      if (field) {
        field.style.height = 'auto';
        field.style.height = `${Math.min(field.scrollHeight, 160)}px`;
      }
    });
  }, [key]);

  useEffect(() => {
    live.current = true;
    Promise.all([chat.store.preference(), chat.store.preference(key)])
      .then(([global, pref]) =>
        set({ global: global ?? { mode: 'forever' }, pref, burn: { mode: 'off' } }),
      )
      .catch((e) => fail(explain(e)));
    return () => {
      live.current = false;
      stopRecordingCleanup();
    };
  }, [chat, key, attempt]);

  // 为选中的图片文件生成预览 URL
  useEffect(() => {
    const urls = draftFiles.map((f) => {
      if (!isRasterImage(f)) return '';
      const url = URL.createObjectURL(f);
      if (/["'&<>]/.test(url)) {
        URL.revokeObjectURL(url);
        return '';
      }
      return url;
    });
    setDraftPreviews(urls);
    return () => {
      for (const u of urls) if (u) URL.revokeObjectURL(u);
    };
  }, [draftFiles]);

  // 进入/退出编辑模式
  const prevEditingId = useRef<string | undefined>(undefined);
  useEffect(() => {
    const curId = editing?.message.id;
    if (curId && curId !== prevEditingId.current) {
      prevEditingId.current = curId;
      setDraftFiles([]);
      setMentionQuery(null);
      mentionAllSelected.current = Boolean(editing.payload.mentionAll);
      const nextText = 'text' in editing.payload ? (editing.payload.text ?? '') : '';
      edit(nextText);
      requestAnimationFrame(() => {
        const field = input.current;
        if (field) {
          field.style.height = 'auto';
          field.style.height = `${Math.min(field.scrollHeight, 160)}px`;
          field.focus();
          field.setSelectionRange(nextText.length, nextText.length);
        }
      });
    } else if (!curId && prevEditingId.current) {
      prevEditingId.current = undefined;
      mentionAllSelected.current = false;
      edit(getDraft(key));
    }
  }, [editing?.message.id, key]);

  useEffect(() => {
    if (replyTo) input.current?.focus();
  }, [replyTo?.id]);

  // 过滤 @提及候选成员（有权时置顶 @所有人）
  const mentionCandidates = useMemo<MentionCandidate[]>(() => {
    if (mentionQuery === null || !room.group) return [];
    const q = mentionQuery.trim().toLowerCase();
    const list: MentionCandidate[] = [];
    if (
      canMentionAll &&
      (!q ||
        '所有人'.includes(q) ||
        '全体'.includes(q) ||
        'all'.includes(q) ||
        'everyone'.includes(q))
    ) {
      list.push({ kind: 'all' });
    }
    if (groupMembers?.length) {
      for (const m of groupMembers) {
        if (list.length >= 9) break;
        if (
          !q ||
          m.username.toLowerCase().includes(q) ||
          (m.displayName ?? '').toLowerCase().includes(q)
        ) {
          list.push({ kind: 'member', member: m });
        }
      }
    }
    return list;
  }, [mentionQuery, room.group, groupMembers, canMentionAll]);

  useEffect(() => {
    setMentionIdx(0);
  }, [mentionQuery]);

  function emitTypingSignal() {
    if (room.saved) return;
    const now = Date.now();
    if (now - lastTypingAt.current < 2400) return;
    lastTypingAt.current = now;
    if (room.group) hub.sendGroupTyping(room.id);
    else hub.sendTyping(room.id);
  }

  function attachFiles(incoming: FileList | File[]) {
    if (editing) return;
    const list = Array.from(incoming);
    if (list.length === 0) return;
    fail('');

    // 若本次全是普通图片且已有草稿也全是普通图片，则合并为相册（最多 10 张）
    if (list.every(isRasterImage) && draftFiles.every(isRasterImage)) {
      const merged = [...draftFiles, ...list].slice(0, 10);
      if (draftFiles.length + list.length > 10) {
        fail('单条相册消息最多包含 10 张图片，已截取前 10 张');
      }
      setDraftFiles(merged);
      input.current?.focus();
      return;
    }

    // 单个视频或任意文件（PDF / ZIP / 文档等）
    if (list.length === 1) {
      setDraftFiles([list[0]!]);
      input.current?.focus();
      return;
    }

    fail('多选发送仅支持多张图片组成相册；视频或普通文件请逐个发送');
  }

  function stopRecordingCleanup() {
    if (recTimerRef.current !== null) {
      window.clearInterval(recTimerRef.current);
      recTimerRef.current = null;
    }
    recAnalyserCleanup.current?.();
    recAnalyserCleanup.current = null;
    if (recorderRef.current && recorderRef.current.state !== 'inactive') {
      try {
        recorderRef.current.stop();
      } catch {
        // ignore
      }
    }
    recorderRef.current = null;
    if (recStreamRef.current) {
      for (const track of recStreamRef.current.getTracks()) track.stop();
      recStreamRef.current = null;
    }
  }

  async function startRecording() {
    if (disabledReason || busy || recording || editing) return;
    fail('');
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      fail('当前浏览器不支持语音录制');
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      recStreamRef.current = stream;
      const mimeType = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
        ? 'audio/webm;codecs=opus'
        : MediaRecorder.isTypeSupported('audio/webm')
          ? 'audio/webm'
          : MediaRecorder.isTypeSupported('audio/mp4')
            ? 'audio/mp4'
            : '';
      const recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
      recChunksRef.current = [];
      recWaveformRef.current = [];
      recorder.ondataavailable = (ev) => {
        if (ev.data.size > 0) recChunksRef.current.push(ev.data);
      };
      recorderRef.current = recorder;
      recStartRef.current = Date.now();
      setRecSec(0);
      setRecBars([]);
      setRecording(true);

      // 采样实时音量波形
      try {
        const Ctx =
          window.AudioContext ||
          (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (Ctx) {
          const ctx = new Ctx();
          const src = ctx.createMediaStreamSource(stream);
          const analyser = ctx.createAnalyser();
          analyser.fftSize = 256;
          src.connect(analyser);
          const buf = new Uint8Array(analyser.frequencyBinCount);
          const sampleTimer = window.setInterval(() => {
            analyser.getByteTimeDomainData(buf);
            let sum = 0;
            for (let i = 0; i < buf.length; i++) {
              const v = (buf[i]! - 128) / 128;
              sum += v * v;
            }
            const rms = Math.sqrt(sum / buf.length);
            const level = Math.max(12, Math.min(100, Math.round(rms * 340)));
            recWaveformRef.current.push(level);
            setRecBars((prev) => [...prev.slice(-27), level]);
          }, 120);
          recAnalyserCleanup.current = () => {
            window.clearInterval(sampleTimer);
            void ctx.close().catch(() => undefined);
          };
        }
      } catch {
        // 波形采样失败不阻断录音
      }

      recTimerRef.current = window.setInterval(() => {
        setRecSec((Date.now() - recStartRef.current) / 1000);
      }, 200);

      recorder.start(200);
    } catch {
      stopRecordingCleanup();
      setRecording(false);
      fail('无法访问麦克风，请检查浏览器权限');
    }
  }

  function cancelRecording() {
    stopRecordingCleanup();
    recChunksRef.current = [];
    setRecording(false);
    setRecSec(0);
    setRecBars([]);
  }

  async function finishAndSendVoice() {
    const recorder = recorderRef.current;
    if (!recorder || !options || busy) return;
    const duration = Math.max(0.6, (Date.now() - recStartRef.current) / 1000);
    const rawWave = recWaveformRef.current;
    const sampleCount = 28;
    const waveform: number[] = [];
    if (rawWave.length > 0) {
      for (let i = 0; i < sampleCount; i++) {
        const idx = Math.min(rawWave.length - 1, Math.floor((i / sampleCount) * rawWave.length));
        waveform.push(rawWave[idx] ?? 24);
      }
    }

    const blob = await new Promise<Blob>((resolve) => {
      recorder.onstop = () => {
        resolve(new Blob(recChunksRef.current, { type: recorder.mimeType || 'audio/webm' }));
      };
      try {
        recorder.stop();
      } catch {
        resolve(new Blob(recChunksRef.current, { type: recorder.mimeType || 'audio/webm' }));
      }
    });
    stopRecordingCleanup();
    setRecording(false);
    setRecSec(0);
    setRecBars([]);

    if (blob.size < 256) {
      fail('录音时间过短');
      return;
    }

    if (!live.current) return;
    try {
      enqueue(options, `语音 · ${Math.ceil(duration)} 秒`, [], (signal, onProgress) =>
        uploadVoice(blob, duration, waveform, { signal, onProgress }),
      );
    } catch (e) {
      fail(explain(e));
    }
  }

  function enqueue(
    { global, pref, single, burn }: Options,
    label: string,
    files: File[],
    build: (signal: AbortSignal, progress: (pct: number) => void) => Promise<Payload>,
    silent = false,
  ) {
    resolveRetention(global, pref, single);
    const replyToId = replyTo?.id ?? null;
    const concealed = burn.mode !== 'off';
    onQueued();
    hub.outbox.enqueue(key, {
      text: concealed ? '阅后即焚消息' : label,
      files: concealed ? undefined : files,
      async prepare(signal, onProgress) {
        // 预热失败不阻断上传；真正发送时仍由消息层重新获取和校验设备。
        if (!room.group && files.length) void chat.directory().catch(() => undefined);
        const base = await build(signal, onProgress);
        return replyTo ? { ...base, replyTo } : base;
      },
      async deliver(payload, clientMessageId): Promise<Message> {
        if (room.group) {
          return {
            ...(await chat.groups.sendGroupMessage({
              groupId: room.id,
              senderDeviceId: chat.deviceId,
              payload,
              retention: single,
              burn,
              replyToId,
              clientMessageId,
              silent,
            })),
            ciphertext: null,
          };
        }
        return {
          ...(await chat.send(room.id, payload, single, burn, replyToId, clientMessageId, silent)),
          direction: 'out',
          envelope: null,
        };
      },
    });
    fail('');
    onCancelReply?.();
    set({ global, pref, burn: { mode: 'off' } });
    if (silent) hub.notify('已静音发送（对方不会响铃提醒）');
  }

  function applyMention(candidate: MentionCandidate) {
    const field = input.current;
    if (!field) return;
    const pos = field.selectionStart ?? text.length;
    const before = text.slice(0, pos);
    const after = text.slice(pos);
    const match = /(^|\s)@([^\s@]{0,24})$/.exec(before);
    if (!match) {
      setMentionQuery(null);
      return;
    }
    const label = candidate.kind === 'all' ? '所有人' : userDisplayName(candidate.member);
    const replaceStart = before.length - match[0].length + match[1]!.length;
    const nextText = `${before.slice(0, replaceStart)}@${label} ${after}`;
    const cursor = replaceStart + label.length + 2;
    if (candidate.kind === 'all') {
      mentionAllSelected.current = true;
    } else {
      mentionedIds.current.add(candidate.member.userId);
    }
    edit(nextText);
    if (!editing) setDraft(key, nextText);
    setMentionQuery(null);
    requestAnimationFrame(() => {
      field.focus();
      field.setSelectionRange(cursor, cursor);
      field.style.height = 'auto';
      field.style.height = `${Math.min(field.scrollHeight, 160)}px`;
    });
  }

  async function send(silent = false) {
    setSendMenuOpen(false);
    if (disabledReason) return;
    const trimmed = text.trim();
    const mentions =
      room.group && mentionedIds.current.size > 0 ? [...mentionedIds.current] : undefined;
    // 若群内恰好有名为 all 的成员被显式选中且正文不含 @所有人，则不误判为全体提及
    const explicitAllMember =
      !mentionAllSelected.current &&
      !hasMentionAllChineseText(trimmed) &&
      (groupMembers ?? []).some(
        (m) => mentionedIds.current.has(m.userId) && m.username.toLowerCase() === 'all',
      );
    const mentionAll =
      room.group && canMentionAll && !explicitAllMember && hasMentionAllText(trimmed)
        ? true
        : undefined;

    if (editing) {
      if (busy) return;
      if (editing.payload.type === 'text' && !trimmed) {
        fail('文本消息不能为空');
        return;
      }
      progress('保存编辑中…');
      fail('');
      try {
        const prev = editing.payload;
        let nextPayload: Payload;
        if (prev.type === 'text') {
          nextPayload = {
            type: 'text',
            text: trimmed,
            ...(prev.replyTo ? { replyTo: prev.replyTo } : {}),
            ...(mentions ? { mentions } : prev.mentions ? { mentions: prev.mentions } : {}),
            ...(mentionAll ? { mentionAll: true } : {}),
          };
        } else if (prev.type === 'image' || prev.type === 'video') {
          nextPayload = {
            type: prev.type,
            attachment: prev.attachment,
            ...(trimmed ? { text: trimmed } : {}),
            ...(prev.replyTo ? { replyTo: prev.replyTo } : {}),
            ...(mentionAll ? { mentionAll: true } : {}),
          } as Payload;
        } else if (prev.type === 'album') {
          nextPayload = {
            type: 'album',
            attachments: prev.attachments,
            ...(trimmed ? { text: trimmed } : {}),
            ...(prev.replyTo ? { replyTo: prev.replyTo } : {}),
            ...(mentionAll ? { mentionAll: true } : {}),
          };
        } else if (prev.type === 'file') {
          nextPayload = {
            type: 'file',
            attachment: prev.attachment,
            ...(trimmed ? { text: trimmed } : {}),
            ...(prev.replyTo ? { replyTo: prev.replyTo } : {}),
            ...(mentionAll ? { mentionAll: true } : {}),
          };
        } else {
          nextPayload = prev;
        }
        const updated: Message =
          'groupId' in editing.message
            ? {
                ...(await chat.groups.editGroupMessage(editing.message, nextPayload)),
                ciphertext: null,
              }
            : {
                ...(await chat.edit(editing.message, nextPayload)),
                direction: 'out',
                envelope: null,
              };
        if (!live.current) return;
        onEdited?.(updated, nextPayload);
        onCancelEdit?.();
        mentionedIds.current.clear();
        mentionAllSelected.current = false;
        edit(getDraft(key));
        if (input.current) input.current.style.height = 'auto';
      } catch (e) {
        fail(explain(e));
      } finally {
        progress('');
        if (live.current) input.current?.focus();
      }
      return;
    }

    if (!options || busy || (draftFiles.length === 0 && !trimmed)) return;
    try {
      enqueue(
        options,
        trimmed,
        draftFiles,
        async (signal, onProgress) => {
          const base: Payload = draftFiles.length
            ? await uploadFiles(draftFiles, trimmed || undefined, {
                originalImage,
                localPreview: options.burn.mode === 'off',
                onProgress,
                signal,
              })
            : { type: 'text', text: trimmed };
          return {
            ...base,
            ...(mentions ? { mentions } : {}),
            ...(mentionAll ? { mentionAll: true } : {}),
          };
        },
        silent,
      );
    } catch (e) {
      fail(explain(e));
      return;
    }
    setDraftFiles([]);
    mentionedIds.current.clear();
    mentionAllSelected.current = false;
    setMentionQuery(null);
    edit('');
    setDraft(key, '');
    if (input.current) input.current.style.height = 'auto';
    input.current?.focus();
  }

  function updateDraft(field: HTMLTextAreaElement) {
    const val = field.value;
    edit(val);
    if (!editing) setDraft(key, val);
    field.style.height = 'auto';
    field.style.height = `${Math.min(field.scrollHeight, 160)}px`;

    if (val.trim()) emitTypingSignal();

    if (room.group && (groupMembers?.length || canMentionAll)) {
      const pos = field.selectionStart ?? val.length;
      const before = val.slice(0, pos);
      const match = /(?:^|\s)@([^\s@]{0,24})$/.exec(before);
      setMentionQuery(match ? (match[1] ?? '') : null);
    } else {
      setMentionQuery(null);
    }
  }

  function wrapSelection(prefix: string, suffix = prefix) {
    const field = input.current;
    if (!field) return;
    const start = field.selectionStart ?? text.length;
    const end = field.selectionEnd ?? text.length;
    const selected = text.slice(start, end);
    const wrapped = `${prefix}${selected}${suffix}`;
    field.setRangeText(wrapped, start, end, 'select');
    if (!selected) {
      field.setSelectionRange(start + prefix.length, start + prefix.length);
    } else {
      field.setSelectionRange(start + prefix.length, start + prefix.length + selected.length);
    }
    updateDraft(field);
    setHasSelection(false);
  }

  function syncSelection(field: HTMLTextAreaElement) {
    const start = field.selectionStart ?? 0;
    const end = field.selectionEnd ?? 0;
    setHasSelection(end > start && field.value.slice(start, end).trim().length > 0);
  }

  useEffect(() => {
    if (!sendMenuOpen) return;
    const close = () => setSendMenuOpen(false);
    window.addEventListener('click', close);
    return () => window.removeEventListener('click', close);
  }, [sendMenuOpen]);

  const inserted = useRef(false);
  const disabled = !!busy || !options || !!disabledReason;
  const canSend = editing
    ? !busy && (editing.payload.type !== 'text' || !!text.trim())
    : !disabled && (draftFiles.length > 0 || !!text.trim());
  const showVoiceBtn = !editing && !recording && draftFiles.length === 0 && !text.trim();
  const effectiveRetention = options ? (options.single ?? options.pref ?? options.global) : undefined;
  const hasSpecialPolicy =
    options && (options.burn.mode !== 'off' || effectiveRetention?.mode !== 'forever');
  const allDraftImages = draftFiles.length > 0 && draftFiles.every(isRasterImage);
  const visibleEmojis = useMemo(() => {
    const q = emojiQuery.trim().toLowerCase();
    if (q) {
      const all = EMOJI_GROUPS.flatMap((g) => [...g.items]);
      return all.filter((e) => (EMOJI_KEYWORDS[e] ?? '').toLowerCase().includes(q));
    }
    if (emojiTab === 'recent') return recentEmojis;
    return [...(EMOJI_GROUPS.find((g) => g.id === emojiTab) ?? EMOJI_GROUPS[0]).items];
  }, [emojiQuery, emojiTab, recentEmojis]);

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
        if (e.dataTransfer.files.length > 0) attachFiles(e.dataTransfer.files);
      }}
    >
      {children}

      {dragging && (
        <div className="tg-glass pointer-events-none absolute inset-3 z-30 flex flex-col items-center justify-center rounded-3xl border-2 border-dashed border-primary text-center">
          <div className="grid size-14 place-items-center rounded-2xl bg-primary/14 text-primary">
            <UploadCloud size={28} />
          </div>
          <p className="mt-3 text-base font-semibold">松开以添加图片、视频或任意文件</p>
          <p className="mt-1 text-xs text-muted-foreground">
            支持多图合集（最多 10 张）及 PDF / ZIP / 代码等端到端加密文件
          </p>
        </div>
      )}

      {/* 底部输入区：悬浮圆角输入岛 + 圆形发送/语音按钮 */}
      <footer className="shrink-0 px-2.5 pt-1.5 pb-[max(0.65rem,env(safe-area-inset-bottom))] md:px-5 md:pb-4">
        <div className="relative mx-auto max-w-[46rem]">
          {/* 选中文字时的 Telegram 风格浮动富文本格式工具条 */}
          {hasSelection && !recording && mentionCandidates.length === 0 && (
            <div
              role="toolbar"
              aria-label="文字格式工具栏"
              onMouseDown={(e) => e.preventDefault()}
              className="tg-animate-pop tg-menu-shadow absolute bottom-full left-12 z-30 mb-2 inline-flex items-center gap-0.5 rounded-full border border-border/80 bg-card px-1.5 py-1"
            >
              {[
                { label: '加粗 (Ctrl+B)', Icon: Bold, run: () => wrapSelection('**') },
                { label: '斜体 (Ctrl+I)', Icon: Italic, run: () => wrapSelection('*') },
                { label: '删除线 (Ctrl+Shift+X)', Icon: Strikethrough, run: () => wrapSelection('~~') },
                { label: '行内代码 (Ctrl+E)', Icon: Code, run: () => wrapSelection('`') },
                { label: '隐藏剧透 (Ctrl+Shift+P)', Icon: EyeOff, run: () => wrapSelection('||') },
                { label: '插入超链接', Icon: Link2, run: () => wrapSelection('[', '](https://)') },
              ].map(({ label, Icon, run }) => (
                <button
                  key={label}
                  type="button"
                  aria-label={label}
                  title={label}
                  onClick={run}
                  className="grid size-7.5 place-items-center rounded-full text-foreground/85 transition-colors hover:bg-muted hover:text-primary"
                >
                  <Icon size={14.5} />
                </button>
              ))}
            </div>
          )}

          {/* 群聊 @提及 自动补全浮层 */}
          {mentionCandidates.length > 0 && !recording && (
            <div
              role="listbox"
              aria-label="提及群成员"
              className="tg-animate-pop tg-menu-shadow absolute right-0 bottom-full left-0 z-30 mb-2 max-h-56 overflow-y-auto rounded-2xl border border-border/75 bg-popover/96 p-1.5 backdrop-blur-xl"
            >
              {mentionCandidates.map((item, idx) => {
                const selected = idx === mentionIdx;
                if (item.kind === 'all') {
                  return (
                    <button
                      key="__all__"
                      type="button"
                      role="option"
                      aria-selected={selected}
                      onMouseDown={(e) => {
                        e.preventDefault();
                        applyMention(item);
                      }}
                      className={cn(
                        'flex w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-left text-sm transition-colors',
                        selected
                          ? 'bg-[var(--chat-active)] text-[var(--chat-active-fg)]'
                          : 'hover:bg-muted',
                      )}
                    >
                      <span
                        className={cn(
                          'grid size-7 shrink-0 place-items-center rounded-full',
                          selected ? 'bg-white/20 text-current' : 'bg-primary/14 text-primary',
                        )}
                      >
                        <Users size={14} />
                      </span>
                      <span className="truncate font-medium">所有人</span>
                      <span
                        className={cn(
                          'truncate text-xs',
                          selected ? 'opacity-80' : 'text-muted-foreground',
                        )}
                      >
                        提醒全部群成员
                      </span>
                    </button>
                  );
                }
                const m = item.member;
                const name = userDisplayName(m);
                return (
                  <button
                    key={m.userId}
                    type="button"
                    role="option"
                    aria-selected={selected}
                    onMouseDown={(e) => {
                      e.preventDefault();
                      applyMention(item);
                    }}
                    className={cn(
                      'flex w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-left text-sm transition-colors',
                      selected ? 'bg-[var(--chat-active)] text-[var(--chat-active-fg)]' : 'hover:bg-muted',
                    )}
                  >
                    <EntityAvatar seed={m.userId} name={name} avatarId={m.avatarId} size="xs" />
                    <span className="truncate font-medium">{name}</span>
                    {m.displayName && (
                      <span
                        className={cn(
                          'truncate text-xs',
                          selected ? 'opacity-80' : 'text-muted-foreground',
                        )}
                      >
                        @{m.username}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          )}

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
                  className="inline-flex items-center gap-2 rounded-full bg-card/95 px-3 py-1 text-xs font-medium text-primary shadow-xs backdrop-blur-sm"
                >
                  <span className="size-2 animate-pulse rounded-full bg-primary" />
                  <span>{busy}</span>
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

          {/* 编辑状态提示条 */}
          {editing && (
            <div className="tg-animate-in tg-float mb-2 flex items-center gap-3 rounded-2xl border border-border/65 bg-card px-3.5 py-2">
              <span className="grid size-8 shrink-0 place-items-center rounded-xl bg-primary/12 text-primary">
                <Pencil size={15} />
              </span>
              <div className="min-w-0 flex-1 border-l-2 border-primary pl-2.5">
                <p className="text-xs font-semibold text-primary">正在编辑消息</p>
                <p className="truncate text-xs text-muted-foreground">
                  {payloadPreview(editing.payload)}
                </p>
              </div>
              <Button
                type="button"
                variant="ghost"
                aria-label="取消编辑"
                title="取消编辑"
                disabled={!!busy}
                className="size-8 min-h-0 min-w-0 shrink-0 rounded-full p-0 text-muted-foreground hover:text-foreground"
                onClick={() => {
                  onCancelEdit?.();
                  edit(getDraft(key));
                  if (input.current) input.current.style.height = 'auto';
                }}
              >
                <X size={16} />
              </Button>
            </div>
          )}

          {/* 引用回复预览条 */}
          {!editing && replyTo && (
            <div className="tg-animate-in tg-float mb-2 flex items-center gap-3 rounded-2xl border border-border/65 bg-card px-3.5 py-2">
              <span className="grid size-8 shrink-0 place-items-center rounded-xl bg-primary/12 text-primary">
                <Reply size={15} />
              </span>
              <div className="min-w-0 flex-1 border-l-2 border-primary pl-2.5">
                <p className="truncate text-xs font-semibold text-primary">
                  回复 {replyTo.senderName}
                </p>
                <p className="truncate text-xs text-muted-foreground">{replyTo.preview}</p>
              </div>
              <Button
                type="button"
                variant="ghost"
                aria-label="取消回复"
                title="取消回复"
                disabled={!!busy}
                className="size-8 min-h-0 min-w-0 shrink-0 rounded-full p-0 text-muted-foreground hover:text-foreground"
                onClick={() => onCancelReply?.()}
              >
                <X size={16} />
              </Button>
            </div>
          )}

          {/* 待发送附件预览条（单图/多图相册/视频/任意文件） */}
          {!editing && draftFiles.length > 0 && (
            <div className="tg-animate-in tg-float mb-2 rounded-2xl border border-border/65 bg-card px-3 py-2">
              {draftFiles.length === 1 ? (
                <div className="flex items-center gap-3">
                  {draftPreviews[0] ? (
                    <img
                      src={draftPreviews[0]}
                      alt="待发送图片预览"
                      className="size-12 shrink-0 rounded-xl object-cover"
                    />
                  ) : (
                    <span className="grid size-12 shrink-0 place-items-center rounded-xl bg-muted text-muted-foreground">
                      {draftFiles[0]!.type.startsWith('video/') ? (
                        <Film size={20} />
                      ) : (
                        <FileText size={20} />
                      )}
                    </span>
                  )}
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium">
                      {draftFiles[0]!.name || '已选择附件'}
                    </p>
                    <div className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                      <span>{formatFileSize(draftFiles[0]!.size)} · 可继续输入配文</span>
                      {allDraftImages && (
                        <label className="inline-flex cursor-pointer items-center gap-1 font-medium text-foreground/85">
                          <input
                            type="checkbox"
                            checked={originalImage}
                            onChange={(e) => setOriginalImage(e.target.checked)}
                            className="size-3.5 accent-primary"
                          />
                          原图发送
                        </label>
                      )}
                    </div>
                  </div>
                  <Button
                    type="button"
                    variant="ghost"
                    aria-label="移除待发附件"
                    title="移除待发附件"
                    disabled={!!busy}
                    className="size-8 min-h-0 min-w-0 shrink-0 rounded-full p-0 text-muted-foreground hover:text-foreground"
                    onClick={() => setDraftFiles([])}
                  >
                    <X size={16} />
                  </Button>
                </div>
              ) : (
                <div className="space-y-1.5">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
                    <span>多图相册 · 已选 {draftFiles.length} / 10 张图片</span>
                    <div className="flex items-center gap-3">
                      <label className="inline-flex cursor-pointer items-center gap-1 font-medium text-foreground/85">
                        <input
                          type="checkbox"
                          checked={originalImage}
                          onChange={(e) => setOriginalImage(e.target.checked)}
                          className="size-3.5 accent-primary"
                        />
                        原图发送
                      </label>
                      <button
                        type="button"
                        className="text-destructive hover:underline"
                        onClick={() => setDraftFiles([])}
                      >
                        清空全部
                      </button>
                    </div>
                  </div>
                  <div className="no-scrollbar flex gap-2 overflow-x-auto py-0.5">
                    {draftFiles.map((f, idx) => (
                      <div key={`${f.name}-${idx}`} className="relative size-14 shrink-0">
                        {draftPreviews[idx] && (
                          <img
                            src={draftPreviews[idx]}
                            alt={f.name}
                            className="size-full rounded-xl object-cover"
                          />
                        )}
                        <button
                          type="button"
                          aria-label={`移除第 ${idx + 1} 张图片`}
                          onClick={() =>
                            setDraftFiles((prev) => prev.filter((_, i) => i !== idx))
                          }
                          className="absolute -top-1 -right-1 grid size-5 place-items-center rounded-full bg-black/70 text-white hover:bg-black"
                        >
                          <X size={11} />
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {disabledReason ? (
            <div className="tg-float flex items-center justify-center gap-2 rounded-[24px] border border-border/65 bg-card/95 px-4 py-3 text-sm text-muted-foreground">
              <Lock size={15} className="shrink-0" />
              <span>{disabledReason}</span>
            </div>
          ) : recording ? (
            /* 语音录制状态条 */
            <div className="flex min-w-0 items-center gap-2">
              <div className="tg-float flex min-h-12 min-w-0 flex-1 items-center gap-3 rounded-[24px] border border-destructive/40 bg-card px-4 py-2">
                <span className="size-2.5 shrink-0 animate-pulse rounded-full bg-destructive" />
                <span className="shrink-0 font-mono text-sm font-semibold tabular-nums text-destructive">
                  {formatRecTime(recSec)}
                </span>
                <div className="flex h-6 min-w-0 flex-1 items-end gap-[2.5px] overflow-hidden">
                  {Array.from({ length: 28 }, (_, i) => {
                    const h = recBars[recBars.length - 28 + i] ?? 18;
                    return (
                      <span
                        key={i}
                        style={{ height: `${h}%` }}
                        className="w-[3px] flex-1 rounded-full bg-primary/70 transition-all duration-100"
                      />
                    );
                  })}
                </div>
                <Button
                  type="button"
                  variant="ghost"
                  aria-label="取消录音"
                  title="取消录音"
                  onClick={cancelRecording}
                  className="size-9 min-h-0 min-w-0 shrink-0 rounded-full p-0 text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                >
                  <Trash2 size={18} />
                </Button>
              </div>
              <Button
                type="button"
                aria-label="发送语音"
                title="发送语音消息"
                className="tg-float size-12 min-h-0 min-w-0 shrink-0 rounded-full p-0"
                onClick={() => void finishAndSendVoice()}
              >
                <Send size={19} className="-ml-0.5" />
              </Button>
            </div>
          ) : (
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
                      <div className="border-b border-border/70 px-2 pt-2 pb-1.5">
                        <div className="flex items-center gap-1.5 rounded-xl bg-muted/80 px-2.5 text-muted-foreground">
                          <Search size={13.5} />
                          <input
                            type="text"
                            aria-label="搜索表情"
                            placeholder="搜索表情（如：赞、笑、火）…"
                            value={emojiQuery}
                            onChange={(e) => setEmojiQuery(e.target.value)}
                            className="h-7.5 min-w-0 flex-1 bg-transparent text-xs text-foreground outline-none placeholder:text-muted-foreground/75"
                          />
                          {emojiQuery && (
                            <button
                              type="button"
                              aria-label="清除表情搜索"
                              onClick={() => setEmojiQuery('')}
                              className="rounded-full p-0.5 hover:bg-muted"
                            >
                              <X size={12} />
                            </button>
                          )}
                        </div>
                      </div>
                      {!emojiQuery.trim() && (
                        <div className="flex border-b border-border/70 px-1.5 pt-1">
                          {[
                            ...(recentEmojis.length > 0
                              ? [{ id: 'recent' as const, label: '最近' }]
                              : []),
                            ...EMOJI_GROUPS.map((g) => ({ id: g.id, label: g.label })),
                          ].map((g) => (
                            <button
                              key={g.id}
                              type="button"
                              onClick={() => setEmojiTab(g.id)}
                              className={cn(
                                'flex-1 rounded-t-xl px-1.5 py-1.5 text-xs font-medium transition-colors',
                                emojiTab === g.id
                                  ? 'border-b-2 border-primary text-primary'
                                  : 'text-muted-foreground hover:text-foreground',
                              )}
                            >
                              {g.label}
                            </button>
                          ))}
                        </div>
                      )}
                      <div className="grid max-h-52 grid-cols-6 gap-0.5 overflow-y-auto p-2">
                        {visibleEmojis.length === 0 ? (
                          <p className="col-span-6 py-6 text-center text-xs text-muted-foreground">
                            没有匹配的表情
                          </p>
                        ) : (
                          visibleEmojis.map((emoji) => (
                            <Popover.Close
                              key={emoji}
                              className="grid h-10 place-items-center rounded-xl text-xl transition-transform hover:scale-110 hover:bg-muted"
                              disabled={!!busy}
                              onClick={() => {
                                const field = input.current;
                                if (!field) return;
                                field.setRangeText(
                                  emoji,
                                  field.selectionStart,
                                  field.selectionEnd,
                                  'end',
                                );
                                updateDraft(field);
                                setRecentEmojis(recordRecentEmoji(emoji));
                                inserted.current = true;
                              }}
                            >
                              {emoji}
                            </Popover.Close>
                          ))
                        )}
                      </div>
                    </Popover.Content>
                  </Popover.Portal>
                </Popover.Root>

                <input
                  ref={picker}
                  type="file"
                  multiple
                  className="hidden"
                  onChange={(e) => {
                    if (e.target.files && e.target.files.length > 0) attachFiles(e.target.files);
                    e.target.value = '';
                  }}
                />

                <Textarea
                  ref={input}
                  rows={1}
                  aria-label="消息内容"
                  placeholder={
                    draftFiles.length > 0
                      ? '添加说明文字（可选，支持 Markdown 与 ||隐藏||）…'
                      : room.group
                        ? '输入消息（支持 Markdown、||隐藏|| 与 @提及）…'
                        : '输入消息（支持 Markdown 与 ||隐藏||）…'
                  }
                  className="max-h-40 min-h-10 min-w-0 flex-1 resize-none border-0 bg-transparent px-2 py-2 text-[15px] leading-6 focus-visible:outline-none md:text-[14.5px]"
                  value={text}
                  readOnly={!!busy}
                  onChange={(e) => {
                    updateDraft(e.currentTarget);
                    syncSelection(e.currentTarget);
                  }}
                  onSelect={(e) => syncSelection(e.currentTarget)}
                  onMouseUp={(e) => syncSelection(e.currentTarget)}
                  onKeyUp={(e) => syncSelection(e.currentTarget)}
                  onBlur={() => setHasSelection(false)}
                  onPaste={(e) => {
                    const files = Array.from(e.clipboardData.items)
                      .filter((it) => it.kind === 'file')
                      .map((it) => it.getAsFile())
                      .filter((f): f is File => !!f);
                    if (files.length > 0) {
                      e.preventDefault();
                      attachFiles(files);
                      return;
                    }
                    // 选中文字时粘贴链接自动转为 Markdown 链接 [文本](url)
                    const field = input.current;
                    const pastedText = e.clipboardData.getData('text/plain').trim();
                    if (
                      field &&
                      field.selectionStart !== field.selectionEnd &&
                      /^https?:\/\/\S+$/i.test(pastedText)
                    ) {
                      e.preventDefault();
                      const selected = text.slice(field.selectionStart, field.selectionEnd);
                      field.setRangeText(
                        `[${selected}](${pastedText})`,
                        field.selectionStart,
                        field.selectionEnd,
                        'end',
                      );
                      updateDraft(field);
                    }
                  }}
                  onKeyDown={(e) => {
                    // Markdown 格式快捷键（Ctrl/Cmd + B / I / E / Shift+X / Shift+P）
                    if ((e.ctrlKey || e.metaKey) && !e.altKey) {
                      const k = e.key.toLowerCase();
                      if (k === 'b' && !e.shiftKey) {
                        e.preventDefault();
                        wrapSelection('**');
                        return;
                      }
                      if (k === 'i' && !e.shiftKey) {
                        e.preventDefault();
                        wrapSelection('*');
                        return;
                      }
                      if (k === 'e' && !e.shiftKey) {
                        e.preventDefault();
                        wrapSelection('`');
                        return;
                      }
                      if (k === 'x' && e.shiftKey) {
                        e.preventDefault();
                        wrapSelection('~~');
                        return;
                      }
                      if (k === 'p' && e.shiftKey) {
                        e.preventDefault();
                        wrapSelection('||');
                        return;
                      }
                    }

                    // @提及菜单键盘导航
                    if (mentionCandidates.length > 0) {
                      if (e.key === 'ArrowDown') {
                        e.preventDefault();
                        setMentionIdx((i) => (i + 1) % mentionCandidates.length);
                        return;
                      }
                      if (e.key === 'ArrowUp') {
                        e.preventDefault();
                        setMentionIdx(
                          (i) => (i - 1 + mentionCandidates.length) % mentionCandidates.length,
                        );
                        return;
                      }
                      if (e.key === 'Enter' || e.key === 'Tab') {
                        e.preventDefault();
                        const hit = mentionCandidates[mentionIdx];
                        if (hit) applyMention(hit);
                        return;
                      }
                      if (e.key === 'Escape') {
                        e.preventDefault();
                        setMentionQuery(null);
                        return;
                      }
                    }

                    // Esc 取消编辑或引用回复
                    if (e.key === 'Escape') {
                      if (editing) {
                        e.preventDefault();
                        onCancelEdit?.();
                        edit(getDraft(key));
                        return;
                      }
                      if (replyTo) {
                        e.preventDefault();
                        onCancelReply?.();
                        return;
                      }
                    }

                    // 空输入框按 ↑ 快速编辑自己最后一条消息
                    if (
                      e.key === 'ArrowUp' &&
                      !text &&
                      !editing &&
                      draftFiles.length === 0 &&
                      onEditLastOwn
                    ) {
                      e.preventDefault();
                      onEditLastOwn();
                      return;
                    }

                    if (
                      e.key === 'Enter' &&
                      !e.nativeEvent.isComposing &&
                      matchMedia('(min-width:768px) and (pointer:fine)').matches
                    ) {
                      const shouldSend =
                        prefs.sendKey === 'ctrl_enter'
                          ? e.ctrlKey || e.metaKey
                          : !e.shiftKey && !e.ctrlKey && !e.metaKey;
                      if (shouldSend) {
                        e.preventDefault();
                        void send();
                      }
                    }
                  }}
                />

                {!editing && (
                  <>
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
                      aria-label="添加图片、视频或文件"
                      title="添加图片（可多选相册）、视频或任意文件"
                      className={cn(
                        'size-10 min-h-0 min-w-0 shrink-0 rounded-full p-0',
                        draftFiles.length > 0 ? 'text-primary' : 'text-muted-foreground hover:text-primary',
                      )}
                      disabled={disabled}
                      onClick={() => picker.current?.click()}
                    >
                      <Paperclip size={20} />
                    </Button>
                  </>
                )}
              </div>

              {/* 独立圆形发送 / 保存编辑 / 录制语音按钮 */}
              {showVoiceBtn ? (
                <Button
                  type="button"
                  aria-label="录制语音消息"
                  title="点击录制语音消息"
                  className="tg-float size-12 min-h-0 min-w-0 shrink-0 rounded-full bg-card p-0 text-muted-foreground hover:bg-primary hover:text-primary-foreground"
                  disabled={disabled}
                  onClick={() => void startRecording()}
                >
                  <Mic size={20} />
                </Button>
              ) : (
                <div className="relative shrink-0">
                  {sendMenuOpen && !editing && (
                    <div
                      role="menu"
                      aria-label="发送方式"
                      onClick={(e) => e.stopPropagation()}
                      className="tg-animate-pop tg-menu-shadow absolute right-0 bottom-full z-40 mb-2 w-44 rounded-2xl border border-border/80 bg-card p-1.5"
                    >
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => void send(false)}
                        className="flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-[13px] font-medium transition-colors hover:bg-muted"
                      >
                        <Send size={14} className="text-primary" />
                        <span>正常发送</span>
                      </button>
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => void send(true)}
                        className="flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-[13px] font-medium transition-colors hover:bg-muted"
                      >
                        <BellOff size={14} className="text-muted-foreground" />
                        <span>静音发送</span>
                      </button>
                    </div>
                  )}
                  <Button
                    type="button"
                    aria-label={editing ? '保存编辑' : '发送'}
                    title={
                      editing
                        ? '保存编辑'
                        : prefs.sendKey === 'ctrl_enter'
                          ? '发送消息（Ctrl/Cmd+Enter，右键可静音发送）'
                          : '发送消息（Enter，右键可静音发送）'
                    }
                    className="tg-float size-12 min-h-0 min-w-0 shrink-0 rounded-full p-0 transition-transform hover:scale-[1.03] disabled:scale-100 disabled:opacity-40"
                    disabled={!canSend}
                    onClick={() => void send(false)}
                    onContextMenu={(e) => {
                      if (editing || !canSend) return;
                      e.preventDefault();
                      setSendMenuOpen((v) => !v);
                    }}
                  >
                    {editing ? <Check size={20} /> : <Send size={19} className="-ml-0.5" />}
                  </Button>
                </div>
              )}
            </div>
          )}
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
