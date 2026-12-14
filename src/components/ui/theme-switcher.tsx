import { Check, Moon, Palette, Sun } from 'lucide-react';
import { motion } from 'motion/react';
import { useTheme } from '../../theme/ThemeProvider';
import { Popover, PopoverContent, PopoverTrigger } from './popover';
import { SPRING_SNAPPY, SPRING_TACTILE } from './motion-primitives';
import { cn } from '../../lib/utils';

export function ThemeSwitcher() {
  const { themeId, theme, themes, setThemeId } = useTheme();
  const isDark = theme.isDark;

  return (
    <div className="inline-flex items-center gap-1.5 shrink-0">
      {/* Compact single-tap Light / Dark toggle on narrow phones (< sm) */}
      <motion.button
        type="button"
        whileTap={{ scale: 0.94 }}
        transition={SPRING_TACTILE}
        onClick={() => setThemeId(isDark ? 'apple-light' : 'macos-graphite')}
        aria-label={isDark ? '切换至浅色模式' : '切换至深色模式'}
        title={isDark ? '切换至浅色模式' : '切换至深色模式'}
        className="sm:hidden inline-flex items-center justify-center h-9 w-9 rounded-xl border border-[var(--qd-border)] bg-[var(--qd-surface)] text-[var(--qd-text-secondary)] active:bg-[var(--qd-surface-hover)] transition-colors cursor-pointer shrink-0"
      >
        {isDark ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
      </motion.button>

      {/* Apple Segmented Quick Light / Graphite Dark Switch (sm+) */}
      <div
        role="group"
        aria-label="浅色与深色模式快速切换"
        className="hidden sm:inline-flex items-center p-0.5 rounded-[10px] bg-[var(--qd-surface-elevated)] border border-[var(--qd-border)]"
      >
        <button
          type="button"
          data-testid="theme-toggle-light"
          aria-pressed={!isDark}
          onClick={() => setThemeId('apple-light')}
          title="清透浅色 (Apple Finance Light)"
          className={cn(
            'h-7 px-2.5 rounded-[8px] text-[12px] font-medium inline-flex items-center gap-1.5 transition-all cursor-pointer',
            !isDark
              ? 'bg-[var(--qd-surface)] text-[var(--qd-text)] shadow-xs'
              : 'text-[var(--qd-text-muted)] hover:text-[var(--qd-text)]'
          )}
        >
          <Sun className="h-3.5 w-3.5" />
          <span className="hidden lg:inline">浅色</span>
        </button>
        <button
          type="button"
          data-testid="theme-toggle-dark"
          aria-pressed={isDark}
          onClick={() => setThemeId('macos-graphite')}
          title="石墨深色 (macOS Sequoia Graphite)"
          className={cn(
            'h-7 px-2.5 rounded-[8px] text-[12px] font-medium inline-flex items-center gap-1.5 transition-all cursor-pointer',
            isDark
              ? 'bg-[var(--qd-surface)] text-[var(--qd-text)] shadow-xs'
              : 'text-[var(--qd-text-muted)] hover:text-[var(--qd-text)]'
          )}
        >
          <Moon className="h-3.5 w-3.5" />
          <span className="hidden lg:inline">深色</span>
        </button>
      </div>

      {/* Extended Theme Studio Popover */}
      <Popover>
        <PopoverTrigger asChild>
          <motion.button
            type="button"
            whileTap={{ scale: 0.96 }}
            transition={SPRING_TACTILE}
            aria-label="更多盘面配色"
            title={`当前主题：${theme.name}`}
            className="hidden sm:inline-flex items-center justify-center h-8 w-8 rounded-[10px] border border-[var(--qd-border)] bg-[var(--qd-surface)] hover:bg-[var(--qd-surface-hover)] text-[var(--qd-text-secondary)] hover:text-[var(--qd-text)] transition-colors cursor-pointer shrink-0"
          >
            <Palette className="h-3.5 w-3.5" />
          </motion.button>
        </PopoverTrigger>
        <PopoverContent align="end" className="w-[min(332px,calc(100vw-24px))] p-3">
          <div className="px-1.5 pb-2.5 mb-2 border-b border-[var(--qd-border)] flex items-center justify-between">
            <div>
              <div className="text-[13px] font-semibold text-[var(--qd-text)]">工作台外观主题</div>
              <div className="text-[11px] text-[var(--qd-text-muted)] mt-0.5">
                同步切换界面材质与 K 线画布配色
              </div>
            </div>
          </div>

          <div className="space-y-1" role="radiogroup" aria-label="选择终端主题">
            {themes.map((item) => {
              const active = item.id === themeId;
              const [canvasBg, surfaceBg, accentHex, upHex] = item.swatches;
              return (
                <button
                  key={item.id}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  onClick={() => setThemeId(item.id)}
                  className={cn(
                    'w-full text-left px-2.5 py-2 rounded-xl border transition-colors flex items-center gap-3 cursor-pointer',
                    active
                      ? 'border-[var(--qd-accent)]/40 bg-[var(--qd-accent-soft)]'
                      : 'border-transparent hover:bg-[var(--qd-surface-hover)]'
                  )}
                >
                  <div
                    className="h-9 w-12 rounded-lg shrink-0 p-1 flex gap-1 border border-black/10 overflow-hidden"
                    style={{ backgroundColor: canvasBg }}
                    aria-hidden="true"
                  >
                    <div
                      className="w-2.5 rounded-[3px] flex flex-col gap-0.5 p-0.5"
                      style={{ backgroundColor: surfaceBg }}
                    >
                      <span className="h-1 w-full rounded-full" style={{ backgroundColor: accentHex }} />
                      <span className="h-0.5 w-2/3 rounded-full opacity-40" style={{ backgroundColor: upHex }} />
                    </div>
                    <div
                      className="flex-1 rounded-[3px] p-1 flex items-end justify-between gap-0.5"
                      style={{ backgroundColor: surfaceBg }}
                    >
                      <span className="w-1 h-2 rounded-[1px]" style={{ backgroundColor: item.chartPalette.down }} />
                      <span className="w-1 h-3.5 rounded-[1px]" style={{ backgroundColor: upHex }} />
                      <span className="w-1 h-4 rounded-[1px]" style={{ backgroundColor: accentHex }} />
                    </div>
                  </div>

                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <span className="text-[12.5px] font-semibold text-[var(--qd-text)]">
                        {item.name}
                      </span>
                      <span className="text-[10.5px] text-[var(--qd-text-muted)]">
                        {item.englishName}
                      </span>
                    </div>
                    <p className="text-[11px] text-[var(--qd-text-secondary)] truncate mt-0.5">
                      {item.tagline}
                    </p>
                  </div>

                  <div className="shrink-0">
                    {active ? (
                      <motion.span
                        layoutId="theme-studio-active-check"
                        transition={SPRING_SNAPPY}
                        className="h-5 w-5 rounded-full bg-[var(--qd-accent)] text-white flex items-center justify-center"
                      >
                        <Check className="h-3 w-3" />
                      </motion.span>
                    ) : (
                      <span className="h-4.5 w-4.5 rounded-full border border-[var(--qd-border-strong)] block opacity-50" />
                    )}
                  </div>
                </button>
              );
            })}
          </div>
        </PopoverContent>
      </Popover>
    </div>
  );
}
