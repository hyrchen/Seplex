import { useEffect, useRef, useState } from 'react';
import {
  Check,
  ChevronLeft,
  ChevronRight,
  Download,
  Expand,
  FileArchive,
  FileCode2,
  FileSpreadsheet,
  FileText,
  File as FileIcon,
  Headphones,
  Loader2,
  Pause,
  Play,
  RotateCcw,
  RotateCw,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogTitle, DialogDescription } from '@/components/ui/dialog';
import { api } from '@/lib/device';
import {
  downloadEncrypted,
  uploadEncrypted,
  type AttachmentRef,
  type Payload,
} from '@/core/messaging';
import { cn } from '@/lib/utils';
import { globalAudio, useGlobalAudio } from './AudioBar';
import { Markdown } from './Markdown';
import { dimensions } from './model';

export type MediaPayload = Exclude<Payload, { type: 'text' }>;
export type VisualMedia =
  | Extract<Payload, { type: 'image' }>
  | Extract<Payload, { type: 'video' }>;
export type ImageItem = Extract<Payload, { type: 'image' }>['attachment'];
export type FilePayload = Extract<Payload, { type: 'file' }>;
export type VoicePayload = Extract<Payload, { type: 'voice' }>;

export interface ConversationGallery {
  items: VisualMedia[];
  findIndex: (attachmentId: string) => number;
}

export function isAudioFilePayload(file: FilePayload): boolean {
  return (
    /^audio\//i.test(file.attachment.mime) ||
    /\.(mp3|wav|ogg|m4a|flac|aac|opus)$/i.test(file.attachment.filename || '')
  );
}

// 只交给本次发送的首个普通预览，不持久化、不按附件 ID 跨会话共享。
const localPreviews = new WeakMap<AttachmentRef, Blob>();
export function takeLocalPreview(file: AttachmentRef) {
  const blob = localPreviews.get(file);
  localPreviews.delete(file);
  return blob;
}

export interface UploadOptions {
  localPreview?: boolean;
  originalImage?: boolean;
  onProgress?: (pct: number) => void;
  signal?: AbortSignal;
}

async function encodeImage(file: File, opts: UploadOptions, signal: AbortSignal) {
  signal.throwIfAborted();
  const img = await createImageBitmap(file).catch(() => {
    throw new Error('浏览器无法读取这张图片');
  });
  try {
    const mime = file.type === 'image/png' ? 'image/png' : 'image/jpeg';
    function resize(max: number) {
      const canvas = document.createElement('canvas');
      [canvas.width, canvas.height] = dimensions(img.width, img.height, max);
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('无法压缩图片');
      // 只将像素绘入 Canvas 再编码，避免将原文件的 EXIF 与定位信息一并上传。
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      return new Promise<Blob>((ok, fail) =>
        canvas.toBlob((b) => (b ? ok(b) : fail(new Error('图片编码失败'))), mime, 0.82),
      );
    }
    signal.throwIfAborted();
    const needsThumbnail = Math.max(img.width, img.height) > 320;
    // 原图仅用于上传，本地预览始终来自 Canvas 重新编码的像素。
    const [compressed, small] = await Promise.all([
      opts.originalImage ? undefined : resize(1280),
      needsThumbnail || (opts.originalImage && opts.localPreview) ? resize(320) : undefined,
    ]);
    return {
      main: compressed ?? file,
      small: needsThumbnail ? small : undefined,
      preview: opts.localPreview ? small ?? compressed : undefined,
    };
  } finally {
    img.close();
  }
}

// 保留主图/缩略图 85:15 权重；四舍五入不能让未完成的上传显示 100%。
function aggregateProgress(weights: number[], opts: UploadOptions) {
  const values = weights.map(() => 0);
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  return (index: number) => (pct: number) => {
    if (!opts.onProgress || opts.signal?.aborted) return;
    values[index] = Math.max(values[index]!, pct);
    const sum = values.reduce((n, value, i) => n + value * weights[i]!, 0);
    opts.onProgress(sum === total * 100 ? 100 : Math.min(99, Math.round(sum / total)));
  };
}

async function uploadImages(files: File[], opts: UploadOptions = {}): Promise<ImageItem[]> {
  const controller = new AbortController();
  const signal = opts.signal ? AbortSignal.any([opts.signal, controller.signal]) : controller.signal;
  const progress = aggregateProgress(files.map(() => 1), { ...opts, signal });
  const attachments: ImageItem[] = [];
  let next = 0;
  async function worker() {
    while (next < files.length) {
      const index = next++;
      const file = files[index]!;
      const { main, small, preview } = await encodeImage(file, opts, signal);
      signal.throwIfAborted();
      const onProgress = progress(index);
      if (!small) {
        const ref = await uploadEncrypted(api, main, file.name, { signal, onProgress });
        if (preview) localPreviews.set(ref, preview);
        attachments[index] = ref;
        continue;
      }
      const part = aggregateProgress([85, 15], { signal, onProgress });
      const [ref, thumbnail] = await Promise.all([
        uploadEncrypted(api, main, file.name, { signal, onProgress: part(0) }),
        uploadEncrypted(api, small, small.type === 'image/png' ? 'thumb.png' : 'thumb.jpg', {
          signal,
          onProgress: part(1),
        }),
      ]);
      if (preview) localPreviews.set(thumbnail, preview);
      attachments[index] = { ...ref, thumbnail };
    }
  }
  try {
    // 同时最多解码两张、上传四个附件，按选择顺序写回。
    await Promise.all([worker(), worker()]);
    signal.throwIfAborted();
    return attachments;
  } catch (error) {
    controller.abort();
    throw error;
  }
}

