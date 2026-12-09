export type ThemeMode = 'system' | 'light' | 'dark';

const KEY = 'spechub.theme';
const ORDER: ThemeMode[] = ['system', 'light', 'dark'];

export function loadTheme(): ThemeMode {
  try {
    const v = localStorage.getItem(KEY);
    if (v === 'light' || v === 'dark') return v;
  } catch {
    // storage unavailable
  }
  return 'system';
}

export function applyTheme(mode: ThemeMode): void {
  const root = document.documentElement;
  if (mode === 'system') root.removeAttribute('data-theme');
  else root.setAttribute('data-theme', mode);
  try {
    if (mode === 'system') localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, mode);
  } catch {
    // storage unavailable
  }
}

export const nextTheme = (mode: ThemeMode): ThemeMode =>
  ORDER[(ORDER.indexOf(mode) + 1) % ORDER.length]!;
