import { useEffect, useState } from 'react';

export type ThemeMode = 'system' | 'light' | 'dark';
export type ResolvedTheme = 'light' | 'dark';

const STORAGE_KEY = 'seplex:theme';
const listeners = new Set<() => void>();

function readStoredMode(): ThemeMode {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw === 'light' || raw === 'dark' || raw === 'system') return raw;
  } catch {
    // 隐私模式或禁用 storage 时退回跟随系统
  }
  return 'system';
}

function systemPrefersDark(): boolean {
  return typeof matchMedia === 'function' && matchMedia('(prefers-color-scheme: dark)').matches;
}

export function resolveTheme(mode: ThemeMode): ResolvedTheme {
  if (mode === 'system') return systemPrefersDark() ? 'dark' : 'light';
  return mode;
}

export function applyTheme(mode: ThemeMode = readStoredMode()): ResolvedTheme {
  const resolved = resolveTheme(mode);
  const root = document.documentElement;
  root.dataset.theme = resolved;
  root.dataset.themeMode = mode;
  root.style.colorScheme = resolved;
  const themeColor = resolved === 'dark' ? '#181818' : '#ffffff';
  for (const meta of document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]')) {
    if (!meta.media) meta.content = themeColor;
  }
  return resolved;
}

let mediaBound = false;
export function initTheme(): ResolvedTheme {
  const resolved = applyTheme();
  if (!mediaBound && typeof matchMedia === 'function') {
    mediaBound = true;
    const mq = matchMedia('(prefers-color-scheme: dark)');
    const onChange = () => {
      if (readStoredMode() === 'system') {
        applyTheme('system');
        for (const fn of listeners) fn();
      }
    };
    mq.addEventListener('change', onChange);
  }
  return resolved;
}

export function setThemeMode(mode: ThemeMode) {
  try {
    if (mode === 'system') localStorage.removeItem(STORAGE_KEY);
    else localStorage.setItem(STORAGE_KEY, mode);
  } catch {
    // 忽略存储不可用
  }
  applyTheme(mode);
  for (const fn of listeners) fn();
}

export function useTheme() {
  const [mode, setModeState] = useState<ThemeMode>(readStoredMode);
  const [resolved, setResolved] = useState<ResolvedTheme>(() => resolveTheme(readStoredMode()));

  useEffect(() => {
    const sync = () => {
      const next = readStoredMode();
      setModeState(next);
      setResolved(resolveTheme(next));
    };
    listeners.add(sync);
    sync();
    return () => {
      listeners.delete(sync);
    };
  }, []);

  return {
    mode,
    resolved,
    setMode: setThemeMode,
    toggle: () => setThemeMode(resolved === 'dark' ? 'light' : 'dark'),
  };
}