export function isRasterImage(file: File): boolean {
  return file.type.startsWith('image/') && file.type !== 'image/svg+xml';
}

export async function upload(
  file: File,
  text?: string,
  opts?: UploadOptions,
): Promise<MediaPayload> {
  const caption = text?.trim() || undefined;
  if (file.type.startsWith('video/'))
    return {
      type: 'video',
      attachment: await uploadEncrypted(api, file, file.name, {
        onProgress: opts?.onProgress,
        signal: opts?.signal,
      }),
      ...(caption ? { text: caption } : {}),
    };
  if (isRasterImage(file)) {
    return {
      type: 'image',
      attachment: (await uploadImages([file], opts))[0]!,
      ...(caption ? { text: caption } : {}),
    };
  }
  const attachment = await uploadEncrypted(api, file, file.name || '未命名文件', {
    onProgress: opts?.onProgress,
    signal: opts?.signal,
  });
  return {
    type: 'file',
    attachment,
    ...(caption ? { text: caption } : {}),
  };
}

export async function uploadFiles(
  files: File[],
  text?: string,
  opts?: UploadOptions,
): Promise<MediaPayload> {
  if (files.length === 0) throw new Error('未选择文件');
  if (files.length === 1) return upload(files[0]!, text, opts);
  if (files.length > 10) throw new Error('一次最多发送 10 张相册图片');
  if (!files.every(isRasterImage)) {
    throw new Error('多文件合集仅支持同时发送多张图片（最多 10 张）');
  }
  const caption = text?.trim() || undefined;
  const attachments = await uploadImages(files, opts);
  return {
    type: 'album',
    attachments,
    ...(caption ? { text: caption } : {}),
  };
}

export async function uploadVoice(
  blob: Blob,
  duration: number,
  waveform: number[],
  opts?: UploadOptions,
): Promise<VoicePayload> {
  const ext = blob.type.includes('mp4') ? 'm4a' : blob.type.includes('ogg') ? 'ogg' : 'webm';
  const attachment = await uploadEncrypted(api, blob, `voice.${ext}`, {
    onProgress: opts?.onProgress,
    signal: opts?.signal,
  });
  const normalized = waveform
    .slice(0, 64)
    .map((v) => Math.max(0, Math.min(1, v > 1 ? v / 100 : v)));
  return {
    type: 'voice',
    attachment: {
      ...attachment,
      duration: Math.max(0.5, Number(duration.toFixed(1))),
    },
    ...(normalized.length > 0 ? { waveform: normalized } : {}),
  };
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1048576) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1073741824) return `${(bytes / 1048576).toFixed(2)} MB`;
  return `${(bytes / 1073741824).toFixed(2)} GB`;
}

