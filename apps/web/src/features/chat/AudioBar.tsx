import { useSyncExternalStore } from 'react';
import { Headphones, Loader2, Mic, Pause, Play, X } from 'lucide-react';
import { downloadEncrypted, type AttachmentRef } from '@/core/messaging';
import { api } from '@/lib/device';

export interface GlobalAudioTrack {
  trackId: string;
  title: string;
  subtitle?: string;
  kind: 'voice' | 'audio';
  roomKey?: string;
  messageId?: string;
  attachment: AttachmentRef;
  fallbackDuration?: number;
}

export interface GlobalAudioState {
  track: GlobalAudioTrack | null;
  loading: boolean;
  playing: boolean;
  error: boolean;
  currentTime: number;
  duration: number;
  speed: 1 | 1.5 | 2;
}

const SPEEDS = [1, 1.5, 2] as const;

let state: GlobalAudioState = {
  track: null,
  loading: false,
  playing: false,
  error: false,
  currentTime: 0,
  duration: 0,
  speed: 1,
};

let audioEl: HTMLAudioElement | null = null;
let currentUrl = '';
let loadAbort: AbortController | null = null;
const listeners = new Set<() => void>();

function emit() {
  for (const fn of listeners) fn();
}

function setState(patch: Partial<GlobalAudioState>) {
  state = { ...state, ...patch };
  emit();
}

function cleanupAudio() {
  loadAbort?.abort();
  loadAbort = null;
  if (audioEl) {
    audioEl.pause();
    audioEl.onloadedmetadata = null;
    audioEl.ontimeupdate = null;
    audioEl.onended = null;
    audioEl.onerror = null;
    audioEl = null;
  }
  if (currentUrl) {
    URL.revokeObjectURL(currentUrl);
    currentUrl = '';
  }
}

async function fetchAudioBlob(attachment: AttachmentRef, signal: AbortSignal): Promise<Blob> {
  const stream = await downloadEncrypted(api, attachment, signal);
  const body = stream.pipeThrough(new TransformStream(), { signal });
  const blob = await new Response(body).blob();
  return blob.slice(0, blob.size, attachment.mime || 'audio/mpeg');
}

export const globalAudio = {
  getSnapshot: () => state,
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },

  async toggle(track: GlobalAudioTrack) {
    if (state.track?.trackId === track.trackId && audioEl) {
      if (state.playing) {
        audioEl.pause();
        setState({ playing: false });
      } else {
        try {
          await audioEl.play();
          setState({ playing: true, error: false });
        } catch {
          setState({ playing: false });
        }
      }
      return;
    }

    cleanupAudio();
    const controller = new AbortController();
    loadAbort = controller;
    setState({
      track,
      loading: true,
      playing: false,
      error: false,
      currentTime: 0,
      duration: track.fallbackDuration ?? 0,
    });

    try {
      const blob = await fetchAudioBlob(track.attachment, controller.signal);
      if (controller.signal.aborted) return;
      const url = URL.createObjectURL(blob);
      currentUrl = url;
      const audio = new Audio(url);
      audio.playbackRate = state.speed;
      audio.onloadedmetadata = () => {
        if (Number.isFinite(audio.duration) && audio.duration > 0) {
          setState({ duration: audio.duration });
        }
      };
      audio.ontimeupdate = () => {
        setState({
          currentTime: audio.currentTime,
          ...(Number.isFinite(audio.duration) && audio.duration > 0
            ? { duration: audio.duration }
            : {}),
        });
      };
      audio.onended = () => {
        setState({ playing: false, currentTime: 0 });
      };
      audio.onerror = () => {
        setState({ playing: false, loading: false, error: true });
      };
      audioEl = audio;
      await audio.play();
      setState({ loading: false, playing: true, error: false });
    } catch {
      if (!controller.signal.aborted) {
        setState({ loading: false, playing: false, error: true });
      }
    }
  },

  togglePlayPause() {
    if (!audioEl) return;
    if (state.playing) {
      audioEl.pause();
      setState({ playing: false });
    } else {
      void audioEl
        .play()
        .then(() => setState({ playing: true }))
        .catch(() => setState({ playing: false }));
    }
  },

  seekRatio(ratio: number) {
    if (!audioEl) return;
    const dur =
      Number.isFinite(audioEl.duration) && audioEl.duration > 0
        ? audioEl.duration
        : state.duration;
    if (dur <= 0) return;
    const target = Math.max(0, Math.min(dur, dur * ratio));
    audioEl.currentTime = target;
    setState({ currentTime: target });
  },

  cycleSpeed() {
    const idx = SPEEDS.indexOf(state.speed);
    const next = SPEEDS[(idx + 1) % SPEEDS.length] ?? 1;
    if (audioEl) audioEl.playbackRate = next;
    setState({ speed: next });
  },

  stop() {
    cleanupAudio();
    setState({
      track: null,
      loading: false,
      playing: false,
      error: false,
      currentTime: 0,
      duration: 0,
    });
  },
};

