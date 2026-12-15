import type { MaStrategyConfig, StrategyMode, Timeframe } from '../types.ts';

export type StrategyCategory = 'SHORT_TERM' | 'LONG_TERM' | 'HYBRID';

export type StrategyParamGroup = 'CORE' | 'RISK' | 'STRUCTURE' | 'EXECUTION';

export type StrategyParamFieldType = 'number' | 'boolean' | 'select';

export interface StrategyParamOption {
  value: string;
  label: string;
}

export interface StrategyParamField {
  key: keyof MaStrategyConfig;
  label: string;
  helperText?: string;
  type: StrategyParamFieldType;
  group: StrategyParamGroup;
  min?: number;
  max?: number;
  step?: number;
  unit?: string;
  options?: StrategyParamOption[];
  defaultValue: number | boolean | string;
}

export interface QuantStrategyPlugin {
  id: StrategyMode;
  name: string;
  shortName: string;
  category: StrategyCategory;
  recommendedTimeframes: Timeframe[];
  description: string;
  exitModelNote: string;
  defaultConfig: MaStrategyConfig;
  paramSchema: StrategyParamField[];
}

export const STRATEGY_PARAM_GROUP_LABELS: Record<StrategyParamGroup, string> = {
  CORE: '核心信号参数',
  RISK: '风控与仓位定额',
  STRUCTURE: '结构与过滤条件',
  EXECUTION: '回测成交假设',
};

const BASE_EXECUTION_FIELDS: StrategyParamField[] = [
  {
    key: 'commissionBps',
    label: '单边手续费',
    helperText: 'Taker 基准约 4 bps (0.04%)',
    type: 'number',
    group: 'EXECUTION',
    min: 0,
    max: 50,
    step: 0.5,
    unit: 'bps',
    defaultValue: 4,
  },
  {
    key: 'slippageBps',
    label: '单边滑点',
    type: 'number',
    group: 'EXECUTION',
    min: 0,
    max: 50,
    step: 0.5,
    unit: 'bps',
    defaultValue: 2,
  },
  {
    key: 'initialCapital',
    label: '回测初始资金',
    type: 'number',
    group: 'EXECUTION',
    min: 500,
    max: 10000000,
    step: 1000,
    unit: 'USDT',
    defaultValue: 100000,
  },
];

const ICT_STRUCTURE_FIELDS: StrategyParamField[] = [
  {
    key: 'ictSwingLookback',
    label: '摆动分形窗口',
    helperText: '因果确认半径 (bars)，越大结构越稳',
    type: 'number',
    group: 'STRUCTURE',
    min: 2,
    max: 8,
    step: 1,
    unit: 'K线',
    defaultValue: 3,
  },
  {
    key: 'ictRequireDiscountPremium',
    label: '折价/溢价区过滤',
    helperText: '多单限制在折价区、空单限制在溢价区',
    type: 'boolean',
    group: 'STRUCTURE',
    defaultValue: true,
  },
  {
    key: 'ictUseFvgEntry',
    label: 'FVG 缺口回踩入场',
    type: 'boolean',
    group: 'STRUCTURE',
    defaultValue: true,
  },
  {
    key: 'ictUseOrderBlockEntry',
    label: 'Order Block 订单块入场',
    type: 'boolean',
    group: 'STRUCTURE',
    defaultValue: true,
  },
  {
    key: 'ictUseLiquiditySweep',
    label: '流动性猎杀反转 (Sweep)',
    type: 'boolean',
    group: 'STRUCTURE',
    defaultValue: true,
  },
];

