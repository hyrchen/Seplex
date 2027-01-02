import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import * as messaging from '@/core/messaging';
import { takeLocalPreview, upload, uploadFiles, type UploadOptions } from './Media';

vi.mock('@/lib/device', () => ({ api: {} }));

const image = (name: string) => new File(['EXIF'], name, { type: 'image/jpeg' });
const encode = vi.fn((done: BlobCallback, type: string) => done(new Blob(['pixels'], { type })));
const close = vi.fn();
const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
const requests: {
  name: string;
  blob: Blob;
  opts: UploadOptions;
  finish: () => void;
  fail: (error: Error) => void;
}[] = [];

beforeEach(() => {
  vi.stubGlobal('createImageBitmap', async (file: File) => ({
    width: 200,
    height: file.name === 'large.jpg' ? 321 : 320,
    close,
  }));
  vi.stubGlobal('document', {
    createElement: () => ({ getContext: () => ({ drawImage: vi.fn() }), toBlob: encode }),
  });
  vi.spyOn(messaging, 'uploadEncrypted').mockImplementation(async (_, blob, name, options) => {
    const opts = typeof options === 'object' ? options : {};
    await new Promise<void>((finish, fail) => {
      requests.push({ name, blob, opts, finish, fail });
      opts.signal?.addEventListener('abort', () => fail(opts.signal?.reason), { once: true });
    });
    opts.onProgress?.(100);
    return {
      attachmentId: name,
      aadId: crypto.randomUUID(),
      key: btoa('x'.repeat(32)),
      filename: name,
      mime: blob.type,
      size: blob.size,
    };
  });
});

afterEach(() => {
  requests.length = 0;
  vi.restoreAllMocks();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

it('长边 320 的图片只编码并上传一次，主图可独立通过协议解析', async () => {
  const result = upload(image('small.jpg'), ' caption ', { localPreview: true });
  await tick();
  requests[0]!.finish();
  await tick();
  expect(requests).toHaveLength(1);
  expect(encode).toHaveBeenCalledTimes(1);
  expect(await requests[0]!.blob.text()).toBe('pixels');
  const payload = messaging.payloadSchema.parse(await result);
  expect(payload).toMatchObject({ type: 'image', text: 'caption' });
  expect(messaging.extractAttachmentIds(payload)).toEqual(['small.jpg']);
  const local = await result;
  if (local.type !== 'image') throw new Error('需要图片');
  expect(takeLocalPreview(local.attachment)).toBe(requests[0]!.blob);
  expect(takeLocalPreview(local.attachment)).toBeUndefined();
});

it('主图与缩略图同时在途，缩略图先完成时按权重合并进度', async () => {
  const progress: number[] = [];
  const result = upload(image('large.jpg'), undefined, { onProgress: (p) => progress.push(p) });
  await tick();
  expect(requests.map((r) => r.name)).toEqual(['large.jpg', 'thumb.jpg']);
  requests[1]!.finish();
  await tick();
  requests[0]!.opts.onProgress?.(99);
  expect(progress).toEqual([15, 99]);
  requests[0]!.finish();
  const payload = messaging.payloadSchema.parse(await result);
  expect(messaging.extractAttachmentIds(payload)).toEqual(['large.jpg', 'thumb.jpg']);
  expect(progress.at(-1)).toBe(100);
});

it('相册并行两张，乱序完成仍按选择顺序发送且进度不提前完成', async () => {
  const progress: number[] = [];
  const names = ['a.jpg', 'b.jpg', 'c.jpg'];
  const result = uploadFiles(names.map(image), undefined, { onProgress: (p) => progress.push(p) });
  await tick();
  expect(requests).toHaveLength(2);
  requests[1]!.finish();
  await tick();
  requests[2]!.finish();
  await tick();
  requests[0]!.opts.onProgress?.(99);
  expect(progress).toEqual([33, 67, 99]);
  requests[0]!.finish();
  expect(messaging.extractAttachmentIds(messaging.payloadSchema.parse(await result))).toEqual(names);
  expect(progress.at(-1)).toBe(100);
});

it('取消时中止在途上传，不启动后续图片', async () => {
  const controller = new AbortController();
  const result = uploadFiles(['large.jpg', 'b.jpg', 'c.jpg'].map(image), undefined, {
    signal: controller.signal,
  });
  await tick();
  controller.abort();
  await expect(result).rejects.toMatchObject({ name: 'AbortError' });
  expect(requests).toHaveLength(3);
  expect(requests.every((r) => r.opts.signal?.aborted)).toBe(true);
  expect(close).toHaveBeenCalledTimes(2);
});

it('小图原件只用于上传，本地预览仅使用重新编码的像素', async () => {
  const file = image('small.jpg');
  const result = upload(file, undefined, { originalImage: true, localPreview: true });
  await tick();
  expect(requests[0]!.blob).toBe(file);
  requests[0]!.finish();
  const payload = await result;
  if (payload.type !== 'image') throw new Error('需要图片');
  const preview = takeLocalPreview(payload.attachment);
  expect(await preview?.text()).toBe('pixels');
});

it('原图模式保留原文件，缩略图失败时取消主图并报告原错误', async () => {
  const file = image('large.jpg');
  const result = upload(file, undefined, { originalImage: true });
  await tick();
  expect(requests[0]!.blob).toBe(file);
  expect(requests).toHaveLength(2);
  requests[1]!.fail(new Error('上传失败'));
  await expect(result).rejects.toThrow('上传失败');
  expect(requests[0]!.opts.signal?.aborted).toBe(true);
});