export function useGlobalAudio(): GlobalAudioState {
  return useSyncExternalStore(globalAudio.subscribe, globalAudio.getSnapshot);
}

function fmtSec(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/**
 * Telegram 风格顶部全局音频迷你播放条：切换会话或滚动离开气泡后依然保持连续播放
 */
export function GlobalAudioBar({
  onLocate,
}: {
  onLocate?: (roomKey: string, messageId: string) => void;
}) {
  const audio = useGlobalAudio();
  if (!audio.track) return null;

  const pct = audio.duration > 0 ? Math.min(100, (audio.currentTime / audio.duration) * 100) : 0;
  const canLocate = !!(onLocate && audio.track.roomKey && audio.track.messageId);

  return (
    <div
      role="region"
      aria-label="全局音频播放条"
      className="tg-animate-in relative z-20 flex h-10 shrink-0 items-center gap-2.5 border-b border-border/80 bg-card/98 px-3 backdrop-blur-md md:px-4"
    >
      <button
        type="button"
        aria-label={audio.playing ? '暂停播放' : '继续播放'}
        onClick={() => globalAudio.togglePlayPause()}
        className="grid size-7 shrink-0 place-items-center rounded-full bg-primary text-primary-foreground transition-transform active:scale-95"
      >
        {audio.loading ? (
          <Loader2 size={14} className="animate-spin" />
        ) : audio.playing ? (
          <Pause size={14} />
        ) : (
          <Play size={14} className="ml-0.5" />
        )}
      </button>

      <button
        type="button"
        disabled={!canLocate}
        title={canLocate ? '点击跳转到该消息位置' : audio.track.title}
        onClick={() => {
          if (canLocate && audio.track?.roomKey && audio.track?.messageId) {
            onLocate?.(audio.track.roomKey, audio.track.messageId);
          }
        }}
        className="flex min-w-0 flex-1 items-center gap-2 text-left disabled:cursor-default"
      >
        {audio.track.kind === 'voice' ? (
          <Mic size={13.5} className="shrink-0 text-primary" />
        ) : (
          <Headphones size={13.5} className="shrink-0 text-primary" />
        )}
        <span className="truncate text-xs font-semibold text-foreground">{audio.track.title}</span>
        {audio.track.subtitle && (
          <span className="hidden truncate text-xs text-muted-foreground sm:inline">
            · {audio.track.subtitle}
          </span>
        )}
      </button>

      <div className="hidden w-28 items-center gap-1.5 sm:flex md:w-40">
        <input
          type="range"
          aria-label="全局音频播放进度"
          min={0}
          max={100}
          step={0.5}
          value={pct}
          disabled={audio.duration <= 0}
          onChange={(e) => globalAudio.seekRatio(Number(e.target.value) / 100)}
          className="h-1 min-w-0 flex-1 cursor-pointer accent-primary"
        />
      </div>

      <span className="shrink-0 text-[11px] tabular-nums text-muted-foreground">
        {audio.error
          ? '播放失败'
          : `${fmtSec(audio.currentTime)} / ${fmtSec(audio.duration || 0)}`}
      </span>

      <button
        type="button"
        onClick={() => globalAudio.cycleSpeed()}
        title="切换播放倍速"
        className="shrink-0 rounded-full bg-muted px-2 py-0.5 text-[11px] font-semibold text-foreground transition-colors hover:bg-muted-foreground/20"
      >
        {audio.speed}x
      </button>

      <button
        type="button"
        aria-label="关闭播放器"
        title="停止并关闭"
        onClick={() => globalAudio.stop()}
        className="grid size-7 shrink-0 place-items-center rounded-full text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
      >
        <X size={15} />
      </button>

      {/* 底部 2px 细进度条 */}
      <span
        aria-hidden="true"
        className="pointer-events-none absolute right-0 bottom-0 left-0 h-[2px] bg-primary/15"
      >
        <span
          className="block h-full bg-primary transition-all duration-150"
          style={{ width: `${pct}%` }}
        />
      </span>
    </div>
  );
}
