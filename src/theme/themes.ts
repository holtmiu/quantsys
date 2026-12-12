export type ThemeId = 'tv-midnight' | 'obsidian-gold' | 'slate-nord' | 'daylight-paper';

export interface ChartThemePalette {
  bg: string;
  surface: string;
  grid: string;
  border: string;
  text: string;
  mutedText: string;
  crosshair: string;
  crosshairLabelBg: string;
  up: string;
  down: string;
  volUp: string;
  volDown: string;
  fastMa: string;
  slowMa: string;
  poc: string;
  vaFill: string;
  vaStroke: string;
  vpvrUpVa: string;
  vpvrDownVa: string;
  vpvrUpOut: string;
  vpvrDownOut: string;
}

export interface ThemeDefinition {
  id: ThemeId;
  name: string;
  englishName: string;
  tagline: string;
  isDark: boolean;
  /** Preview swatches: [bg, surface, accent, upCandle] */
  swatches: [string, string, string, string];
  chartPalette: ChartThemePalette;
}

export const DEFAULT_THEME_ID: ThemeId = 'tv-midnight';

export const THEME_ORDER: ThemeId[] = [
  'tv-midnight',
  'obsidian-gold',
  'slate-nord',
  'daylight-paper',
];

export const THEMES: Record<ThemeId, ThemeDefinition> = {
  'tv-midnight': {
    id: 'tv-midnight',
    name: 'TradingView 午夜蓝',
    englishName: 'Midnight Pro',
    tagline: '经典专业盘面深蓝灰，高对比度零干扰',
    isDark: true,
    swatches: ['#0D111A', '#131722', '#2962FF', '#26A69A'],
    chartPalette: {
      bg: '#131722',
      surface: '#171B26',
      grid: '#1E222D',
      border: '#2A2E39',
      text: '#B2B5BE',
      mutedText: '#787B86',
      crosshair: '#787B86',
      crosshairLabelBg: '#2A2E39',
      up: '#26A69A',
      down: '#EF5350',
      volUp: 'rgba(38, 166, 154, 0.34)',
      volDown: 'rgba(239, 83, 80, 0.34)',
      fastMa: '#F59E0B',
      slowMa: '#38BDF8',
      poc: '#F59E0B',
      vaFill: 'rgba(41, 98, 255, 0.065)',
      vaStroke: 'rgba(41, 98, 255, 0.34)',
      vpvrUpVa: 'rgba(38, 166, 154, 0.42)',
      vpvrDownVa: 'rgba(239, 83, 80, 0.40)',
      vpvrUpOut: 'rgba(38, 166, 154, 0.16)',
      vpvrDownOut: 'rgba(239, 83, 80, 0.15)',
    },
  },
  'obsidian-gold': {
    id: 'obsidian-gold',
    name: '黑曜流金',
    englishName: 'Obsidian Gold',
    tagline: '私人量化桌面质感，深邃黑曜配流金强调',
    isDark: true,
    swatches: ['#09090B', '#121216', '#D9A441', '#10B981'],
    chartPalette: {
      bg: '#0E0E12',
      surface: '#15151A',
      grid: '#1E1E24',
      border: '#2A2930',
      text: '#C8C5BE',
      mutedText: '#85827C',
      crosshair: '#9C8B68',
      crosshairLabelBg: '#2B2822',
      up: '#10B981',
      down: '#F43F5E',
      volUp: 'rgba(16, 185, 129, 0.32)',
      volDown: 'rgba(244, 63, 94, 0.32)',
      fastMa: '#EAB308',
      slowMa: '#C084FC',
      poc: '#F59E0B',
      vaFill: 'rgba(217, 164, 65, 0.07)',
      vaStroke: 'rgba(217, 164, 65, 0.36)',
      vpvrUpVa: 'rgba(16, 185, 129, 0.40)',
      vpvrDownVa: 'rgba(244, 63, 94, 0.38)',
      vpvrUpOut: 'rgba(16, 185, 129, 0.15)',
      vpvrDownOut: 'rgba(244, 63, 94, 0.14)',
    },
  },
  'slate-nord': {
    id: 'slate-nord',
    name: '极光灰蓝',
    englishName: 'Nordic Slate',
    tagline: '柔和低疲劳北欧灰蓝，适合长时盯盘复盘',
    isDark: true,
    swatches: ['#0F141C', '#161D27', '#60A5FA', '#34D399'],
    chartPalette: {
      bg: '#141B24',
      surface: '#1A2330',
      grid: '#212C3B',
      border: '#2D3A4D',
      text: '#CBD5E1',
      mutedText: '#8294AC',
      crosshair: '#8294AC',
      crosshairLabelBg: '#273549',
      up: '#34D399',
      down: '#FB7185',
      volUp: 'rgba(52, 211, 153, 0.30)',
      volDown: 'rgba(251, 113, 133, 0.30)',
      fastMa: '#FBBF24',
      slowMa: '#60A5FA',
      poc: '#FBBF24',
      vaFill: 'rgba(96, 165, 250, 0.075)',
      vaStroke: 'rgba(96, 165, 250, 0.35)',
      vpvrUpVa: 'rgba(52, 211, 153, 0.38)',
      vpvrDownVa: 'rgba(251, 113, 133, 0.36)',
      vpvrUpOut: 'rgba(52, 211, 153, 0.14)',
      vpvrDownOut: 'rgba(251, 113, 133, 0.13)',
    },
  },
  'daylight-paper': {
    id: 'daylight-paper',
    name: '晨光白瓷',
    englishName: 'Daylight Paper',
    tagline: '清爽白瓷机构日间版，研报级清晰层次',
    isDark: false,
    swatches: ['#F4F6FA', '#FFFFFF', '#2563EB', '#0D9488'],
    chartPalette: {
      bg: '#FFFFFF',
      surface: '#F8FAFC',
      grid: '#EEF2F6',
      border: '#DCE3EE',
      text: '#334155',
      mutedText: '#64748B',
      crosshair: '#64748B',
      crosshairLabelBg: '#1E293B',
      up: '#0D9488',
      down: '#DC2626',
      volUp: 'rgba(13, 148, 136, 0.28)',
      volDown: 'rgba(220, 38, 38, 0.25)',
      fastMa: '#D97706',
      slowMa: '#2563EB',
      poc: '#D97706',
      vaFill: 'rgba(37, 99, 235, 0.06)',
      vaStroke: 'rgba(37, 99, 235, 0.30)',
      vpvrUpVa: 'rgba(13, 148, 136, 0.36)',
      vpvrDownVa: 'rgba(220, 38, 38, 0.32)',
      vpvrUpOut: 'rgba(13, 148, 136, 0.14)',
      vpvrDownOut: 'rgba(220, 38, 38, 0.12)',
    },
  },
};

export function isValidThemeId(value: string | null | undefined): value is ThemeId {
  if (!value) return false;
  return Object.prototype.hasOwnProperty.call(THEMES, value);
}
