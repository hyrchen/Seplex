import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogTitle, DialogDescription } from '@/components/ui/dialog';
import { api } from '@/lib/device';
import { downloadEncrypted, uploadEncrypted, type Payload } from '@/core/messaging';
import { dimensions } from './model';

type MediaPayload = Exclude<Payload, { type: 'text' }>;
export async function upload(file: File): Promise<MediaPayload> {
  if (file.type.startsWith('video/'))
    return { type: 'video', attachment: await uploadEncrypted(api, file, file.name) };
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
    return { type: 'image', attachment: { ...ref, thumbnail } };
  } finally {
    img.close();
  }
}
function Asset({
  media,
  preview = false,
  expand,
  onReady,
  concealed = false,
}: {
  media: MediaPayload;
  preview?: boolean;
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
  const style = preview
    ? 'max-h-64 max-w-full rounded-xl border object-contain'
    : concealed
      ? 'invisible absolute size-px'
      : 'max-h-[58dvh] max-w-full rounded-lg object-contain';
  return (
    <div ref={box} className="grid min-h-16 min-w-0 place-items-center text-sm">
      {error ? (
        <Button
          variant="outline"
          onClick={(e) => {
            e.stopPropagation();
            set('');
            fail(false);
            retry((n) => n + 1);
          }}
        >
          媒体加载失败，重试
        </Button>
      ) : !url ? (
        '解密媒体中…'
      ) : media.type === 'image' ? (
        expand ? (
          <button aria-label="放大图片" className="min-w-0" onClick={expand}>
            <img src={url} alt="图片消息" className={style} onError={() => fail(true)} />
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
export function Content({
  payload,
  onReady,
  concealed = false,
}: {
  payload: Payload;
  onReady?: () => void;
  concealed?: boolean;
}) {
  const [open, show] = useState(false);
  if (payload.type === 'text')
    return (
      <p className="whitespace-pre-wrap [overflow-wrap:anywhere]" dir="auto">
        {payload.text}
      </p>
    );
  if (onReady) return <Asset media={payload} onReady={onReady} concealed={concealed} />;
  return (
    <div className="relative grid w-fit max-w-full justify-items-start gap-1">
      <Asset media={payload} preview expand={() => show(true)} />
      <Button
        variant="link"
        className="h-auto min-h-0 px-0 py-1 text-xs text-muted-foreground"
        onClick={() => show(true)}
      >
        {payload.type === 'image' ? '查看原图' : '全屏播放'}
      </Button>
      {open && (
        <Dialog open onOpenChange={show}>
          <DialogContent
            className="h-dvh max-h-dvh w-full grid-cols-[minmax(0,1fr)] grid-rows-[auto_1fr] rounded-none bg-card/95 pt-[max(1.5rem,env(safe-area-inset-top))]"
            onClick={(e) => {
              if (e.target === e.currentTarget) show(false);
            }}
          >
            <DialogTitle>{payload.type === 'image' ? '图片' : '视频'}</DialogTitle>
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
