import { expect, it, vi } from 'vitest';
import { Outbox } from './outbox';
import type { Message } from './model';
import type { Payload } from '@/core/messaging';

const payload = { type: 'text' as const, text: 'hello' };
const message = { id: 'confirmed' } as Message;
const job = { text: 'hello', prepare: async () => payload, deliver: async () => message };

it('立即上屏，按房间排队，不阻塞其他会话，切回后收到确认', async () => {
  const box = new Outbox();
  const confirmed = vi.fn();
  let release!: () => void;
  const gate = new Promise<void>((ok) => {
    release = ok;
  });
  const second = vi.fn(job.deliver);
  box.enqueue('a', {
    ...job,
    prepare: async () => {
      await gate;
      return payload;
    },
  });
  box.enqueue('a', { ...job, deliver: second });
  box.enqueue('b', job);
  expect(box.list('a')).toHaveLength(2);
  await vi.waitFor(() => expect(box.list('b')).toHaveLength(0));
  expect(second).not.toHaveBeenCalled();
  const unsubscribe = box.subscribe('a', confirmed);
  release();
  await vi.waitFor(() => expect(box.list('a')).toHaveLength(0));
  expect(confirmed).toHaveBeenCalledWith(message, payload);
  unsubscribe();
});

it('超时重试复用上传结果和幂等 ID，双击只提交一次', async () => {
  const box = new Outbox();
  const prepare = vi.fn(job.prepare);
  const deliver = vi
    .fn(async (_p: Payload, id: string) => ({ ...message, id }))
    .mockRejectedValueOnce(new Error('超时'));
  box.enqueue('a', { ...job, prepare, deliver });
  await vi.waitFor(() => expect(box.list('a')[0]?.error).toBe('超时'));
  const failed = box.list('a')[0]!;
  failed.retry();
  failed.retry();
  await vi.waitFor(() => expect(box.list('a')).toHaveLength(0));
  expect(prepare).toHaveBeenCalledTimes(1);
  expect(deliver).toHaveBeenCalledTimes(2);
  expect(deliver.mock.calls[0]![1]).toBe(deliver.mock.calls[1]![1]);
});

it('取消和退出后即使上传返回也不提交', async () => {
  const box = new Outbox();
  const deliver = vi.fn(job.deliver);
  const prepare = async (signal: AbortSignal) => {
    await new Promise<void>((ok) => signal.addEventListener('abort', () => ok()));
    return payload;
  };
  for (const key of ['a', 'b']) box.enqueue(key, { ...job, prepare, deliver });
  await vi.waitFor(() => expect(box.list('a')[0]?.status).toBe('preparing'));
  box.list('a')[0]!.cancel();
  box.close();
  await new Promise<void>((ok) => setTimeout(ok, 0));
  expect(deliver).not.toHaveBeenCalled();
  expect(box.list('b')).toHaveLength(0);
});
