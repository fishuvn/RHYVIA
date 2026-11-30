import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { ThemeProvider } from '@/components/theme/ThemeProvider';
import { ThemeToggle } from '@/components/theme/ThemeToggle';
import { parseThemePreference, resolveTheme, THEME_STORAGE_KEY } from '@/lib/theme';
import {
  DEFAULT_DARK_MAP_STYLE_URL,
  DEFAULT_MAP_STYLE_URL,
  getMapStyleUrlForTheme,
} from '@/lib/env';

function mockMatchMedia(prefersDark: boolean) {
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches: query === '(prefers-color-scheme: dark)' ? prefersDark : false,
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  });
}

function mockLocalStorage() {
  const store = new Map<string, string>();
  const storage: Storage = {
    get length() {
      return store.size;
    },
    clear: () => store.clear(),
    getItem: (key: string) => store.get(key) ?? null,
    key: (index: number) => Array.from(store.keys())[index] ?? null,
    removeItem: (key: string) => {
      store.delete(key);
    },
    setItem: (key: string, value: string) => {
      store.set(key, String(value));
    },
  };
  Object.defineProperty(window, 'localStorage', {
    writable: true,
    configurable: true,
    value: storage,
  });
}

describe('native light/night theme', () => {
  beforeEach(() => {
    mockLocalStorage();
    delete document.documentElement.dataset.theme;
    document.documentElement.style.colorScheme = '';
  });

  it('parses and resolves system, light, and dark preferences cleanly', () => {
    expect(parseThemePreference(null)).toBe('system');
    expect(parseThemePreference('invalid')).toBe('system');
    expect(parseThemePreference('dark')).toBe('dark');
    expect(resolveTheme('system', true)).toBe('dark');
    expect(resolveTheme('system', false)).toBe('light');
    expect(resolveTheme('light', true)).toBe('light');
    expect(resolveTheme('dark', false)).toBe('dark');
  });

  it('picks OpenFreeMap liberty/dark styles unless custom NEXT_PUBLIC_MAP_STYLE_URL is set', () => {
    expect(getMapStyleUrlForTheme('light', {})).toBe(DEFAULT_MAP_STYLE_URL);
    expect(getMapStyleUrlForTheme('dark', {})).toBe(DEFAULT_DARK_MAP_STYLE_URL);
    expect(
      getMapStyleUrlForTheme('dark', { NEXT_PUBLIC_MAP_STYLE_URL: 'https://tiles.example/custom.json' })
    ).toBe('https://tiles.example/custom.json');
  });

  it('cycles sequentially System -> Light -> Night -> System via single button', () => {
    mockMatchMedia(true);

    render(
      <ThemeProvider>
        <ThemeToggle />
      </ThemeProvider>
    );

    // Defaults to system -> dark when OS prefers dark
    expect(document.documentElement.dataset.theme).toBe('dark');
    expect(document.documentElement.style.colorScheme).toBe('dark');
    const btn = screen.getByRole('button', { name: /Theme: System/i });

    // Tap 1: System -> Light
    fireEvent.click(btn);
    expect(document.documentElement.dataset.theme).toBe('light');
    expect(document.documentElement.style.colorScheme).toBe('light');
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe('light');
    expect(btn).toHaveAccessibleName(/Theme: Light/i);

    // Tap 2: Light -> Night
    fireEvent.click(btn);
    expect(document.documentElement.dataset.theme).toBe('dark');
    expect(document.documentElement.style.colorScheme).toBe('dark');
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe('dark');
    expect(btn).toHaveAccessibleName(/Theme: Night/i);

    // Tap 3: Night -> System (resolves back to OS dark)
    fireEvent.click(btn);
    expect(document.documentElement.dataset.theme).toBe('dark');
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe('system');
    expect(btn).toHaveAccessibleName(/Theme: System/i);
  });
});
