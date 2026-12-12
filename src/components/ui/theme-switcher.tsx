import { Check, Moon, Palette, Sun } from 'lucide-react';
import { useTheme } from '../../theme/ThemeProvider';
import { Popover, PopoverContent, PopoverTrigger } from './popover';
import { cn } from '../../lib/utils';

export function ThemeSwitcher() {
  const { themeId, theme, themes, setThemeId } = useTheme();

  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label="切换界面主题"
          title={`当前主题：${theme.name}`}
          className="inline-flex items-center gap-1.5 h-7 px-2.5 rounded-md border border-[var(--qd-border-strong)] bg-[var(--qd-surface-alt)] hover:bg-[var(--qd-surface-hover)] text-xs font-medium text-[var(--qd-text-secondary)] hover:text-[var(--qd-text)] transition-colors cursor-pointer shrink-0"
        >
          <span
            className="h-2.5 w-2.5 rounded-full border border-white/20 shrink-0"
            style={{ backgroundColor: theme.swatches[2] }}
          />
          <Palette className="h-3.5 w-3.5 text-[var(--qd-accent-text)]" />
          <span className="hidden xl:inline max-w-[92px] truncate">{theme.name}</span>
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-[300px] p-2.5">
        <div className="px-2 pb-2 mb-2 border-b border-[var(--qd-border)] flex items-center justify-between">
          <div>
            <div className="text-xs font-semibold text-[var(--qd-text)]">外观主题与盘面配色</div>
            <div className="text-[11px] text-[var(--qd-text-muted)]">
              同步切换全局组件与 K 线画布主题
            </div>
          </div>
          {theme.isDark ? (
            <Moon className="h-3.5 w-3.5 text-[var(--qd-text-muted)]" />
          ) : (
            <Sun className="h-3.5 w-3.5 text-[var(--qd-warn)]" />
          )}
        </div>

        <div className="space-y-1.5" role="radiogroup" aria-label="选择终端主题">
          {themes.map((item) => {
            const active = item.id === themeId;
            return (
              <button
                key={item.id}
                type="button"
                role="radio"
                aria-checked={active}
                onClick={() => setThemeId(item.id)}
                className={cn(
                  'w-full text-left px-2.5 py-2 rounded-lg border transition-colors flex items-center justify-between gap-2.5 cursor-pointer',
                  active
                    ? 'border-[var(--qd-accent)] bg-[var(--qd-accent-soft)]'
                    : 'border-transparent hover:border-[var(--qd-border)] hover:bg-[var(--qd-surface-hover)]'
                )}
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5">
                    <span className="text-xs font-semibold text-[var(--qd-text)]">
                      {item.name}
                    </span>
                    <span className="text-[10px] font-mono text-[var(--qd-text-muted)]">
                      {item.englishName}
                    </span>
                  </div>
                  <p className="text-[11px] text-[var(--qd-text-secondary)] truncate mt-0.5">
                    {item.tagline}
                  </p>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  <div className="flex items-center -space-x-1">
                    {item.swatches.map((hex, idx) => (
                      <span
                        key={`${item.id}-${idx}`}
                        className="h-3.5 w-3.5 rounded-full border border-black/25 shadow-xs"
                        style={{ backgroundColor: hex }}
                      />
                    ))}
                  </div>
                  <span
                    className={cn(
                      'h-4 w-4 rounded-full flex items-center justify-center',
                      active
                        ? 'bg-[var(--qd-accent)] text-white'
                        : 'text-transparent'
                    )}
                  >
                    <Check className="h-2.5 w-2.5" />
                  </span>
                </div>
              </button>
            );
          })}
        </div>
      </PopoverContent>
    </Popover>
  );
}
