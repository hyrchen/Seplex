import { useEffect, useState } from 'react';

// ---------- 1. 会话草稿与本地已解密最新消息摘要 ----------
const DRAFT_PREFIX = 'seplex_draft:';
const PREVIEW_PREFIX = 'seplex_preview:';
const LOCAL_EVENT = 'seplex-local-change';

export interface RoomPreview {
  text: string;
  sender: string;
  at: string;
}

function notifyLocalChange() {
  window.dispatchEvent(new Event(LOCAL_EVENT));
}

export function getDraft(roomKey: string): string {
  try {
    return localStorage.getItem(DRAFT_PREFIX + roomKey) ?? '';
  } catch {
    return '';
  }
}

export function setDraft(roomKey: string, text: string) {
  try {
    if (text.trim()) localStorage.setItem(DRAFT_PREFIX + roomKey, text);
    else localStorage.removeItem(DRAFT_PREFIX + roomKey);
    notifyLocalChange();
  } catch {
    // 忽略隐私模式或配额限制
  }
}

export function getRoomPreview(roomKey: string): RoomPreview | null {
  try {
    const raw = localStorage.getItem(PREVIEW_PREFIX + roomKey);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<RoomPreview>;
    if (typeof parsed.text === 'string' && typeof parsed.at === 'string') {
      return { text: parsed.text, sender: parsed.sender ?? '', at: parsed.at };
    }
  } catch {
    // ignore
  }
  return null;
}

export function setRoomPreview(roomKey: string, preview: RoomPreview) {
  try {
    const current = getRoomPreview(roomKey);
    if (current && Date.parse(current.at) > Date.parse(preview.at)) return;
    localStorage.setItem(PREVIEW_PREFIX + roomKey, JSON.stringify(preview));
    notifyLocalChange();
  } catch {
    // ignore
  }
}

export function useLocalRoomMeta(): number {
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const bump = () => setTick((n) => n + 1);
    window.addEventListener(LOCAL_EVENT, bump);
    window.addEventListener('storage', bump);
    return () => {
      window.removeEventListener(LOCAL_EVENT, bump);
      window.removeEventListener('storage', bump);
    };
  }, []);
  return tick;
}

// ---------- 2. 聊天壁纸与气泡主题色 ----------
export type WallpaperId = 'linen' | 'mint' | 'ocean' | 'lavender' | 'sunset' | 'minimal' | 'custom';
export type AccentId = 'cobalt' | 'telegram' | 'emerald' | 'violet' | 'rose';

export interface AppearancePrefs {
  wallpaper: WallpaperId;
  accent: AccentId;
  customWallpaper: string;
  soundEnabled: boolean;
  desktopNotify: boolean;
}

const APPEARANCE_KEY = 'seplex_appearance';
const DEFAULT_APPEARANCE: AppearancePrefs = {
  wallpaper: 'linen',
  accent: 'cobalt',
  customWallpaper: '',
  soundEnabled: true,
  desktopNotify: true,
};

export const ACCENT_PRESETS: Record<
  AccentId,
  { label: string; light: string; lightHover: string; dark: string; darkHover: string; swatch: string }
> = {
  cobalt: {
    label: '钴蓝（默认）',
    light: '#2558d4',
    lightHover: '#1d49b8',
    dark: '#8478f5',
    darkHover: '#968cf8',
    swatch: '#2558d4',
  },
  telegram: {
    label: '晴空蓝',
    light: '#2aabee',
    lightHover: '#229ed9',
    dark: '#52b8f5',
    darkHover: '#6cc4f8',
    swatch: '#2aabee',
  },
  emerald: {
    label: '青翠绿',
    light: '#168a5c',
    lightHover: '#11744d',
    dark: '#38c78a',
    darkHover: '#4fd49a',
    swatch: '#168a5c',
  },
  violet: {
    label: '紫罗兰',
    light: '#6d4aff',
    lightHover: '#5b39eb',
    dark: '#9b84ff',
    darkHover: '#ad9aff',
    swatch: '#6d4aff',
  },
  rose: {
    label: '珊瑚红',
    light: '#d9485f',
    lightHover: '#c1384e',
    dark: '#f07185',
    darkHover: '#f58899',
    swatch: '#d9485f',
  },
};

export const WALLPAPER_PRESETS: Array<{ id: Exclude<WallpaperId, 'custom'>; label: string; preview: string }> = [
  { id: 'linen', label: '温润亚麻', preview: 'linear-gradient(135deg, #f3f1ec, #eae7e0)' },
  { id: 'mint', label: 'TG 浅绿', preview: 'linear-gradient(135deg, #dcecd9, #c4e2c5)' },
  { id: 'ocean', label: '海雾蓝', preview: 'linear-gradient(135deg, #dfeef8, #cde3f5)' },
  { id: 'lavender', label: '淡紫霞', preview: 'linear-gradient(135deg, #ece8fb, #dfd6f7)' },
  { id: 'sunset', label: '暖杏橙', preview: 'linear-gradient(135deg, #faece2, #f5dccb)' },
  { id: 'minimal', label: '极简纯色', preview: 'linear-gradient(135deg, #f7f7f8, #f2f3f5)' },
];