export const STRATEGY_PLUGINS: Record<StrategyMode, QuantStrategyPlugin> = {
  INTRADAY_ICT_SNIPER: {
    id: 'INTRADAY_ICT_SNIPER',
    name: '日内流动性狙击',
    shortName: 'ICT 日内狙击',
    category: 'SHORT_TERM',
    recommendedTimeframes: ['5m', '15m', '1h'],
    description:
      '专为 5m–1h 设计的顺势折价/溢价狙击模型：结合 EMA200 大周期多空锁、FVG/OB 三阶段回踩与 1.5R 减半保本 + 追踪止盈。',
    exitModelNote: '自动执行 1.5R 分批止盈 50% + 保本移动止损 + ATR 尾仓追踪（无固定止盈上限）',
    defaultConfig: {
      strategyMode: 'INTRADAY_ICT_SNIPER',
      fastPeriod: 9,
      slowPeriod: 26,
      maType: 'EMA',
      positionSizePct: 60,
      stopLossPct: 2.2,
      takeProfitPct: 6.0,
      atrFilterEnabled: true,
      atrPeriod: 14,
      commissionBps: 4,
      slippageBps: 2,
      initialCapital: 100000,
      allowShort: true,
      ictSwingLookback: 3,
      ictRequireDiscountPremium: true,
      ictUseFvgEntry: true,
      ictUseOrderBlockEntry: true,
      ictUseLiquiditySweep: true,
      htfTrendFilterEnabled: true,
    },
    paramSchema: [
      {
        key: 'fastPeriod',
        label: '快线 EMA 周期',
        type: 'number',
        group: 'CORE',
        min: 3,
        max: 30,
        step: 1,
        unit: '根',
        defaultValue: 9,
      },
      {
        key: 'slowPeriod',
        label: '慢线 EMA 周期',
        type: 'number',
        group: 'CORE',
        min: 10,
        max: 120,
        step: 1,
        unit: '根',
        defaultValue: 26,
      },
      {
        key: 'atrPeriod',
        label: 'ATR 波动周期',
        type: 'number',
        group: 'CORE',
        min: 7,
        max: 30,
        step: 1,
        unit: '根',
        defaultValue: 14,
      },
      {
        key: 'stopLossPct',
        label: '最大初始止损保护',
        helperText: '结构止损过宽时的风控兜底上限',
        type: 'number',
        group: 'RISK',
        min: 0.5,
        max: 8,
        step: 0.1,
        unit: '%',
        defaultValue: 2.2,
      },
      {
        key: 'positionSizePct',
        label: '名义仓位上限',
        type: 'number',
        group: 'RISK',
        min: 10,
        max: 95,
        step: 5,
        unit: '%',
        defaultValue: 60,
      },
      {
        key: 'allowShort',
        label: '允许合约做空',
        type: 'boolean',
        group: 'RISK',
        defaultValue: true,
      },
      {
        key: 'ictSwingLookback',
        label: '摆动分形窗口',
        type: 'number',
        group: 'STRUCTURE',
        min: 2,
        max: 6,
        step: 1,
        unit: 'K线',
        defaultValue: 3,
      },
      {
        key: 'htfTrendFilterEnabled',
        label: 'EMA200 大周期多空锁',
        helperText: '防止逆势抄底接飞刀，仅顺主趋势开仓',
        type: 'boolean',
        group: 'STRUCTURE',
        defaultValue: true,
      },
      {
        key: 'ictRequireDiscountPremium',
        label: '严格折价/溢价区约束',
        type: 'boolean',
        group: 'STRUCTURE',
        defaultValue: true,
      },
      ...BASE_EXECUTION_FIELDS,
    ],
  },

  SWING_VOL_TREND: {
    id: 'SWING_VOL_TREND',
    name: '长线波动率吊灯趋势',
    shortName: '吊灯长线趋势',
    category: 'LONG_TERM',
    recommendedTimeframes: ['4h', '1d', '1w'],
    description:
      '面向 4h/1d 波段的主升浪趋势捕获模型：以 Keltner 突破与均线排列确认趋势，通过 ATR 吊灯追踪止盈完整吃透大级别行情。',
    exitModelNote: '采用 ATR 吊灯动态追踪止盈（无固定止盈上限，避免过早下车）',
    defaultConfig: {
      strategyMode: 'SWING_VOL_TREND',
      fastPeriod: 20,
      slowPeriod: 50,
      maType: 'EMA',
      positionSizePct: 80,
      stopLossPct: 6.0,
      takeProfitPct: 18.0,
      atrFilterEnabled: true,
      atrPeriod: 14,
      commissionBps: 4,
      slippageBps: 2,
      initialCapital: 100000,
      allowShort: false,
      ictSwingLookback: 4,
      ictRequireDiscountPremium: false,
      ictUseFvgEntry: false,
      ictUseOrderBlockEntry: false,
      ictUseLiquiditySweep: false,
      htfTrendFilterEnabled: true,
    },
    paramSchema: [
      {
        key: 'fastPeriod',
        label: '趋势快线 EMA',
        type: 'number',
        group: 'CORE',
        min: 8,
        max: 60,
        step: 1,
        unit: '根',
        defaultValue: 20,
      },
      {
        key: 'slowPeriod',
        label: '趋势慢线 EMA',
        type: 'number',
        group: 'CORE',
        min: 20,
        max: 200,
        step: 1,
        unit: '根',
        defaultValue: 50,
      },
      {
        key: 'atrPeriod',
        label: '吊灯 ATR 周期',
        helperText: '用于计算 Keltner 突破轨与吊灯追踪止损',
        type: 'number',
        group: 'CORE',
        min: 7,
        max: 30,
        step: 1,
        unit: '根',
        defaultValue: 14,
      },
      {
        key: 'stopLossPct',
        label: '最大初始止损地板',
        helperText: '长线宽止损保护，最高支持 12%',
        type: 'number',
        group: 'RISK',
        min: 2,
        max: 12,
        step: 0.5,
        unit: '%',
        defaultValue: 6.0,
      },
      {
        key: 'positionSizePct',
        label: '名义仓位上限',
        type: 'number',
        group: 'RISK',
        min: 10,
        max: 95,
        step: 5,
        unit: '%',
        defaultValue: 80,
      },
      {
        key: 'allowShort',
        label: '熊市允许趋势做空',
        type: 'boolean',
        group: 'RISK',
        defaultValue: false,
      },
      ...BASE_EXECUTION_FIELDS,
    ],
  },

  MA_ICT_CONFLUENCE: {
    id: 'MA_ICT_CONFLUENCE',
    name: '均线 × ICT 共振策略',
    shortName: 'MA+ICT 共振',
    category: 'HYBRID',
    recommendedTimeframes: ['15m', '1h', '4h'],
    description:
      '结合均线趋势过滤与 ICT 流动性结构（BOS/CHoCH、FVG、Order Block）的均衡型双引擎，兼顾胜率与信号频率。',
    exitModelNote: '支持固定止盈比例与结构反转平仓',
    defaultConfig: {
      strategyMode: 'MA_ICT_CONFLUENCE',
      fastPeriod: 9,
      slowPeriod: 26,
      maType: 'EMA',
      positionSizePct: 50,
      stopLossPct: 2.5,
      takeProfitPct: 6.0,
      atrFilterEnabled: true,
      atrPeriod: 14,
      commissionBps: 4,
      slippageBps: 2,
      initialCapital: 100000,
      allowShort: true,
      ictSwingLookback: 3,
      ictRequireDiscountPremium: true,
      ictUseFvgEntry: true,
      ictUseOrderBlockEntry: true,
      ictUseLiquiditySweep: true,
      htfTrendFilterEnabled: true,
    },
    paramSchema: [
      {
        key: 'maType',
        label: '均线类型',
        type: 'select',
        group: 'CORE',
        options: [
          { value: 'EMA', label: 'EMA 指数均线' },
          { value: 'SMA', label: 'SMA 简单均线' },
        ],
        defaultValue: 'EMA',
      },
      {
        key: 'fastPeriod',
        label: '快线周期',
        type: 'number',
        group: 'CORE',
        min: 3,
        max: 50,
        step: 1,
        unit: '根',
        defaultValue: 9,
      },
      {
        key: 'slowPeriod',
        label: '慢线周期',
        type: 'number',
        group: 'CORE',
        min: 10,
        max: 200,
        step: 1,
        unit: '根',
        defaultValue: 26,
      },
      {
        key: 'stopLossPct',
        label: '止损比例',
        type: 'number',
        group: 'RISK',
        min: 0.5,
        max: 15,
        step: 0.2,
        unit: '%',
        defaultValue: 2.5,
      },
      {
        key: 'takeProfitPct',
        label: '固定止盈比例',
        type: 'number',
        group: 'RISK',
        min: 1,
        max: 40,
        step: 0.5,
        unit: '%',
        defaultValue: 6.0,
      },
      {
        key: 'positionSizePct',
        label: '单笔仓位比例',
        type: 'number',
        group: 'RISK',
        min: 10,
        max: 95,
        step: 5,
        unit: '%',
        defaultValue: 50,
      },
      {
        key: 'allowShort',
        label: '允许做空',
        type: 'boolean',
        group: 'RISK',
        defaultValue: true,
      },
      {
        key: 'atrFilterEnabled',
        label: 'ATR 波动率门槛',
        type: 'boolean',
        group: 'STRUCTURE',
        defaultValue: true,
      },
      {
        key: 'atrPeriod',
        label: 'ATR 周期',
        type: 'number',
        group: 'STRUCTURE',
        min: 7,
        max: 30,
        step: 1,
        unit: '根',
        defaultValue: 14,
      },
      ...ICT_STRUCTURE_FIELDS,
      ...BASE_EXECUTION_FIELDS,
    ],
  },

  ICT_PRICE_ACTION: {
    id: 'ICT_PRICE_ACTION',
    name: '纯 ICT 价格行为',
    shortName: '纯 ICT 结构',
    category: 'SHORT_TERM',
    recommendedTimeframes: ['15m', '1h', '4h'],
    description:
      '完全基于聪明钱价格结构（BOS/CHoCH、FVG、Order Block、流动性扫损）执行入场与风控，不依赖滞后均线交叉。',
    exitModelNote: '按设定止盈比例或反向 BOS/CHoCH 结构触发平仓',
    defaultConfig: {
      strategyMode: 'ICT_PRICE_ACTION',
      fastPeriod: 9,
      slowPeriod: 26,
      maType: 'EMA',
      positionSizePct: 50,
      stopLossPct: 2.2,
      takeProfitPct: 5.5,
      atrFilterEnabled: false,
      atrPeriod: 14,
      commissionBps: 4,
      slippageBps: 2,
      initialCapital: 100000,
      allowShort: true,
      ictSwingLookback: 3,
      ictRequireDiscountPremium: true,
      ictUseFvgEntry: true,
      ictUseOrderBlockEntry: true,
      ictUseLiquiditySweep: true,
      htfTrendFilterEnabled: false,
    },
    paramSchema: [
      {
        key: 'stopLossPct',
        label: '结构止损上限',
        type: 'number',
        group: 'RISK',
        min: 0.5,
        max: 12,
        step: 0.2,
        unit: '%',
        defaultValue: 2.2,
      },
      {
        key: 'takeProfitPct',
        label: '目标止盈比例',
        type: 'number',
        group: 'RISK',
        min: 1,
        max: 35,
        step: 0.5,
        unit: '%',
        defaultValue: 5.5,
      },
      {
        key: 'positionSizePct',
        label: '单笔仓位比例',
        type: 'number',
        group: 'RISK',
        min: 10,
        max: 95,
        step: 5,
        unit: '%',
        defaultValue: 50,
      },
      {
        key: 'allowShort',
        label: '允许做空',
        type: 'boolean',
        group: 'RISK',
        defaultValue: true,
      },
      ...ICT_STRUCTURE_FIELDS,
      ...BASE_EXECUTION_FIELDS,
    ],
  },

  MA_ONLY: {
    id: 'MA_ONLY',
    name: '经典双均线趋势',
    shortName: '双均线交叉',
    category: 'HYBRID',
    recommendedTimeframes: ['1h', '4h', '1d'],
    description:
      '纯粹的快慢均线金叉/死叉与斜率过滤基准模型，适合作为策略回测的对照组或低频稳健跟踪。',
    exitModelNote: '均线反向交叉、固定止盈或硬止损触发平仓',
    defaultConfig: {
      strategyMode: 'MA_ONLY',
      fastPeriod: 12,
      slowPeriod: 36,
      maType: 'EMA',
      positionSizePct: 50,
      stopLossPct: 3.0,
      takeProfitPct: 9.0,
      atrFilterEnabled: true,
      atrPeriod: 14,
      commissionBps: 4,
      slippageBps: 2,
      initialCapital: 100000,
      allowShort: false,
      ictSwingLookback: 3,
      ictRequireDiscountPremium: false,
      ictUseFvgEntry: false,
      ictUseOrderBlockEntry: false,
      ictUseLiquiditySweep: false,
      htfTrendFilterEnabled: false,
    },
    paramSchema: [
      {
        key: 'maType',
        label: '均线算法',
        type: 'select',
        group: 'CORE',
        options: [
          { value: 'EMA', label: 'EMA 指数均线' },
          { value: 'SMA', label: 'SMA 简单均线' },
        ],
        defaultValue: 'EMA',
      },
      {
        key: 'fastPeriod',
        label: '快线周期',
        type: 'number',
        group: 'CORE',
        min: 3,
        max: 60,
        step: 1,
        unit: '根',
        defaultValue: 12,
      },
      {
        key: 'slowPeriod',
        label: '慢线周期',
        type: 'number',
        group: 'CORE',
        min: 10,
        max: 200,
        step: 1,
        unit: '根',
        defaultValue: 36,
      },
      {
        key: 'stopLossPct',
        label: '硬止损比例',
        type: 'number',
        group: 'RISK',
        min: 0.5,
        max: 15,
        step: 0.2,
        unit: '%',
        defaultValue: 3.0,
      },
      {
        key: 'takeProfitPct',
        label: '固定止盈比例',
        type: 'number',
        group: 'RISK',
        min: 1,
        max: 50,
        step: 0.5,
        unit: '%',
        defaultValue: 9.0,
      },
      {
        key: 'positionSizePct',
        label: '单笔仓位比例',
        type: 'number',
        group: 'RISK',
        min: 10,
        max: 95,
        step: 5,
        unit: '%',
        defaultValue: 50,
      },
      {
        key: 'allowShort',
        label: '允许做空',
        type: 'boolean',
        group: 'RISK',
        defaultValue: false,
      },
      {
        key: 'atrFilterEnabled',
        label: 'ATR 低波动横盘过滤',
        type: 'boolean',
        group: 'STRUCTURE',
        defaultValue: true,
      },
      {
        key: 'atrPeriod',
        label: 'ATR 周期',
        type: 'number',
        group: 'STRUCTURE',
        min: 7,
        max: 30,
        step: 1,
        unit: '根',
        defaultValue: 14,
      },
      ...BASE_EXECUTION_FIELDS,
    ],
  },

  ORB_VWAP: {
    id: 'ORB_VWAP',
    name: 'ORB 开盘区间突破 + VWAP',
    shortName: 'ORB+VWAP 突破',
    category: 'SHORT_TERM',
    recommendedTimeframes: ['5m', '15m', '1h'],
    description:
      'Toby Crabel 经典美股日内动量算法：开盘前 30 分钟禁入并记录开盘区间 [OR_Low, OR_High]，仅在站稳日内 VWAP 且放量突破区间高点时顺势做多，跌破 VWAP/区间低点立即离场。',
    exitModelNote: '收盘跌破日内 VWAP 或开盘区间边界立即离场，辅以硬止损底线保护',
    defaultConfig: {
      strategyMode: 'ORB_VWAP',
      fastPeriod: 9,
      slowPeriod: 26,
      maType: 'EMA',
      positionSizePct: 50,
      stopLossPct: 2.5,
      takeProfitPct: 0,
      atrFilterEnabled: false,
      atrPeriod: 14,
      commissionBps: 4,
      slippageBps: 2,
      initialCapital: 100000,
      allowShort: true,
      orbMinutes: 30,
    },
    paramSchema: [
      {
        key: 'orbMinutes',
        label: '开盘观察窗口',
        helperText: '开盘后静默记录高低点区间，期间禁止开仓（美股经典为 30 分钟）',
        type: 'number',
        group: 'CORE',
        min: 10,
        max: 60,
        step: 5,
        unit: '分钟',
        defaultValue: 30,
      },
      {
        key: 'stopLossPct',
        label: '硬止损保护上限',
        type: 'number',
        group: 'RISK',
        min: 0.5,
        max: 8,
        step: 0.2,
        unit: '%',
        defaultValue: 2.5,
      },
      {
        key: 'positionSizePct',
        label: '单笔仓位比例',
        type: 'number',
        group: 'RISK',
        min: 10,
        max: 95,
        step: 5,
        unit: '%',
        defaultValue: 50,
      },
      {
        key: 'allowShort',
        label: '允许向下突破做空',
        type: 'boolean',
        group: 'RISK',
        defaultValue: true,
      },
      ...BASE_EXECUTION_FIELDS,
    ],
  },

  CONNORS_RSI2: {
    id: 'CONNORS_RSI2',
    name: 'Connors RSI(2) 极端均值回归',
    shortName: 'RSI(2) 极端低吸',
    category: 'HYBRID',
    recommendedTimeframes: ['1h', '4h', '1d'],
    description:
      'Larry Connors 历经数十年检验的低参数大白话算法：仅在价格站稳 SMA(200) 长期多头趋势之上、且 2 周期 RSI 跌入极端恐慌区 (<10) 时左侧低吸，反弹站上 SMA(5) 立刻获利了结。',
    exitModelNote: '收盘站上 SMA(5) 均值回归即止盈离场，配合灾难止损保护',
    defaultConfig: {
      strategyMode: 'CONNORS_RSI2',
      fastPeriod: 5,
      slowPeriod: 200,
      maType: 'SMA',
      positionSizePct: 50,
      stopLossPct: 5.0,
      takeProfitPct: 0,
      atrFilterEnabled: false,
      atrPeriod: 14,
      commissionBps: 4,
      slippageBps: 2,
      initialCapital: 100000,
      allowShort: false,
      rsiOversold: 10,
    },
    paramSchema: [
      {
        key: 'rsiOversold',
        label: 'RSI(2) 极端超卖阈值',
        helperText: '经典参数为 10（越低信号越稀缺但胜率越高）',
        type: 'number',
        group: 'CORE',
        min: 2,
        max: 25,
        step: 1,
        unit: '',
        defaultValue: 10,
      },
      {
        key: 'stopLossPct',
        label: '灾难止损底线',
        type: 'number',
        group: 'RISK',
        min: 1.5,
        max: 15,
        step: 0.5,
        unit: '%',
        defaultValue: 5.0,
      },
      {
        key: 'positionSizePct',
        label: '单笔仓位比例',
        type: 'number',
        group: 'RISK',
        min: 10,
        max: 95,
        step: 5,
        unit: '%',
        defaultValue: 50,
      },
      {
        key: 'allowShort',
        label: '熊市允许极端超买做空',
        type: 'boolean',
        group: 'RISK',
        defaultValue: false,
      },
      ...BASE_EXECUTION_FIELDS,
    ],
  },

  EWMAC_VOL_TARGET: {
    id: 'EWMAC_VOL_TARGET',
    name: 'EWMAC 波动率动量 (Carver)',
    shortName: 'EWMAC 波动率动量',
    category: 'LONG_TERM',
    recommendedTimeframes: ['1h', '4h', '1d'],
    description:
      '前 AHL 对冲基金经理 Rob Carver (pysystemtrade) 机构级趋势算法：组合 EMA(16/64) 与 EMA(32/128) 并除以滚动波动率输出 [-20,+20] 标准化预测，且严格按目标年化波动率反比定仓（高波动自动减仓）。',
    exitModelNote: '动量预测值回落归零自动平仓，仓位随实现波动率实时反比缩放',
    defaultConfig: {
      strategyMode: 'EWMAC_VOL_TARGET',
      fastPeriod: 16,
      slowPeriod: 64,
      maType: 'EMA',
      positionSizePct: 80,
      stopLossPct: 6.0,
      takeProfitPct: 0,
      atrFilterEnabled: false,
      atrPeriod: 14,
      commissionBps: 4,
      slippageBps: 2,
      initialCapital: 100000,
      allowShort: true,
      targetVolPct: 20,
    },
    paramSchema: [
      {
        key: 'targetVolPct',
        label: '目标年化波动率',
        helperText: '仓位严格与标的实时波动率成反比，经典值 15%–25%',
        type: 'number',
        group: 'CORE',
        min: 5,
        max: 50,
        step: 1,
        unit: '%',
        defaultValue: 20,
      },
      {
        key: 'stopLossPct',
        label: '灾难止损保护',
        type: 'number',
        group: 'RISK',
        min: 2,
        max: 15,
        step: 0.5,
        unit: '%',
        defaultValue: 6.0,
      },
      {
        key: 'positionSizePct',
        label: '最大名义仓位上限',
        type: 'number',
        group: 'RISK',
        min: 10,
        max: 95,
        step: 5,
        unit: '%',
        defaultValue: 80,
      },
      {
        key: 'allowShort',
        label: '允许负动量做空',
        type: 'boolean',
        group: 'RISK',
        defaultValue: true,
      },
      ...BASE_EXECUTION_FIELDS,
    ],
  },
};

