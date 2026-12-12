export type ThemeId =
  | 'apple-light'
  | 'macos-graphite'
  | 'tv-midnight'
  | 'obsidian-gold'
  | 'emerald-private'
  | 'slate-nord'
  | 'daylight-paper';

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
  /** Preview swatches: [canvasBg, surface, accent, upCandle] */
  swatches: [string, string, string, string];
  chartPalette: ChartThemePalette;
}

export const DEFAULT_THEME_ID: ThemeId = 'apple-light';

export const THEME_ORDER: ThemeId[] = [
  'apple-light',
  'macos-graphite',
  'tv-midnight',
  'obsidian-gold',
  'emerald-private',
  'slate-nord',
  'daylight-paper',
];

export const THEMES: Record<ThemeId, ThemeDefinition> = {
  'apple-light': {
    id: 'apple-light',
    name: '清透浅色',
    englishName: 'Apple Finance Light',
    tagline: '纯白卡片、浅灰画布与克制 Apple Blue，清晰通透的全天候默认主题',
    isDark: false,
    swatches: ['#F5F5F7', '#FFFFFF', '#0071E3', '#16A34A'],
    chartPalette: {
      bg: '#FFFFFF',
      surface: '#F8F9FA',
      grid: '#F0F1F4',
      border: 'rgba(0, 0, 0, 0.08)',
      text: '#3A3A3C',
      mutedText: '#6E6E73',
      crosshair: '#8E8E93',
      crosshairLabelBg: '#1D1D1F',
      up: '#16A34A',
      down: '#DC2626',
      volUp: 'rgba(22, 163, 74, 0.24)',
      volDown: 'rgba(220, 38, 38, 0.22)',
      fastMa: '#0071E3',
      slowMa: '#D97706',
      poc: '#D97706',
      vaFill: 'rgba(0, 113, 227, 0.055)',
      vaStroke: 'rgba(0, 113, 227, 0.28)',
      vpvrUpVa: 'rgba(22, 163, 74, 0.34)',
      vpvrDownVa: 'rgba(220, 38, 38, 0.28)',
      vpvrUpOut: 'rgba(22, 163, 74, 0.13)',
      vpvrDownOut: 'rgba(220, 38, 38, 0.11)',
    },
  },
  'macos-graphite': {
    id: 'macos-graphite',
    name: '石墨深色',
    englishName: 'macOS Graphite Dark',
    tagline: 'macOS Sequoia 中性石墨灰阶与柔光层次，零霓虹污染的夜间盯盘模式',
    isDark: true,
    swatches: ['#111214', '#1C1C1E', '#0A84FF', '#22C55E'],
    chartPalette: {
      bg: '#1C1C1E',
      surface: '#262629',
      grid: 'rgba(255, 255, 255, 0.055)',
      border: 'rgba(255, 255, 255, 0.10)',
      text: '#D1D1D6',
      mutedText: '#8E8E93',
      crosshair: '#8E8E93',
      crosshairLabelBg: '#3A3A3C',
      up: '#22C55E',
      down: '#EF4444',
      volUp: 'rgba(34, 197, 94, 0.28)',
      volDown: 'rgba(239, 68, 68, 0.26)',
      fastMa: '#0A84FF',
      slowMa: '#F59E0B',
      poc: '#F59E0B',
      vaFill: 'rgba(10, 132, 255, 0.08)',
      vaStroke: 'rgba(10, 132, 255, 0.34)',
      vpvrUpVa: 'rgba(34, 197, 94, 0.36)',
      vpvrDownVa: 'rgba(239, 68, 68, 0.34)',
      vpvrUpOut: 'rgba(34, 197, 94, 0.14)',
      vpvrDownOut: 'rgba(239, 68, 68, 0.13)',
    },
  },
  'tv-midnight': {
    id: 'tv-midnight',
    name: '深空星蓝',
    englishName: 'Midnight Atelier',
    tagline: '深邃星海午夜蓝与钴蓝微光',
    isDark: true,
    swatches: ['#070A12', '#101522', '#3B82F6', '#10B981'],
    chartPalette: {
      bg: '#101522',
      surface: '#141B2B',
      grid: 'rgba(148, 163, 184, 0.075)',
      border: 'rgba(148, 163, 184, 0.14)',
      text: '#94A3B8',
      mutedText: '#64748B',
      crosshair: '#64748B',
      crosshairLabelBg: '#1E293B',
      up: '#10B981',
      down: '#F43F5E',
      volUp: 'rgba(16, 185, 129, 0.32)',
      volDown: 'rgba(244, 63, 94, 0.30)',
      fastMa: '#60A5FA',
      slowMa: '#F59E0B',
      poc: '#F59E0B',
      vaFill: 'rgba(59, 130, 246, 0.07)',
      vaStroke: 'rgba(96, 165, 250, 0.36)',
      vpvrUpVa: 'rgba(16, 185, 129, 0.40)',
      vpvrDownVa: 'rgba(244, 63, 94, 0.38)',
      vpvrUpOut: 'rgba(16, 185, 129, 0.15)',
      vpvrDownOut: 'rgba(244, 63, 94, 0.14)',
    },
  },
  'obsidian-gold': {
    id: 'obsidian-gold',
    name: '黑曜流金',
    englishName: 'Obsidian Atelier',
    tagline: '哑光碳黑配香槟流金光泽',
    isDark: true,
    swatches: ['#070709', '#111116', '#E0AF4F', '#10B981'],
    chartPalette: {
      bg: '#111116',
      surface: '#17171E',
      grid: 'rgba(224, 175, 79, 0.06)',
      border: 'rgba(255, 255, 255, 0.09)',
      text: '#B8B2A6',
      mutedText: '#7A756C',
      crosshair: '#9C8B68',
      crosshairLabelBg: '#26231D',
      up: '#10B981',
      down: '#F43F5E',
      volUp: 'rgba(16, 185, 129, 0.30)',
      volDown: 'rgba(244, 63, 94, 0.30)',
      fastMa: '#E5B557',
      slowMa: '#C084FC',
      poc: '#E5B557',
      vaFill: 'rgba(224, 175, 79, 0.07)',
      vaStroke: 'rgba(224, 175, 79, 0.36)',
      vpvrUpVa: 'rgba(16, 185, 129, 0.38)',
      vpvrDownVa: 'rgba(244, 63, 94, 0.36)',
      vpvrUpOut: 'rgba(16, 185, 129, 0.14)',
      vpvrDownOut: 'rgba(244, 63, 94, 0.13)',
    },
  },
  'emerald-private': {
    id: 'emerald-private',
    name: '翡翠私行',
    englishName: 'Emerald Vault',
    tagline: '深松墨绿配温润青玉强调',
    isDark: true,
    swatches: ['#050C0B', '#0C1716', '#14B8A6', '#2DD4BF'],
    chartPalette: {
      bg: '#0C1716',
      surface: '#11201F',
      grid: 'rgba(45, 212, 191, 0.065)',
      border: 'rgba(94, 234, 212, 0.12)',
      text: '#9AB8B3',
      mutedText: '#627E7A',
      crosshair: '#5EEAD4',
      crosshairLabelBg: '#162C2A',
      up: '#2DD4BF',
      down: '#FB7185',
      volUp: 'rgba(45, 212, 191, 0.30)',
      volDown: 'rgba(251, 113, 133, 0.28)',
      fastMa: '#2DD4BF',
      slowMa: '#FBBF24',
      poc: '#FBBF24',
      vaFill: 'rgba(20, 184, 166, 0.08)',
      vaStroke: 'rgba(45, 212, 191, 0.35)',
      vpvrUpVa: 'rgba(45, 212, 191, 0.38)',
      vpvrDownVa: 'rgba(251, 113, 133, 0.36)',
      vpvrUpOut: 'rgba(45, 212, 191, 0.14)',
      vpvrDownOut: 'rgba(251, 113, 133, 0.13)',
    },
  },
  'slate-nord': {
    id: 'slate-nord',
    name: '暮光极光',
    englishName: 'Aurora Indigo',
    tagline: '北欧灰蓝与柔紫极光层次',
    isDark: true,
    swatches: ['#090B14', '#121625', '#818CF8', '#34D399'],
    chartPalette: {
      bg: '#121625',
      surface: '#181E32',
      grid: 'rgba(129, 140, 248, 0.075)',
      border: 'rgba(165, 180, 252, 0.13)',
      text: '#A5B4CB',
      mutedText: '#6C7D99',
      crosshair: '#818CF8',
      crosshairLabelBg: '#232B45',
      up: '#34D399',
      down: '#FB7185',
      volUp: 'rgba(52, 211, 153, 0.30)',
      volDown: 'rgba(251, 113, 133, 0.28)',
      fastMa: '#818CF8',
      slowMa: '#FBBF24',
      poc: '#FBBF24',
      vaFill: 'rgba(129, 140, 248, 0.08)',
      vaStroke: 'rgba(129, 140, 248, 0.38)',
      vpvrUpVa: 'rgba(52, 211, 153, 0.38)',
      vpvrDownVa: 'rgba(251, 113, 133, 0.36)',
      vpvrUpOut: 'rgba(52, 211, 153, 0.14)',
      vpvrDownOut: 'rgba(251, 113, 133, 0.13)',
    },
  },
  'daylight-paper': {
    id: 'daylight-paper',
    name: '晨光瓷白',
    englishName: 'Porcelain Studio',
    tagline: '瑞士画廊级清透瓷白日间版',
    isDark: false,
    swatches: ['#ECEFF5', '#FFFFFF', '#2563EB', '#0D9488'],
    chartPalette: {
      bg: '#FFFFFF',
      surface: '#F8FAFC',
      grid: '#EFF3F8',
      border: '#E2E8F0',
      text: '#475569',
      mutedText: '#64748B',
      crosshair: '#64748B',
      crosshairLabelBg: '#0F172A',
      up: '#0D9488',
      down: '#E11D48',
      volUp: 'rgba(13, 148, 136, 0.26)',
      volDown: 'rgba(225, 29, 72, 0.22)',
      fastMa: '#2563EB',
      slowMa: '#D97706',
      poc: '#D97706',
      vaFill: 'rgba(37, 99, 235, 0.055)',
      vaStroke: 'rgba(37, 99, 235, 0.30)',
      vpvrUpVa: 'rgba(13, 148, 136, 0.35)',
      vpvrDownVa: 'rgba(225, 29, 72, 0.30)',
      vpvrUpOut: 'rgba(13, 148, 136, 0.13)',
      vpvrDownOut: 'rgba(225, 29, 72, 0.11)',
    },
  },
};

export function isValidThemeId(value: string | null | undefined): value is ThemeId {
  if (!value) return false;
  return Object.prototype.hasOwnProperty.call(THEMES, value);
}
