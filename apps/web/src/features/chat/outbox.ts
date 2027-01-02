import type { Payload } from '@/core/messaging';
import { explain } from '@/lib/account';
import type { Message } from './model';

type Preview = { text: string; files?: File[] };
type Job = Preview & {
  prepare: (signal: AbortSignal, progress: (pct: number) => void) => Promise<Payload>;
  deliver: (payload: Payload, clientMessageId: string) => Promise<Message>;
};
export type PendingMessage = Preview & {
  tempId: string;
  status: 'queued' | 'preparing' | 'sending' | 'failed';
  progress?: number;
  error?: string;
  retry: () => void;
  cancel: () => void;
};
type Listener = (message?: Message, payload?: Payload) => void;

// 随登录会话销毁，不落盘。切换聊天窗口不应打断上传或丢失失败重试入口。
export class Outbox {
  private pending = new Map<string, PendingMessage[]>();
  private tails = new Map<string, Promise<void>>();
  private listeners = new Map<string, Listener>();
  private closed = false;

  list(key: string) {
    return this.pending.get(key) ?? [];
  }
  subscribe(key: string, listener: Listener) {
    this.listeners.set(key, listener);
    return () => {
      this.listeners.delete(key);
    };
  }
  close() {
    this.closed = true;
    this.listeners.clear();
    for (const items of this.pending.values()) for (const item of items) item.cancel();
    this.pending.clear();
  }

  enqueue(key: string, job: Job) {
    if (this.closed) return;
    const tempId = crypto.randomUUID();
    const controller = new AbortController();
    const { signal } = controller;
    let prepared: Payload | undefined;
    let item: PendingMessage = {
      tempId,
      text: job.text,
      files: job.files,
      status: 'queued',
      retry: () => {
        if (!signal.aborted && item.status === 'failed') schedule();
      },
      cancel: () => {
        if (item.status === 'sending' || signal.aborted) return;
        controller.abort();
        remove();
      },
    };
    const remove = (message?: Message) => {
      const rest = this.list(key).filter((p) => p.tempId !== tempId);
      if (rest.length) this.pending.set(key, rest);
      else this.pending.delete(key);
      this.listeners.get(key)?.(message, prepared);
    };
    const update = (patch: Partial<PendingMessage>) => {
      item = { ...item, ...patch };
      this.pending.set(
        key,
        this.list(key).map((p) => (p.tempId === tempId ? item : p)),
      );
      this.listeners.get(key)?.();
    };
    const schedule = () => {
      const start = performance.now();
      update({ status: 'queued', error: undefined, progress: undefined });
      const run = async () => {
        if (signal.aborted) return;
        performance.measure('seplex:outbox-wait', { start });
        let message: Message;
        try {
          if (!prepared) {
            const begin = performance.now();
            update({ status: 'preparing' });
            prepared = await job.prepare(signal, (progress) => {
              if (!signal.aborted && item.status === 'preparing' && progress !== item.progress)
                update({ progress });
            });
            if (signal.aborted) return;
            performance.measure('seplex:prepare', { start: begin });
          }
          update({ status: 'sending' });
          message = await job.deliver(prepared, tempId);
        } catch (error) {
          if (!signal.aborted && !this.closed) update({ status: 'failed', error: explain(error) });
          return;
        }
        performance.measure('seplex:confirmed', { start });
        if (!this.closed) remove(message);
      };
      const next = (this.tails.get(key) ?? Promise.resolve()).then(run, run);
      this.tails.set(key, next);
      void next.finally(() => {
        if (this.tails.get(key) === next) this.tails.delete(key);
      });
    };
    this.pending.set(key, [...this.list(key), item]);
    schedule();
  }
}