function formatDuration(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${m}:${String(rem).padStart(2, '0')}`;
}

function pickFileIcon(name: string) {
  const lower = name.toLowerCase();
  if (/\.(zip|rar|7z|tar|gz|bz2)$/.test(lower)) return FileArchive;
  if (/\.(xls|xlsx|csv|ods)$/.test(lower)) return FileSpreadsheet;
  if (/\.(ts|tsx|js|jsx|py|go|rs|java|c|cpp|h|json|yaml|yml|md|html|css|sh|sql)$/.test(lower))
    return FileCode2;
  if (/\.(pdf|doc|docx|txt|rtf|ppt|pptx)$/.test(lower)) return FileText;
  return FileIcon;
}

async function fetchDecryptedBlob(file: AttachmentRef, signal: AbortSignal): Promise<Blob> {
  const stream = await downloadEncrypted(api, file, signal);
  const body = stream.pipeThrough(new TransformStream(), { signal });
  const blob = await new Response(body).blob();
  return blob.slice(0, blob.size, file.mime || 'application/octet-stream');
}

function triggerDownload(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

/**
 * 供右键菜单调用：解密并下载单张图片或视频
 */
export async function downloadVisualMedia(media: VisualMedia): Promise<void> {
  const controller = new AbortController();
  const blob = await fetchDecryptedBlob(media.attachment, controller.signal);
  const ext =
    media.attachment.mime.split('/')[1]?.replace(/[^a-z0-9]/gi, '') ||
    (media.type === 'video' ? 'mp4' : 'jpg');
  const name =
    media.attachment.filename || `seplex-${media.attachment.attachmentId.slice(0, 8)}.${ext}`;
  triggerDownload(blob, name);
}

/**
 * 供右键菜单调用：解密图片并转为 PNG 写入系统剪贴板
 */
export async function copyVisualImageToClipboard(media: Extract<Payload, { type: 'image' }>): Promise<void> {
  if (typeof ClipboardItem === 'undefined' || !navigator.clipboard?.write) {
    throw new Error('当前浏览器不支持直接复制图片到剪贴板');
  }
  const controller = new AbortController();
  const blob = await fetchDecryptedBlob(media.attachment, controller.signal);
  let pngBlob: Blob = blob;
  if (blob.type !== 'image/png') {
    const bmp = await createImageBitmap(blob);
    try {
      const canvas = document.createElement('canvas');
      canvas.width = bmp.width;
      canvas.height = bmp.height;
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('无法转换图片格式');
      ctx.drawImage(bmp, 0, 0);
      pngBlob = await new Promise<Blob>((ok, fail) =>
        canvas.toBlob((b) => (b ? ok(b) : fail(new Error('图片编码失败'))), 'image/png'),
      );
    } finally {
      bmp.close();
    }
  }
  await navigator.clipboard.write([new ClipboardItem({ 'image/png': pngBlob })]);
}

function Asset({
  media,
  preview = false,
  square = false,
  expand,
  onReady,
  concealed = false,
  transformStyle,
  interactive = false,
  onToggleZoom,
}: {
  media: VisualMedia;
  preview?: boolean;
  square?: boolean;
  expand?: () => void;
  onReady?: () => void;
  concealed?: boolean;
  transformStyle?: React.CSSProperties;
  interactive?: boolean;
  onToggleZoom?: () => void;
}) {
  const file =
    (preview && media.type === 'image' && media.attachment.thumbnail) || media.attachment;
  const box = useRef<HTMLDivElement>(null),
    [url, set] = useState(''),
    [error, fail] = useState(false),
    [attempt, retry] = useState(0);

  useEffect(() => {
    let active = true,
      objectUrl = '';
    const controller = new AbortController();
    const observer = preview
      ? new IntersectionObserver(
          (entries) => {
            if (!entries.some((e) => e.isIntersecting)) return;
            observer?.disconnect();
            void load();
          },
          { rootMargin: '150px' },
        )
      : null;
    async function load() {
      try {
        const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(120000)]);
        if (!active) return;
        const local = preview ? takeLocalPreview(file) : undefined;
        const blob = local ?? (await fetchDecryptedBlob(file, signal));
        if (!active) return;
        if (!/^(image\/(jpeg|png|webp|gif|avif)|video\/[a-z0-9.+-]+)$/i.test(file.mime))
          throw new Error('不支持的媒体格式');
        objectUrl = URL.createObjectURL(blob);
        if (!objectUrl.startsWith('blob:') || /["'&<>]/.test(objectUrl)) {
          URL.revokeObjectURL(objectUrl);
          objectUrl = '';
          throw new Error('无效的媒体预览地址');
        }
        set(objectUrl);
      } catch {
        if (active) fail(true);
      }
    }
    if (observer) observer.observe(box.current!);
    else void load();
    return () => {
      active = false;
      controller.abort();
      observer?.disconnect();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [file, attempt]);

  const [decoded, ready] = useState('');
  useEffect(() => {
    if (!url || decoded === url || !onReady) return;
    const timer = setTimeout(() => fail(true), 30000);
    return () => clearTimeout(timer);
  }, [url, decoded, !!onReady]);

  function loaded() {
    ready(url);
    onReady?.();
  }

  const style = square
    ? 'size-full object-cover'
    : preview
      ? 'max-h-72 max-w-full rounded-[12px] object-contain'
      : concealed
        ? 'invisible absolute size-px'
        : interactive
          ? 'max-h-[78dvh] max-w-[90vw] select-none rounded-xl object-contain'
          : 'max-h-[78dvh] max-w-full cursor-zoom-in rounded-xl object-contain transition-transform duration-200';

  return (
    <div
      ref={box}
      className={
        square
          ? 'grid size-full place-items-center overflow-hidden rounded-xl bg-muted/70 text-xs'
          : 'grid min-h-20 min-w-0 place-items-center text-sm'
      }
    >
      {error ? (
        <Button
          variant="outline"
          className="h-8 rounded-lg px-2 text-xs"
          onClick={(e) => {
            e.stopPropagation();
            set('');
            fail(false);
            retry((n) => n + 1);
          }}
        >
          <RotateCcw size={13} />
          {square ? '重试' : '加载失败，重试'}
        </Button>
      ) : !url ? (
        square ? (
          <div className="size-full animate-pulse bg-muted" />
        ) : (
          <div className="flex h-36 w-52 animate-pulse items-center justify-center rounded-[12px] bg-black/8 text-xs text-muted-foreground dark:bg-white/8">
            加载中…
          </div>
        )
      ) : media.type === 'image' ? (
        expand ? (
          <button
            type="button"
            aria-label="放大图片"
            className={
              square
                ? 'group/img relative size-full overflow-hidden'
                : 'group/img relative min-w-0 overflow-hidden rounded-[12px]'
            }
            onClick={expand}
          >
            <img src={url} alt="图片消息" className={style} onError={() => fail(true)} />
            {!square && (
              <span
                aria-hidden="true"
                className="pointer-events-none absolute top-2 right-2 grid size-7 place-items-center rounded-full bg-black/50 text-white opacity-0 backdrop-blur-sm transition-opacity group-hover/img:opacity-100"
              >
                <Expand size={13} />
              </span>
            )}
          </button>
        ) : (
          <img
            src={url}
            alt="图片消息"
            draggable={false}
            style={transformStyle}
            className={style}
            onDoubleClick={onToggleZoom}
            onLoad={loaded}
            onError={() => fail(true)}
          />
        )
      ) : (
        <video
          className={style}
          src={url}
          controls={!concealed}
          playsInline
          preload={onReady ? 'auto' : 'metadata'}
          onLoadedData={loaded}
          onError={() => fail(true)}
        />
      )}
    </div>
  );
}

/**
 * 增强 Lightbox：支持全会话多图左右切换、滚轮无级缩放（0.5x–4x）、放大拖拽平移、90° 旋转与原文件解密下载。
 */
function LightboxModal({
  items,
  initialIndex = 0,
  onClose,
}: {
  items: VisualMedia[];
  initialIndex?: number;
  onClose: () => void;
}) {
  const [index, setIndex] = useState(initialIndex);
  const [scale, setScale] = useState(1);
  const [rotation, setRotation] = useState(0);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [dragging, setDragging] = useState(false);
  const dragOrigin = useRef<{ x: number; y: number; px: number; py: number } | null>(null);
  const [downloading, setDownloading] = useState(false);
  const current = items[index] ?? items[0];

  function resetTransform() {
    setScale(1);
    setRotation(0);
    setPan({ x: 0, y: 0 });
  }

  useEffect(() => {
    resetTransform();
  }, [index]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (items.length > 1) {
        if (e.key === 'ArrowLeft') setIndex((i) => (i - 1 + items.length) % items.length);
        else if (e.key === 'ArrowRight') setIndex((i) => (i + 1) % items.length);
      }
      if (e.key === '+' || e.key === '=') {
        setScale((s) => Math.min(4, Number((s + 0.25).toFixed(2))));
      } else if (e.key === '-') {
        setScale((s) => {
          const next = Math.max(0.5, Number((s - 0.25).toFixed(2)));
          if (next <= 1) setPan({ x: 0, y: 0 });
          return next;
        });
      } else if (e.key === '0') {
        resetTransform();
      } else if (e.key.toLowerCase() === 'r') {
        setRotation((r) => (r + 90) % 360);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [items.length]);

  if (!current) return null;

  async function downloadCurrent() {
    if (!current || downloading) return;
    setDownloading(true);
    try {
      const controller = new AbortController();
      const blob = await fetchDecryptedBlob(current.attachment, controller.signal);
      const ext =
        current.attachment.mime.split('/')[1]?.replace(/[^a-z0-9]/gi, '') ||
        (current.type === 'video' ? 'mp4' : 'jpg');
      triggerDownload(blob, `seplex-${current.attachment.attachmentId.slice(0, 8)}.${ext}`);
    } catch {
      // 忽略取消或失败
    } finally {
      setDownloading(false);
    }
  }

  const transformed = scale !== 1 || rotation !== 0 || pan.x !== 0 || pan.y !== 0;

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        className="h-dvh max-h-dvh w-full max-w-none grid-cols-[minmax(0,1fr)] grid-rows-[auto_1fr] rounded-none border-0 bg-black/92 p-4 pt-[max(1rem,env(safe-area-inset-top))] text-white shadow-none [&_button]:text-white/85 [&_button:hover]:bg-white/12"
        onClick={(e) => {
          if (e.target === e.currentTarget) onClose();
        }}
      >
        <div className="flex items-center justify-between gap-3 pr-10">
          <DialogTitle className="text-sm font-medium text-white/90">
            {current.type === 'image' ? '原图预览' : '视频播放'}
            {items.length > 1 && (
              <span className="ml-2 text-xs text-white/60 tabular-nums">
                {index + 1} / {items.length}
              </span>
            )}
            {current.type === 'image' && (
              <span className="ml-2 text-xs text-white/55 tabular-nums">
                {Math.round(scale * 100)}%
                {rotation !== 0 ? ` · ${rotation}°` : ''}
              </span>
            )}
          </DialogTitle>
          <div className="flex items-center gap-1">
            {current.type === 'image' && (
              <>
                <Button
                  type="button"
                  variant="ghost"
                  aria-label="缩小"
                  title="缩小 (-)"
                  className="size-8.5 min-h-0 min-w-0 rounded-full p-0"
                  onClick={() =>
                    setScale((s) => {
                      const next = Math.max(0.5, Number((s - 0.25).toFixed(2)));
                      if (next <= 1) setPan({ x: 0, y: 0 });
                      return next;
                    })
                  }
                >
                  <ZoomOut size={17} />
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  aria-label="放大"
                  title="放大 (+)"
                  className="size-8.5 min-h-0 min-w-0 rounded-full p-0"
                  onClick={() => setScale((s) => Math.min(4, Number((s + 0.25).toFixed(2))))}
                >
                  <ZoomIn size={17} />
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  aria-label="顺时针旋转 90°"
                  title="顺时针旋转 90° (R)"
                  className="size-8.5 min-h-0 min-w-0 rounded-full p-0"
                  onClick={() => setRotation((r) => (r + 90) % 360)}
                >
                  <RotateCw size={16.5} />
                </Button>
                {transformed && (
                  <Button
                    type="button"
                    variant="ghost"
                    aria-label="重置视图"
                    title="重置缩放与旋转 (0)"
                    className="size-8.5 min-h-0 min-w-0 rounded-full p-0"
                    onClick={resetTransform}
                  >
                    <RotateCcw size={16} />
                  </Button>
                )}
              </>
            )}
            <Button
              type="button"
              variant="ghost"
              aria-label="下载原文件"
              title="下载原文件"
              disabled={downloading}
              className="size-8.5 min-h-0 min-w-0 rounded-full p-0"
              onClick={() => void downloadCurrent()}
            >
              {downloading ? (
                <Loader2 size={17} className="animate-spin" />
              ) : (
                <Download size={17} />
              )}
            </Button>
          </div>
        </div>
        <DialogDescription className="sr-only">
          滚轮缩放、放大后拖拽移动、按 R 旋转、按 Esc 或点击空白处关闭
        </DialogDescription>

        <div
          className={cn(
            'relative flex min-h-0 min-w-0 items-center justify-center overflow-hidden',
            current.type === 'image' && (scale > 1 ? (dragging ? 'cursor-grabbing' : 'cursor-grab') : 'cursor-zoom-in'),
          )}
          onWheel={(e) => {
            if (current.type !== 'image') return;
            e.preventDefault();
            const delta = e.deltaY < 0 ? 0.2 : -0.2;
            setScale((s) => {
              const next = Math.max(0.5, Math.min(4, Number((s + delta).toFixed(2))));
              if (next <= 1) setPan({ x: 0, y: 0 });
              return next;
            });
          }}
          onPointerDown={(e) => {
            if (current.type !== 'image' || scale <= 1 || e.button !== 0) return;
            if ((e.target as HTMLElement | null)?.closest('button')) return;
            e.currentTarget.setPointerCapture(e.pointerId);
            setDragging(true);
            dragOrigin.current = { x: e.clientX, y: e.clientY, px: pan.x, py: pan.y };
          }}
          onPointerMove={(e) => {
            if (!dragOrigin.current) return;
            setPan({
              x: dragOrigin.current.px + (e.clientX - dragOrigin.current.x),
              y: dragOrigin.current.py + (e.clientY - dragOrigin.current.y),
            });
          }}
          onPointerUp={() => {
            dragOrigin.current = null;
            setDragging(false);
          }}
          onPointerCancel={() => {
            dragOrigin.current = null;
            setDragging(false);
          }}
        >
          {items.length > 1 && (
            <button
              type="button"
              aria-label="上一张"
              onClick={(e) => {
                e.stopPropagation();
                setIndex((i) => (i - 1 + items.length) % items.length);
              }}
              className="fixed top-1/2 left-4 z-10 grid size-10 -translate-y-1/2 place-items-center rounded-full bg-white/12 text-white backdrop-blur-md transition-colors hover:bg-white/24"
            >
              <ChevronLeft size={22} />
            </button>
          )}

          <div className="m-auto min-w-0 max-w-full">
            <Asset
              key={current.attachment.attachmentId}
              media={current}
              interactive={current.type === 'image'}
              transformStyle={
                current.type === 'image'
                  ? {
                      transform: `translate3d(${pan.x}px, ${pan.y}px, 0) scale(${scale}) rotate(${rotation}deg)`,
                      transition: dragging ? 'none' : 'transform 160ms ease-out',
                    }
                  : undefined
              }
              onToggleZoom={
                current.type === 'image'
                  ? () => {
                      if (scale > 1) {
                        setScale(1);
                        setPan({ x: 0, y: 0 });
                      } else {
                        setScale(2);
                      }
                    }
                  : undefined
              }
            />
          </div>

          {items.length > 1 && (
            <button
              type="button"
              aria-label="下一张"
              onClick={(e) => {
                e.stopPropagation();
                setIndex((i) => (i + 1) % items.length);
              }}
              className="fixed top-1/2 right-4 z-10 grid size-10 -translate-y-1/2 place-items-center rounded-full bg-white/12 text-white backdrop-blur-md transition-colors hover:bg-white/24"
            >
              <ChevronRight size={22} />
            </button>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

/**
 * 任意加密文件卡片（聊天消息气泡与右侧栏共享文件通用）
 */
export function FileCard({
  file,
  inverse = false,
  compact = false,
}: {
  file: FilePayload;
  inverse?: boolean;
  compact?: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState(false);
  const fileName = file.attachment.filename || '未命名文件';
  const fileSize = file.attachment.size;
  const Icon = pickFileIcon(fileName);
  const ext = fileName.includes('.') ? fileName.split('.').pop()?.toUpperCase().slice(0, 6) : '';

  async function download(e: React.MouseEvent) {
    e.stopPropagation();
    if (busy) return;
    setBusy(true);
    setError(false);
    try {
      const controller = new AbortController();
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(180000)]);
      const blob = await fetchDecryptedBlob(file.attachment, signal);
      triggerDownload(blob, fileName);
      setDone(true);
      setTimeout(() => setDone(false), 2200);
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }

  return (
    <button
      type="button"
      onClick={(e) => void download(e)}
      onDoubleClick={(e) => e.stopPropagation()}
      className={cn(
        'flex w-full min-w-[210px] max-w-[300px] items-center gap-3 rounded-xl text-left transition-colors',
        compact
          ? 'border border-border/70 bg-muted/35 p-2.5 hover:bg-muted/65'
          : inverse
            ? 'bg-white/12 px-2.5 py-2 hover:bg-white/18'
            : 'bg-muted/65 px-2.5 py-2 hover:bg-muted',
      )}
    >
      <span
        className={cn(
          'grid size-10 shrink-0 place-items-center rounded-xl',
          inverse
            ? 'bg-white/20 text-white'
            : 'bg-primary/14 text-primary',
        )}
      >
        {busy ? (
          <Loader2 size={18} className="animate-spin" />
        ) : done ? (
          <Check size={18} />
        ) : (
          <Icon size={19} />
        )}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[13.5px] font-medium">{fileName}</span>
        <span
          className={cn(
            'mt-0.5 block text-[11.5px] tabular-nums',
            error
              ? 'text-destructive'
              : inverse
                ? 'text-white/75'
                : 'text-muted-foreground',
          )}
        >
          {error
            ? '下载失败，点击重试'
            : `${formatBytes(fileSize)}${ext ? ` · ${ext}` : ''}${busy ? ' · 解密下载中…' : done ? ' · 已保存' : ''}`}
        </span>
      </span>
      <span
        aria-hidden="true"
        className={cn(
          'grid size-7 shrink-0 place-items-center rounded-full',
          inverse ? 'text-white/80' : 'text-muted-foreground',
        )}
      >
        <Download size={15} />
      </span>
    </button>
  );
}

/**
 * 音频文件内联播放器（委托全局 AudioBar 播放，切会话/滚动不断流，支持进度拖动与解密下载）
 */
export function AudioFileCard({
  file,
  inverse = false,
  compact = false,
  audioMeta,
}: {
  file: FilePayload;
  inverse?: boolean;
  compact?: boolean;
  audioMeta?: { roomKey?: string; messageId?: string; senderName?: string };
}) {
  const audio = useGlobalAudio();
  const [downloading, setDownloading] = useState(false);
  const [dlError, setDlError] = useState(false);
  const fileName = file.attachment.filename || '音频文件';
  const trackId = `audio:${file.attachment.attachmentId}`;
  const isCurrent = audio.track?.trackId === trackId;
  const playing = isCurrent && audio.playing;
  const loading = isCurrent && audio.loading;
  const error = dlError || (isCurrent && audio.error);
  const currentSec = isCurrent ? audio.currentTime : 0;
  const durationSec = isCurrent ? audio.duration : 0;

  function togglePlay(e: React.MouseEvent) {
    e.stopPropagation();
    void globalAudio.toggle({
      trackId,
      title: fileName,
      subtitle: audioMeta?.senderName,
      kind: 'audio',
      roomKey: audioMeta?.roomKey,
      messageId: audioMeta?.messageId,
      attachment: file.attachment,
    });
  }

  async function download(e: React.MouseEvent) {
    e.stopPropagation();
    if (downloading) return;
    setDownloading(true);
    setDlError(false);
    try {
      const controller = new AbortController();
      const blob = await fetchDecryptedBlob(file.attachment, controller.signal);
      triggerDownload(blob, fileName);
    } catch {
      setDlError(true);
    } finally {
      setDownloading(false);
    }
  }

  const ratio = durationSec > 0 ? Math.min(100, (currentSec / durationSec) * 100) : 0;

  return (
    <div
      onDoubleClick={(e) => e.stopPropagation()}
      className={cn(
        'flex w-full min-w-[232px] max-w-[310px] items-center gap-2.5 rounded-xl',
        compact
          ? 'border border-border/70 bg-muted/35 p-2.5'
          : inverse
            ? 'bg-white/12 px-2.5 py-2'
            : 'bg-muted/65 px-2.5 py-2',
      )}
    >
      <button
        type="button"
        aria-label={playing ? `暂停 ${fileName}` : `播放 ${fileName}`}
        onClick={togglePlay}
        className={cn(
          'grid size-10 shrink-0 place-items-center rounded-full transition-transform active:scale-95',
          inverse ? 'bg-white text-primary' : 'bg-primary text-primary-foreground',
        )}
      >
        {loading ? (
          <Loader2 size={17} className="animate-spin" />
        ) : playing ? (
          <Pause size={17} />
        ) : (
          <Play size={17} className="ml-0.5" />
        )}
      </button>

      <div className="min-w-0 flex-1 space-y-1">
        <div className="flex items-center gap-1.5">
          <Headphones
            size={12.5}
            className={cn('shrink-0', inverse ? 'text-white/75' : 'text-primary')}
          />
          <span className="truncate text-[13px] font-medium" title={fileName}>
            {fileName}
          </span>
        </div>
        <div className="flex items-center gap-2">
          <input
            type="range"
            aria-label="音频播放进度"
            min={0}
            max={100}
            step={0.5}
            value={ratio}
            disabled={!isCurrent || durationSec <= 0}
            onClick={(e) => e.stopPropagation()}
            onChange={(e) => {
              if (!isCurrent || durationSec <= 0) return;
              globalAudio.seekRatio(Number(e.target.value) / 100);
            }}
            className={cn(
              'h-1.5 min-w-0 flex-1 cursor-pointer accent-primary',
              inverse && 'accent-white',
            )}
          />
        </div>
        <div
          className={cn(
            'flex items-center justify-between text-[11px] tabular-nums',
            error ? 'text-destructive' : inverse ? 'text-white/75' : 'text-muted-foreground',
          )}
        >
          <span>
            {error
              ? '音频加载失败'
              : durationSec > 0
                ? `${formatDuration(currentSec)} / ${formatDuration(durationSec)}`
                : formatBytes(file.attachment.size)}
          </span>
          {durationSec > 0 && <span>{formatBytes(file.attachment.size)}</span>}
        </div>
      </div>

      <button
        type="button"
        aria-label={`下载 ${fileName}`}
        title="下载音频"
        disabled={downloading}
        onClick={(e) => void download(e)}
        className={cn(
          'grid size-7.5 shrink-0 place-items-center rounded-full transition-colors',
          inverse
            ? 'text-white/80 hover:bg-white/15 hover:text-white'
            : 'text-muted-foreground hover:bg-muted hover:text-foreground',
        )}
      >
        {downloading ? <Loader2 size={14} className="animate-spin" /> : <Download size={14.5} />}
      </button>
    </div>
  );
}

/**
 * 语音消息波形播放器（委托全局 AudioBar 播放，支持 1x / 1.5x / 2x 与进度点选）
 */
export function VoicePlayer({
  voice,
  inverse = false,
  audioMeta,
}: {
  voice: VoicePayload;
  inverse?: boolean;
  audioMeta?: { roomKey?: string; messageId?: string; senderName?: string };
}) {
  const audio = useGlobalAudio();
  const trackId = `voice:${voice.attachment.attachmentId}`;
  const isCurrent = audio.track?.trackId === trackId;
  const loading = isCurrent && audio.loading;
  const playing = isCurrent && audio.playing;
  const error = isCurrent && audio.error;
  const totalDuration =
    isCurrent && audio.duration > 0 ? audio.duration : (voice.attachment.duration ?? 1);
  const currentSec = isCurrent ? audio.currentTime : 0;
  const progress = totalDuration > 0 ? Math.min(1, currentSec / totalDuration) : 0;
  const speed = audio.speed;

  const bars =
    voice.waveform && voice.waveform.length >= 8
      ? voice.waveform.slice(0, 28).map((v) => Math.round(v <= 1 ? v * 100 : v))
      : Array.from({ length: 28 }, (_, i) => 24 + ((i * 37) % 66));

  function togglePlay(e: React.MouseEvent) {
    e.stopPropagation();
    void globalAudio.toggle({
      trackId,
      title: audioMeta?.senderName ? `${audioMeta.senderName} 的语音消息` : '语音消息',
      kind: 'voice',
      roomKey: audioMeta?.roomKey,
      messageId: audioMeta?.messageId,
      attachment: voice.attachment,
      fallbackDuration: voice.attachment.duration ?? 1,
    });
  }

  function seek(ratio: number, e: React.MouseEvent) {
    e.stopPropagation();
    if (!isCurrent) return;
    globalAudio.seekRatio(ratio);
  }

  function cycleSpeed(e: React.MouseEvent) {
    e.stopPropagation();
    globalAudio.cycleSpeed();
  }

  return (
    <div
      className="flex min-w-[216px] max-w-[280px] items-center gap-2.5 py-0.5"
      onDoubleClick={(e) => e.stopPropagation()}
    >
      <button
        type="button"
        aria-label={playing ? '暂停语音' : '播放语音'}
        onClick={togglePlay}
        className={cn(
          'grid size-10 shrink-0 place-items-center rounded-full transition-transform active:scale-95',
          inverse
            ? 'bg-white text-primary'
            : 'bg-primary text-primary-foreground',
        )}
      >
        {loading ? (
          <Loader2 size={17} className="animate-spin" />
        ) : playing ? (
          <Pause size={17} />
        ) : (
          <Play size={17} className="ml-0.5" />
        )}
      </button>

      <div className="min-w-0 flex-1 space-y-1">
        <div
          className="flex h-6 items-end gap-[2.5px]"
          role="slider"
          aria-label="语音播放进度"
          aria-valuemin={0}
          aria-valuemax={Math.round(totalDuration)}
          aria-valuenow={Math.round(currentSec)}
        >
          {bars.map((v, i) => {
            const ratio = (i + 1) / bars.length;
            const active = ratio <= progress;
            const heightPct = Math.max(18, Math.min(100, v));
            return (
              <button
                key={i}
                type="button"
                tabIndex={-1}
                onClick={(e) => seek(i / bars.length, e)}
                style={{ height: `${heightPct}%` }}
                className={cn(
                  'w-[3px] flex-1 rounded-full transition-colors',
                  active
                    ? inverse
                      ? 'bg-white'
                      : 'bg-primary'
                    : inverse
                      ? 'bg-white/38'
                      : 'bg-muted-foreground/35',
                )}
              />
            );
          })}
        </div>
        <div className="flex items-center justify-between gap-2 text-[11px] tabular-nums">
          <span className={inverse ? 'text-white/80' : 'text-muted-foreground'}>
            {error
              ? '播放失败'
              : playing || currentSec > 0
                ? `${formatDuration(currentSec)} / ${formatDuration(totalDuration)}`
                : formatDuration(totalDuration)}
          </span>
          <button
            type="button"
            onClick={cycleSpeed}
            title="切换播放倍速"
            className={cn(
              'rounded-full px-1.5 py-0.5 text-[10.5px] font-semibold transition-colors',
              inverse
                ? 'bg-white/18 text-white hover:bg-white/28'
                : 'bg-muted text-foreground hover:bg-muted-foreground/20',
            )}
          >
            {speed}x
          </button>
        </div>
      </div>
    </div>
  );
}

/**
 * 右侧详情栏分类媒体视图复用的图片网格单元与视频卡片
 */
export function MediaTile({ media, square = false }: { media: VisualMedia; square?: boolean }) {
  const [open, show] = useState(false);
  return (
    <>
      <div className={square ? 'aspect-square w-full' : 'w-full'}>
        <Asset media={media} preview square={square} expand={() => show(true)} />
      </div>
      {open && <LightboxModal items={[media]} onClose={() => show(false)} />}
    </>
  );
}

export function Content({
  payload,
  onReady,
  concealed = false,
  inverse = false,
  inlineTail,
  highlight = '',
  gallery,
  audioMeta,
}: {
  payload: Payload;
  onReady?: () => void;
  concealed?: boolean;
  inverse?: boolean;
  inlineTail?: React.ReactNode;
  highlight?: string;
  gallery?: ConversationGallery;
  audioMeta?: { roomKey?: string; messageId?: string; senderName?: string };
}) {
  const [lightbox, setLightbox] = useState<{ items: VisualMedia[]; index: number } | null>(null);

  function openGalleryAt(localItems: VisualMedia[], localIdx: number) {
    const target = localItems[localIdx];
    if (gallery && target) {
      const globalIdx = gallery.findIndex(target.attachment.attachmentId);
      if (globalIdx >= 0) {
        setLightbox({ items: gallery.items, index: globalIdx });
        return;
      }
    }
    setLightbox({ items: localItems, index: localIdx });
  }

  if (payload.type === 'text') {
    return (
      <Markdown
        text={payload.text}
        inverse={inverse}
        inlineTail={inlineTail}
        highlight={highlight}
      />
    );
  }

  if (payload.type === 'file') {
    return (
      <div className="space-y-1.5">
        {isAudioFilePayload(payload) ? (
          <AudioFileCard file={payload} inverse={inverse} audioMeta={audioMeta} />
        ) : (
          <FileCard file={payload} inverse={inverse} />
        )}
        {payload.text && (
          <div className="text-[15px] leading-[1.48]">
            <Markdown text={payload.text} inverse={inverse} highlight={highlight} />
          </div>
        )}
      </div>
    );
  }

  if (payload.type === 'voice') {
    return <VoicePlayer voice={payload} inverse={inverse} audioMeta={audioMeta} />;
  }

  if (payload.type === 'album') {
    const items: VisualMedia[] = payload.attachments.map((attachment) => ({
      type: 'image',
      attachment,
    }));
    const count = items.length;
    const gridCols = count === 2 || count === 4 ? 'grid-cols-2' : count === 3 ? 'grid-cols-2' : 'grid-cols-3';
    return (
      <div className="grid w-fit max-w-full gap-1.5">
        <div className={cn('grid w-[min(20rem,74vw)] gap-1 overflow-hidden rounded-[12px]', gridCols)}>
          {items.map((item, idx) => (
            <div
              key={item.attachment.attachmentId}
              className={cn(
                'overflow-hidden',
                count === 3 && idx === 0 ? 'col-span-2 aspect-[16/9]' : 'aspect-square',
              )}
            >
              <Asset
                media={item}
                preview
                square
                expand={() => openGalleryAt(items, idx)}
              />
            </div>
          ))}
        </div>
        {payload.text && (
          <div className="w-full px-2 pt-0.5 text-[15px] leading-[1.48]">
            <Markdown text={payload.text} inverse={inverse} highlight={highlight} />
          </div>
        )}
        {lightbox && (
          <LightboxModal
            items={lightbox.items}
            initialIndex={lightbox.index}
            onClose={() => setLightbox(null)}
          />
        )}
      </div>
    );
  }

  // 单图或单视频
  if (onReady)
    return (
      <div className="space-y-2">
        <Asset media={payload} onReady={onReady} concealed={concealed} />
        {!concealed && payload.text && <Markdown text={payload.text} inverse={inverse} />}
      </div>
    );

  return (
    <div className="relative grid w-fit max-w-full justify-items-start gap-1.5">
      <Asset media={payload} preview expand={() => openGalleryAt([payload], 0)} />
      {payload.type === 'video' && (
        <button
          type="button"
          className="inline-flex items-center gap-1 px-1.5 py-0.5 text-[11px] font-medium opacity-75 hover:opacity-100"
          onClick={() => openGalleryAt([payload], 0)}
        >
          <Expand size={11.5} />
          全屏播放
        </button>
      )}
      {payload.text && (
        <div className="w-full px-2 pt-0.5 text-[15px] leading-[1.48]">
          <Markdown text={payload.text} inverse={inverse} highlight={highlight} />
        </div>
      )}
      {lightbox && (
        <LightboxModal
          items={lightbox.items}
          initialIndex={lightbox.index}
          onClose={() => setLightbox(null)}
        />
      )}
    </div>
  );
}
