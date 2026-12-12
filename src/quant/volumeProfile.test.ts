import assert from 'node:assert/strict';
import test from 'node:test';
import { computeVisibleVolumeProfile } from './volumeProfile.ts';
import type { Candle } from './types.ts';

test('computeVisibleVolumeProfile computes POC, 70% Value Area, and preserves total volume', () => {
  const candles: Candle[] = [];
  const baseTs = 1710000000;
  // Cluster heavy volume around $100-$102, light volume around $95 and $110
  for (let i = 0; i < 40; i++) {
    const inCluster = i >= 10 && i < 30;
    const open = inCluster ? 100.5 : i < 10 ? 95.5 : 109.2;
    const close = inCluster ? 101.4 : i < 10 ? 96.0 : 108.4;
    const high = Math.max(open, close) + 0.6;
    const low = Math.min(open, close) - 0.6;
    const volume = inCluster ? 500 : 40;
    candles.push({
      time: baseTs + i * 3600,
      open,
      high,
      low,
      close,
      volume,
    });
  }

  const vp = computeVisibleVolumeProfile(candles, { binCount: 30, valueAreaPct: 0.7 });
  assert.ok(vp, 'expected non-null volume profile');
  assert.equal(vp.bins.length, 30);

  const expectedTotal = candles.reduce((sum, c) => sum + c.volume, 0);
  assert.ok(Math.abs(vp.totalVolume - expectedTotal) < 1e-6, 'total volume must be conserved');

  // POC should fall right inside the dense $100-$102 cluster
  assert.ok(
    vp.pocPrice >= 99.5 && vp.pocPrice <= 102.5,
    `expected POC near cluster (99.5..102.5), got ${vp.pocPrice}`
  );
  assert.ok(vp.valPrice <= vp.pocPrice && vp.pocPrice <= vp.vahPrice, 'VAL <= POC <= VAH');

  const vaVol = vp.bins
    .filter((b) => b.inValueArea)
    .reduce((sum, b) => sum + b.totalVolume, 0);
  assert.ok(vaVol / vp.totalVolume >= 0.7, 'Value Area should contain >= 70% of volume');
  assert.equal(vp.currentPriceZone, 'ABOVE_VAH', 'last close at 108.4 should be above VAH');
});

test('computeVisibleVolumeProfile handles flat prices and zero volume gracefully', () => {
  const flat: Candle[] = [
    { time: 1, open: 50, high: 50, low: 50, close: 50, volume: 120 },
    { time: 2, open: 50, high: 50, low: 50, close: 50, volume: 80 },
  ];
  const vp = computeVisibleVolumeProfile(flat, { binCount: 16 });
  assert.ok(vp);
  assert.ok(Math.abs(vp.totalVolume - 200) < 1e-6);
  assert.ok(Math.abs(vp.pocPrice - 50) < 0.2);

  const zeroVol: Candle[] = [{ time: 1, open: 50, high: 52, low: 48, close: 51, volume: 0 }];
  assert.equal(computeVisibleVolumeProfile(zeroVol), null);
});
