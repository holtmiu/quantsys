import { SYMBOLS, type SymbolMeta } from './marketGenerator.ts';
import type { AssetClass, SymbolId } from './types.ts';

const SYMBOL_ALIASES: Record<SymbolId, string[]> = {
  'BTC/USDT': ['btc', 'btcusdt', 'bitcoin', '比特币', '大饼', 'binance', '币安', 'crypto', '加密'],
  'ETH/USDT': ['eth', 'ethusdt', 'ethereum', '以太坊', '二饼', 'okx', '欧易', 'crypto', '加密'],
  'SOL/USDT': ['sol', 'solusdt', 'solana', '索拉纳', 'bybit', 'crypto', '加密'],
  'NVDA.US': ['nvda', 'nvidia', '英伟达', '美股', 'ai', '芯片', 'ibkr', '盈透'],
  'AAPL.US': ['aapl', 'apple', '苹果', '美股', 'alpaca'],
  '00700.HK': ['00700', '700', 'tencent', 'tcehy', '腾讯', '腾讯控股', '港股', 'futu', '富途'],
  '600519.SH': ['600519', 'moutai', 'maotai', '茅台', '贵州茅台', 'a股', 'qmt', '白酒'],
  'IF2506.CFFEX': ['if2506', 'if', 'hs300', 'csi300', '沪深300', '股指期货', '期货', '中金所', 'ctp'],
};

export interface SymbolSearchOptions {
  query: string;
  assetFilter?: 'ALL' | 'FAVORITES' | AssetClass;
  favorites?: SymbolId[];
  recent?: SymbolId[];
  catalog?: SymbolMeta[];
}

/**
 * Ranks and filters multi-asset symbols by code, Chinese/English name, venue, or common aliases.
 */
export function searchSymbols(options: SymbolSearchOptions): SymbolMeta[] {
  const { query, assetFilter = 'ALL', favorites = [], recent = [], catalog = SYMBOLS } = options;
  const favSet = new Set<SymbolId>(favorites);
  const recentRank = new Map<SymbolId, number>();
  recent.forEach((sym, idx) => recentRank.set(sym, idx));

  const q = query.trim().toLowerCase();

  let pool = catalog;
  if (assetFilter === 'FAVORITES') {
    pool = catalog.filter((s) => favSet.has(s.symbol));
  } else if (assetFilter !== 'ALL') {
    pool = catalog.filter((s) => s.assetClass === assetFilter);
  }

  if (!q) {
    return [...pool].sort((a, b) => {
      const aFav = favSet.has(a.symbol) ? 1 : 0;
      const bFav = favSet.has(b.symbol) ? 1 : 0;
      if (aFav !== bFav) return bFav - aFav;
      const aRec = recentRank.has(a.symbol) ? recentRank.get(a.symbol)! : 999;
      const bRec = recentRank.has(b.symbol) ? recentRank.get(b.symbol)! : 999;
      if (aRec !== bRec) return aRec - bRec;
      return catalog.indexOf(a) - catalog.indexOf(b);
    });
  }

  const scored: Array<{ item: SymbolMeta; score: number }> = [];
  for (const item of pool) {
    const symLower = item.symbol.toLowerCase();
    const nameLower = item.name.toLowerCase();
    const venueLower = item.defaultVenue.toLowerCase();
    const aliases = SYMBOL_ALIASES[item.symbol] ?? [];

    let score = 0;
    if (symLower === q) score = 100;
    else if (symLower.startsWith(q)) score = 85;
    else if (aliases.some((al) => al === q)) score = 80;
    else if (aliases.some((al) => al.startsWith(q))) score = 70;
    else if (symLower.includes(q)) score = 60;
    else if (nameLower.includes(q)) score = 55;
    else if (venueLower.includes(q)) score = 45;
    else if (aliases.some((al) => al.includes(q))) score = 40;

    if (score > 0) {
      if (favSet.has(item.symbol)) score += 5;
      scored.push({ item, score });
    }
  }

  return scored
    .sort((a, b) => b.score - a.score || catalog.indexOf(a.item) - catalog.indexOf(b.item))
    .map((s) => s.item);
}

/**
 * Cycles forward or backward through a list of symbols for instant quick switching.
 */
export function getAdjacentSymbol(
  current: SymbolId,
  direction: 'prev' | 'next',
  pool: SymbolMeta[] = SYMBOLS
): SymbolId {
  if (pool.length === 0) return current;
  const idx = pool.findIndex((s) => s.symbol === current);
  if (idx < 0) return pool[0].symbol;
  const nextIdx =
    direction === 'next' ? (idx + 1) % pool.length : (idx - 1 + pool.length) % pool.length;
  return pool[nextIdx].symbol;
}
