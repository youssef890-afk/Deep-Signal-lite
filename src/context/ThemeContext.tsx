import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';

export type ThemeName = 'obsidian' | 'crimson' | 'golden' | 'royal';
export type ThemeMode = 'light' | 'dark' | 'sepia';
export type ThemeSelection = ThemeName | ThemeMode;

interface ThemeContextValue {
  theme: ThemeSelection;
  mode: ThemeMode;
  palette: ThemeName;
  accentColor: string;
  setTheme: (theme: ThemeSelection) => void;
  setMode: (mode: ThemeMode) => void;
  setAccentColor: (color: string) => void;
}

const ThemeContext = createContext<ThemeContextValue>({
  theme: 'obsidian',
  mode: 'dark',
  palette: 'royal',
  accentColor: '#8B5CF6',
  setTheme: () => undefined,
  setMode: () => undefined,
  setAccentColor: () => undefined,
});

const themeNames: ThemeName[] = ['obsidian', 'crimson', 'golden', 'royal'];
const themeModes: ThemeMode[] = ['dark', 'light', 'sepia'];

function isThemeName(value: string | null): value is ThemeName {
  return value !== null && themeNames.includes(value as ThemeName);
}

function isThemeMode(value: string | null): value is ThemeMode {
  return value !== null && themeModes.includes(value as ThemeMode);
}

function withAlpha(hex: string, alpha: number): string {
  const normalized = hex.replace('#', '');
  const red = Number.parseInt(normalized.slice(0, 2), 16);
  const green = Number.parseInt(normalized.slice(2, 4), 16);
  const blue = Number.parseInt(normalized.slice(4, 6), 16);
  return `rgba(${red}, ${green}, ${blue}, ${alpha})`;
}

function accentForeground(hex: string): string {
  const channels = [1, 3, 5].map((offset) => {
    const channel = Number.parseInt(hex.slice(offset, offset + 2), 16) / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  const luminance = channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722;
  return luminance > 0.179 ? '#171717' : '#FFFFFF';
}

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [palette, setPaletteState] = useState<ThemeName>(() => {
    const saved = localStorage.getItem('ds-theme');
    return isThemeName(saved) ? saved : 'royal';
  });
  const [mode, setModeState] = useState<ThemeMode>(() => {
    const saved = localStorage.getItem('ds-theme-mode');
    return isThemeMode(saved) ? saved : 'dark';
  });
  const [theme, setThemeState] = useState<ThemeSelection>(() => {
    const savedMode = localStorage.getItem('ds-theme-mode');
    if (isThemeMode(savedMode)) return savedMode;
    const savedPalette = localStorage.getItem('ds-theme');
    return isThemeName(savedPalette) ? savedPalette : 'royal';
  });
  const [accentColor, setAccentColorState] = useState(() => {
    const saved = localStorage.getItem('ds-accent-color');
    if (saved?.toUpperCase() === '#FB7185' || saved?.toUpperCase() === '#22C55E' || saved?.toUpperCase() === '#F97316') return '#8B5CF6';
    return saved && /^#[0-9a-fA-F]{6}$/.test(saved) ? saved : '#8B5CF6';
  });

  useEffect(() => {
    const root = document.documentElement;
    root.setAttribute('data-theme', palette);
    root.setAttribute('data-color-mode', mode);
    root.style.colorScheme = mode === 'dark' ? 'dark' : 'light';
    root.style.setProperty('--accent', accentColor);
    root.style.setProperty('--accent-foreground', accentForeground(accentColor));
    root.style.setProperty('--accent-secondary', '#A855F7');
    root.style.setProperty('--accent-soft', withAlpha(accentColor, 0.15));
    root.style.setProperty('--accent-ring', withAlpha(accentColor, 0.38));
    root.style.setProperty('--accent-glow', withAlpha(accentColor, 0.55));
    root.style.setProperty('--accent-gradient', `linear-gradient(135deg, #A855F7, #6366F1)`);
    localStorage.setItem('ds-theme', palette);
    localStorage.setItem('ds-theme-mode', mode);
    localStorage.setItem('ds-accent-color', accentColor);
  }, [accentColor, mode, palette]);

  const setTheme = (selection: ThemeSelection) => {
    setThemeState(selection);
    if (themeModes.includes(selection as ThemeMode)) {
      setModeState(selection as ThemeMode);
    } else {
      setPaletteState(selection as ThemeName);
    }
  };

  const setMode = (nextMode: ThemeMode) => {
    setModeState(nextMode);
    setThemeState(nextMode);
  };

  const setAccentColor = (color: string) => {
    if (/^#[0-9a-fA-F]{6}$/.test(color)) setAccentColorState(color);
  };

  return (
    <ThemeContext.Provider value={{ theme, mode, palette, accentColor, setTheme, setMode, setAccentColor }}>
      {children}
    </ThemeContext.Provider>
  );
}

export function useTheme() {
  return useContext(ThemeContext);
}
