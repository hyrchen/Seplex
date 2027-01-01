import { useEffect, useRef, useState } from 'react';
import { Expand, RotateCcw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogTitle, DialogDescription } from '@/components/ui/dialog';
import { api } from '@/lib/device';
import { downloadEncrypted, uploadEncrypted, type Payload } from '@/core/messaging';
import { Markdown } from './Markdown';
import { dimensions } from './model';

export type MediaPayload = Exclude<Payload, { type: 'text' }>;

export async function upload(file: File, text?: string): Promise<MediaPayload> {
  const caption = text?.trim() || undefined;
  if (file.type.startsWith('video/'))
    return {
      type: 'video',
      attachment: await uploadEncrypted(api, file, file.name),
      ...(caption ? { text: caption } : {}),
    };
  if (!file.type.startsWith('image/') || file.type === 'image/svg+xml')
    throw new Error('请选择照片或视频');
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
    const main = await resize(1280),
      small = await resize(320);
    const ref = await uploadEncrypted(api, main, file.name),
      thumbnail = await uploadEncrypted(
        api,
        small,
        mime === 'image/png' ? 'thumb.png' : 'thumb.jpg',
      );
    return {
      type: 'image',
      attachment: { ...ref, thumbnail },
      ...(caption ? { text: caption } : {}),
    };
  } finally {
    img.close();
  }
}

function Asset({
  media,
  preview = false,
  square = false,
  expand,
  onReady,
  concealed = false,
}: {
  media: MediaPayload;
  preview?: boolean;
  square?: boolean;
  expand?: () => void;
  onReady?: () => void;
  concealed?: boolean;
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
        const stream = await downloadEncrypted(api, file, signal);
        if (!active) {
          await stream.cancel();
          return;
        }
        const body = stream.pipeThrough(new TransformStream(), { signal });
        const blob = await new Response(body).blob();
        if (!active) return;
        if (!/^(image\/(jpeg|png|webp|gif|avif)|video\/[a-z0-9.+-]+)$/i.test(file.mime))
          throw new Error('不支持的媒体格式');
        objectUrl = URL.createObjectURL(blob.slice(0, blob.size, file.mime));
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
        : 'max-h-[78dvh] max-w-full rounded-xl object-contain';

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
            className={style}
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
 * 右侧详情栏分类媒体视图复用的图片网格单元与视频卡片
 */
export function MediaTile({ media, square = false }: { media: MediaPayload; square?: boolean }) {
  const [open, show] = useState(false);
  return (
    <>
      <div className={square ? 'aspect-square w-full' : 'w-full'}>
        <Asset media={media} preview square={square} expand={() => show(true)} />
      </div>
      {open && (
        <Dialog open onOpenChange={show}>
          <DialogContent
            className="h-dvh max-h-dvh w-full max-w-none grid-cols-[minmax(0,1fr)] grid-rows-[auto_1fr] rounded-none border-0 bg-black/92 p-4 pt-[max(1rem,env(safe-area-inset-top))] text-white shadow-none [&_button]:text-white/80 [&_button:hover]:bg-white/10"
            onClick={(e) => {
              if (e.target === e.currentTarget) show(false);
            }}
          >
            <DialogTitle className="text-sm font-medium text-white/90">
              {media.type === 'image' ? '原图预览' : '视频播放'}
            </DialogTitle>
            <DialogDescription className="sr-only">按 Esc 或点击空白处关闭</DialogDescription>
            <div className="m-auto min-w-0 max-w-full">
              <Asset media={media} />
            </div>
          </DialogContent>
        </Dialog>
      )}
    </>
  );
}

export function Content({
  payload,
  onReady,
  concealed = false,
  inverse = false,
}: {
  payload: Payload;
  onReady?: () => void;
  concealed?: boolean;
  inverse?: boolean;
}) {
  const [open, show] = useState(false);

  if (payload.type === 'text') return <Markdown text={payload.text} inverse={inverse} />;
  if (onReady)
    return (
      <div className="space-y-2">
        <Asset media={payload} onReady={onReady} concealed={concealed} />
        {!concealed && payload.text && <Markdown text={payload.text} inverse={inverse} />}
      </div>
    );

  return (
    <div className="relative grid w-fit max-w-full justify-items-start gap-1.5">
      <Asset media={payload} preview expand={() => show(true)} />
      {payload.type === 'video' && (
        <button
          type="button"
          className="inline-flex items-center gap-1 px-1.5 py-0.5 text-[11px] font-medium opacity-75 hover:opacity-100"
          onClick={() => show(true)}
        >
          <Expand size={11.5} />
          全屏播放
        </button>
      )}
      {payload.text && (
        <div className="w-full px-2 pt-0.5 text-[15px] leading-[1.48]">
          <Markdown text={payload.text} inverse={inverse} />
        </div>
      )}
      {open && (
        <Dialog open onOpenChange={show}>
          <DialogContent
            className="h-dvh max-h-dvh w-full max-w-none grid-cols-[minmax(0,1fr)] grid-rows-[auto_1fr] rounded-none border-0 bg-black/92 p-4 pt-[max(1rem,env(safe-area-inset-top))] text-white shadow-none [&_button]:text-white/80 [&_button:hover]:bg-white/10"
            onClick={(e) => {
              if (e.target === e.currentTarget) show(false);
            }}
          >
            <DialogTitle className="text-sm font-medium text-white/90">
              {payload.type === 'image' ? '原图预览' : '视频播放'}
            </DialogTitle>
            <DialogDescription className="sr-only">按 Esc 或点击空白处关闭</DialogDescription>
            <div className="m-auto min-w-0 max-w-full">
              <Asset media={payload} />
            </div>
          </DialogContent>
        </Dialog>
      )}
    </div>
  );
}