export function readAppearance(): AppearancePrefs {
  try {
    const raw = localStorage.getItem(APPEARANCE_KEY);
    if (!raw) return DEFAULT_APPEARANCE;
    return { ...DEFAULT_APPEARANCE, ...(JSON.parse(raw) as Partial<AppearancePrefs>) };
  } catch {
    return DEFAULT_APPEARANCE;
  }
}

export function applyAppearance(prefs: AppearancePrefs) {
  const root = document.documentElement;
  root.dataset.wallpaper = prefs.wallpaper;
  root.dataset.accent = prefs.accent;
  const preset = ACCENT_PRESETS[prefs.accent] ?? ACCENT_PRESETS.cobalt;
  root.style.setProperty('--accent-light', preset.light);
  root.style.setProperty('--accent-light-hover', preset.lightHover);
  root.style.setProperty('--accent-dark', preset.dark);
  root.style.setProperty('--accent-dark-hover', preset.darkHover);
  if (prefs.wallpaper === 'custom' && prefs.customWallpaper) {
    root.style.setProperty('--custom-wallpaper', `url("${prefs.customWallpaper}")`);
  } else {
    root.style.removeProperty('--custom-wallpaper');
  }
}

export function saveAppearance(next: Partial<AppearancePrefs>): AppearancePrefs {
  const merged = { ...readAppearance(), ...next };
  try {
    localStorage.setItem(APPEARANCE_KEY, JSON.stringify(merged));
  } catch {
    // ignore
  }
  applyAppearance(merged);
  notifyLocalChange();
  return merged;
}

export function useAppearance() {
  const [prefs, setPrefs] = useState<AppearancePrefs>(readAppearance);
  useEffect(() => {
    applyAppearance(prefs);
  }, []);
  useEffect(() => {
    const sync = () => setPrefs(readAppearance());
    window.addEventListener(LOCAL_EVENT, sync);
    window.addEventListener('storage', sync);
    return () => {
      window.removeEventListener(LOCAL_EVENT, sync);
      window.removeEventListener('storage', sync);
    };
  }, []);
  return {
    prefs,
    update: (patch: Partial<AppearancePrefs>) => setPrefs(saveAppearance(patch)),
  };
}

export async function prepareWallpaperDataUrl(file: File): Promise<string> {
  if (!file.type.startsWith('image/') || file.type === 'image/svg+xml') {
    throw new Error('请选择 PNG、JPEG 或 WebP 图片');
  }
  const bmp = await createImageBitmap(file).catch(() => {
    throw new Error('无法读取该壁纸图片');
  });
  try {
    const max = 1440;
    const ratio = Math.min(1, max / Math.max(bmp.width, bmp.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bmp.width * ratio));
    canvas.height = Math.max(1, Math.round(bmp.height * ratio));
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('无法处理壁纸图片');
    ctx.drawImage(bmp, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/jpeg', 0.78);
  } finally {
    bmp.close();
  }
}

// ---------- 3. 轻量提示音与桌面通知 ----------
let audioCtx: AudioContext | null = null;
export function playMessageChime() {
  const prefs = readAppearance();
  if (!prefs.soundEnabled) return;
  try {
    const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctx) return;
    if (!audioCtx) audioCtx = new Ctx();
    if (audioCtx.state === 'suspended') void audioCtx.resume();
    const now = audioCtx.currentTime;
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(660, now);
    osc.frequency.exponentialRampToValueAtTime(880, now + 0.08);
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.exponentialRampToValueAtTime(0.08, now + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.18);
    osc.connect(gain);
    gain.connect(audioCtx.destination);
    osc.start(now);
    osc.stop(now + 0.19);
  } catch {
    // 浏览器未交互解锁音频时静默忽略
  }
}

export function triggerIncomingNotification(opts: {
  title: string;
  body: string;
  muted?: boolean;
  onFocus?: () => void;
}) {
  if (opts.muted) return;
  playMessageChime();
  const prefs = readAppearance();
  if (!prefs.desktopNotify) return;
  if (document.visibilityState === 'visible' && document.hasFocus()) return;
  if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
  try {
    const n = new Notification(opts.title, {
      body: opts.body,
      icon: '/icon-192.png',
      silent: true,
    });
    n.onclick = () => {
      window.focus();
      opts.onFocus?.();
      n.close();
    };
  } catch {
    // ignore
  }
}
