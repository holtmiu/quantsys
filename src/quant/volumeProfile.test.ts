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

test('computeVisibleVolumeProfile detects overhead LVN vacuum when price holds above POC below thin VAH zone', () => {
  const candles: Candle[] = [];
  const baseTs = 1710000000;
  // Primary POC cluster around 47400-47550 (~38% of total volume)
  for (let i = 0; i < 16; i++) {
    candles.push({
      time: baseTs + i * 900,
      open: 47420,
      high: 47550,
      low: 47400,
      close: 47510,
      volume: 420,
    });
  }
  // Upper distribution node around 48200-48380 establishing VAH (~36% of total volume)
  for (let i = 16; i < 32; i++) {
    candles.push({
      time: baseTs + i * 900,
      open: 48220,
      high: 48380,
      low: 48180,
      close: 48300,
      volume: 380,
    });
  }
  // Lower tail around 46800-47100 (~18% of total volume)
  for (let i = 32; i < 40; i++) {
    candles.push({
      time: baseTs + i * 900,
      open: 46850,
      high: 47080,
      low: 46820,
      close: 47000,
      volume: 320,
    });
  }
  // Thin LVN vacuum zone between 47600 and 48150 + current price sitting just above POC at 47660
  for (let i = 40; i < 46; i++) {
    candles.push({
      time: baseTs + i * 900,
      open: 47600,
      high: 47720,
      low: 47580,
      close: 47660,
      volume: 50,
    });
  }

  const vp = computeVisibleVolumeProfile(candles, { binCount: 36, valueAreaPct: 0.7 });
  assert.ok(vp, 'expected valid profile');
  assert.ok(vp.pocPrice < 47660 && vp.vahPrice > 48000, `expected POC (${vp.pocPrice}) < 47660 < VAH (${vp.vahPrice})`);
  assert.equal(vp.overheadLvnVacuum, true, 'expected overhead LVN vacuum to be detected');
  assert.ok(vp.overheadDensityRatio <= 0.42, `expected thin overhead density <= 0.42, got ${vp.overheadDensityRatio}`);
});

test('computeVisibleVolumeProfile detects downside LVN air-pocket beneath POC when spot hugs POC, and suppresses it far above POC', () => {
  const candles: Candle[] = [];
  const baseTs = 1710000000;
  // Lower support shelf around 46500-46700
  for (let i = 0; i < 14; i++) {
    candles.push({
      time: baseTs + i * 3600,
      open: 46520,
      high: 46680,
      low: 46500,
      close: 46620,
      volume: 380,
    });
  }
  // Thin LVN air-pocket between 46750 and 47600 (only 2 low-volume bars)
  candles.push(
    { time: baseTs + 14 * 3600, open: 46700, high: 47250, low: 46680, close: 47200, volume: 35 },
    { time: baseTs + 15 * 3600, open: 47200, high: 47760, low: 47180, close: 47740, volume: 35 }
  );
  // Heavy POC cluster around 47750-47880
  for (let i = 16; i < 42; i++) {
    candles.push({
      time: baseTs + i * 3600,
      open: 47770,
      high: 47880,
      low: 47740,
      close: 47815,
      volume: 520,
    });
  }

  const vpNearPoc = computeVisibleVolumeProfile(candles, { binCount: 36, valueAreaPct: 0.7 });
  assert.ok(vpNearPoc, 'expected valid profile near POC');
  assert.equal(vpNearPoc.downsideLvnVacuum, true, 'expected downside LVN air-pocket below POC to trigger when spot hugs POC');
  assert.ok(
    vpNearPoc.downsideDensityRatio < 0.4,
    `expected thin downside density < 0.4, got ${vpNearPoc.downsideDensityRatio}`
  );

  // If spot rallies strongly > 1% above POC, downside breakdown air-pocket should NOT fire
  const rallied = [
    ...candles,
    { time: baseTs + 42 * 3600, open: 47820, high: 48650, low: 47810, close: 48600, volume: 220 },
  ];
  const vpFarAbove = computeVisibleVolumeProfile(rallied, { binCount: 36, valueAreaPct: 0.7 });
  assert.ok(vpFarAbove);
  assert.equal(
    vpFarAbove.downsideLvnVacuum,
    false,
    'expected downsideLvnVacuum to stay false when spot has rallied well above POC'
  );
});