export const STRATEGY_PLUGIN_ORDER: StrategyMode[] = [
  'ORB_VWAP',
  'CONNORS_RSI2',
  'EWMAC_VOL_TARGET',
  'INTRADAY_ICT_SNIPER',
  'SWING_VOL_TREND',
  'MA_ICT_CONFLUENCE',
  'ICT_PRICE_ACTION',
  'MA_ONLY',
];

export function isValidStrategyMode(value: unknown): value is StrategyMode {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(STRATEGY_PLUGINS, value);
}

export function getStrategyPlugin(mode?: StrategyMode | null): QuantStrategyPlugin {
  if (mode && isValidStrategyMode(mode)) {
    return STRATEGY_PLUGINS[mode];
  }
  return STRATEGY_PLUGINS.MA_ICT_CONFLUENCE;
}

export function getDefaultConfigForMode(mode: StrategyMode): MaStrategyConfig {
  return { ...getStrategyPlugin(mode).defaultConfig };
}

/**
 * Merges a partial or legacy config onto the active strategy plugin's defaults,
 * clamping numeric fields declared in paramSchema so invalid values never leak into backtest/radar.
 */
export function sanitizeConfigForPlugin(
  mode: StrategyMode,
  raw: Partial<MaStrategyConfig> | null | undefined
): MaStrategyConfig {
  const plugin = getStrategyPlugin(mode);
  const next: MaStrategyConfig = {
    ...plugin.defaultConfig,
    ...(raw ?? {}),
    strategyMode: plugin.id,
  };

  for (const field of plugin.paramSchema) {
    const val = next[field.key];
    if (field.type === 'number') {
      const n = Number(val);
      const fallback = Number(field.defaultValue);
      const safe = Number.isFinite(n) ? n : fallback;
      const min = field.min ?? -Infinity;
      const max = field.max ?? Infinity;
      (next as unknown as Record<string, unknown>)[field.key] = Math.min(max, Math.max(min, safe));
    } else if (field.type === 'boolean') {
      (next as unknown as Record<string, unknown>)[field.key] =
        typeof val === 'boolean' ? val : Boolean(field.defaultValue);
    } else if (field.type === 'select' && field.options?.length) {
      const valid = field.options.some((o) => o.value === val);
      (next as unknown as Record<string, unknown>)[field.key] = valid ? val : field.defaultValue;
    }
  }

  // Ensure fastPeriod < slowPeriod whenever both exist
  if (next.fastPeriod >= next.slowPeriod) {
    next.slowPeriod = Math.min(200, next.fastPeriod + 5);
  }

  return next;
}
