import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import {
  DEFAULT_THEME_ID,
  THEMES,
  THEME_ORDER,
  isValidThemeId,
  type ThemeDefinition,
  type ThemeId,
} from './themes';

const STORAGE_KEY = 'quantdesk_theme_v1';

interface ThemeContextValue {
  themeId: ThemeId;
  theme: ThemeDefinition;
  themes: ThemeDefinition[];
  setThemeId: (id: ThemeId) => void;
}

const ThemeContext = createContext<ThemeContextValue | null>(null);

function readInitialTheme(): ThemeId {
  if (typeof window === 'undefined') return DEFAULT_THEME_ID;
  try {
    const saved = window.localStorage.getItem(STORAGE_KEY);
    if (isValidThemeId(saved)) return saved;
  } catch {
    // ignore storage access errors
  }
  return DEFAULT_THEME_ID;
}

function applyThemeToDocument(themeId: ThemeId): void {
  if (typeof document === 'undefined') return;
  const def = THEMES[themeId];
  const root = document.documentElement;
  root.dataset.theme = themeId;
  if (def.isDark) {
    root.classList.add('dark');
    root.style.colorScheme = 'dark';
  } else {
    root.classList.remove('dark');
    root.style.colorScheme = 'light';
  }
}

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [themeId, setThemeIdState] = useState<ThemeId>(readInitialTheme);

  useEffect(() => {
    applyThemeToDocument(themeId);
    try {
      window.localStorage.setItem(STORAGE_KEY, themeId);
    } catch {
      // ignore
    }
  }, [themeId]);

  const setThemeId = useCallback((id: ThemeId) => {
    if (!isValidThemeId(id)) return;
    setThemeIdState(id);
  }, []);

  const value = useMemo<ThemeContextValue>(
    () => ({
      themeId,
      theme: THEMES[themeId],
      themes: THEME_ORDER.map((id) => THEMES[id]),
      setThemeId,
    }),
    [themeId, setThemeId]
  );

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useTheme(): ThemeContextValue {
  const ctx = useContext(ThemeContext);
  if (!ctx) {
    return {
      themeId: DEFAULT_THEME_ID,
      theme: THEMES[DEFAULT_THEME_ID],
      themes: THEME_ORDER.map((id) => THEMES[id]),
      setThemeId: () => {},
    };
  }
  return ctx;
}
