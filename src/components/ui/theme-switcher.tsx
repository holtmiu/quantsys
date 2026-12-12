import { Check, Moon, Palette, Sun } from 'lucide-react';
import { motion } from 'motion/react';
import { useTheme } from '../../theme/ThemeProvider';
import { Popover, PopoverContent, PopoverTrigger } from './popover';
import { SPRING_SNAPPY, SPRING_TACTILE } from './motion-primitives';
import { cn } from '../../lib/utils';

export function ThemeSwitcher() {
  const { themeId, theme, themes, setThemeId } = useTheme();

  return (
    <Popover>
      <PopoverTrigger asChild>
        <motion.button
          type="button"
          whileHover={{ y: -1 }}
          whileTap={{ scale: 0.96 }}
          transition={SPRING_TACTILE}
          aria-label="切换界面主题"
          title={`当前主题：${theme.name}`}
          className="inline-flex items-center gap-2 h-8 px-3 rounded-xl border border-[var(--qd-border-strong)] bg-[var(--qd-surface-elevated)]/80 hover:bg-[var(--qd-surface-hover)] text-xs font-medium text-[var(--qd-text)] transition-colors cursor-pointer shrink-0 shadow-xs"
        >
          <span
            className="h-2.5 w-2.5 rounded-full ring-2 ring-white/15 shrink-0 transition-transform"
            style={{ backgroundColor: theme.swatches[2] }}
          />
          <Palette className="h-3.5 w-3.5 text-[var(--qd-accent-text)]" />
          <span className="hidden xl:inline max-w-[96px] truncate">{theme.name}</span>
        </motion.button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-[340px] p-3">
        <div className="px-1.5 pb-2.5 mb-2.5 border-b border-[var(--qd-border)] flex items-center justify-between">
          <div>
            <div className="text-xs font-semibold text-[var(--qd-text)]">工作台外观与盘面主题</div>
            <div className="text-[11px] text-[var(--qd-text-muted)] mt-0.5">
              5 套精选长期盯盘配色 · 同步切换组件与 K 线画布
            </div>
          </div>
          <span className="h-7 w-7 rounded-lg bg-[var(--qd-surface-elevated)] border border-[var(--qd-border)] flex items-center justify-center shrink-0">
            {theme.isDark ? (
              <Moon className="h-3.5 w-3.5 text-[var(--qd-accent-text)]" />
            ) : (
              <Sun className="h-3.5 w-3.5 text-[var(--qd-warn)]" />
            )}
          </span>
        </div>

        <div className="space-y-1.5" role="radiogroup" aria-label="选择终端主题">
          {themes.map((item) => {
            const active = item.id === themeId;
            const [canvasBg, surfaceBg, accentHex, upHex] = item.swatches;
            return (
              <motion.button
                key={item.id}
                type="button"
                role="radio"
                aria-checked={active}
                whileHover={{ x: 2 }}
                whileTap={{ scale: 0.985 }}
                transition={SPRING_TACTILE}
                onClick={() => setThemeId(item.id)}
                className={cn(
                  'relative w-full text-left px-2.5 py-2 rounded-xl border transition-colors flex items-center gap-3 cursor-pointer overflow-hidden',
                  active
                    ? 'border-[var(--qd-accent)] bg-[var(--qd-accent-soft)]'
                    : 'border-transparent hover:border-[var(--qd-border-strong)] hover:bg-[var(--qd-surface-hover)]/75'
                )}
              >
                {/* Miniature Live Desk Thumbnail */}
                <div
                  className="h-10 w-14 rounded-lg shrink-0 p-1 flex gap-1 border border-black/20 overflow-hidden shadow-inner"
                  style={{ backgroundColor: canvasBg }}
                  aria-hidden="true"
                >
                  <div
                    className="w-3 rounded-[3px] flex flex-col gap-0.5 p-0.5"
                    style={{ backgroundColor: surfaceBg }}
                  >
                    <span className="h-1 w-full rounded-full" style={{ backgroundColor: accentHex }} />
                    <span className="h-0.5 w-2/3 rounded-full opacity-40" style={{ backgroundColor: upHex }} />
                    <span className="h-0.5 w-full rounded-full opacity-25" style={{ backgroundColor: item.chartPalette.text }} />
                  </div>
                  <div
                    className="flex-1 rounded-[3px] p-1 flex items-end justify-between gap-0.5"
                    style={{ backgroundColor: surfaceBg }}
                  >
                    <span className="w-1 h-2.5 rounded-[1px]" style={{ backgroundColor: item.chartPalette.down }} />
                    <span className="w-1 h-4 rounded-[1px]" style={{ backgroundColor: upHex }} />
                    <span className="w-1 h-3 rounded-[1px]" style={{ backgroundColor: upHex }} />
                    <span className="w-1 h-5 rounded-[1px]" style={{ backgroundColor: accentHex }} />
                  </div>
                </div>

                <div className="min-w-0 flex-1">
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

                <div className="shrink-0">
                  {active ? (
                    <motion.span
                      layoutId="theme-studio-active-check"
                      transition={SPRING_SNAPPY}
                      className="h-5 w-5 rounded-full bg-[var(--qd-accent)] text-white flex items-center justify-center shadow-sm"
                    >
                      <Check className="h-3 w-3" />
                    </motion.span>
                  ) : (
                    <span className="h-5 w-5 rounded-full border border-[var(--qd-border-strong)] block opacity-50" />
                  )}
                </div>
              </motion.button>
            );
          })}
        </div>
      </PopoverContent>
    </Popover>
  );
}
