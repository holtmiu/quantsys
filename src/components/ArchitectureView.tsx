import { Layers, LineChart, Cpu, Shield, Plug } from 'lucide-react';

const SYSTEM_LAYERS = [
  {
    index: '01',
    title: '行情数据与事件总线层 (Market Data Feed)',
    icon: LineChart,
    components: 'WebSocket 实时推送 · REST 历史 K 线补齐 · 统一 Symbol/Timeframe 标准化',
    desc: '参考开源盯盘项目的数据采集架构，解耦上游行情源（Binance/OKX/A股/期货），输出统一格式的 Bar/Tick 事件流供图表与策略共享。',
  },
  {
    index: '02',
    title: '量化策略与多因子模型层 (Quant Strategy & Alpha)',
    icon: Cpu,
    components: '阶段一：双均线趋势 (EMA/SMA + ATR) · 阶段二：多因子研究 (IC / ICIR / Z-Score)',
    desc: '采用与回测同源的信号算子接口。先以稳健的均线趋势跑通实盘闭环，再无缝平滑升级到动量、均值回归、量价微结构多因子合成模型。',
  },
  {
    index: '03',
    title: '事件驱动回测引擎 (Event-Driven Backtester)',
    icon: Layers,
    components: '逐 Bar 撮合 · 冲击滑点 · Maker/Taker 手续费 · 盘中止损止盈 · Sharpe / MaxDD',
    desc: '拒绝未来函数与理想化成交假设，在每根 K 线内优先校验止损/止盈触发，输出净值曲线、基准对比与可复盘信号打点。',
  },
  {
    index: '04',
    title: '事前与事中风险控制网关 (Risk Control Gate)',
    icon: Shield,
    components: '单笔金额上限 · 单标的仓位占比 · 单日最大回撤熔断 · Kill Switch 一键强平',
    desc: '所有手动委托与自动策略信号均强制经过风控网关过滤，任何违反风控阈值的下单在发往交易所前即被阻断并记录审计日志。',
  },
  {
    index: '05',
    title: '多交易所、券商与舆情新闻统一接入层 (Unified Gateway)',
    icon: Plug,
    components: '交易执行 (Binance/OKX/Bybit/Alpaca/IBKR/富途/QMT/CTP) · 舆情新闻 (Seeking Alpha/Finnhub/Alpha Vantage/CryptoPanic/NewsAPI/Benzinga/RSSHub)',
    desc: '在同一接入层屏蔽跨市场交易通道（协议、手数、T+1、平今/平昨）与多源舆情新闻 API（RSS/REST、标的映射、原生情绪分归一化、去重锚定）的底层差异，所有密钥仅存于服务端进程内存。',
  },
];

const CHART_SOLUTIONS = [
  {
    name: 'TradingView Lightweight Charts (本系统已集成)',
    license: 'Apache-2.0 开源免费',
    pros: 'TradingView 官方出品，Canvas 渲染仅 ~45KB，极速流畅，原生支持 K 线、成交量、均线叠加、买卖点 Marker 与十字光标。',
    fit: '最适合自研量化盯盘与策略回测终端，零授权门槛且可深度定制交互。',
  },
  {
    name: 'KLineChart (国人开源)',
    license: 'Apache-2.0 开源免费',
    pros: '开箱内置常见技术指标（MACD/KDJ/BOLL）及画线工具（趋势线/斐波那契），中文文档友好。',
    fit: '适合偏重主观盯盘画线与传统技术指标叠加的交易面板。',
  },
  {
    name: 'TradingView Charting Library',
    license: '免费申请授权（闭源）',
    pros: '与 TradingView 官网几乎 1:1 的完整交互体验、100+ 指标与完整左侧画线工具箱。',
    fit: '适合中后期上线独立产品后向 TradingView 官方申请免费嵌入授权。',
  },
];

export function ArchitectureView() {
  return (
    <div className="flex-1 bg-[#090A0D] px-5 lg:px-8 py-6">
      <div className="max-w-[1360px] mx-auto space-y-8">
        <div className="border-b border-[#1E222C] pb-4">
          <h1 className="text-xl font-semibold text-white tracking-tight">
            分层架构蓝图与开源技术选型指南
          </h1>
          <p className="text-xs text-neutral-400 mt-1 max-w-3xl">
            结合开源盯盘终端、VN.PY 与 Freqtrade 的经典分层范式，将行情、策略、回测、风控与跨市场交易所/券商执行彻底解耦，便于持续从均线趋势演进至多因子量化平台。
          </p>
        </div>

        {/* 5-Layer Architecture Stack */}
        <section className="space-y-3">
          <h2 className="text-sm font-semibold text-neutral-200">
            五层解耦系统架构（数据流自上而下，风控双向守卫）
          </h2>
          <div className="border border-[#20242E] rounded-md bg-[#0F1117] divide-y divide-[#181B23]">
            {SYSTEM_LAYERS.map((layer) => {
              const Icon = layer.icon;
              return (
                <div
                  key={layer.index}
                  className="p-4 grid grid-cols-1 md:grid-cols-[260px_minmax(0,1fr)] gap-4 items-start"
                >
                  <div className="flex items-start gap-3">
                    <span className="font-mono text-xs text-blue-400 pt-0.5">
                      {layer.index}
                    </span>
                    <div>
                      <div className="text-sm font-semibold text-white flex items-center gap-2">
                        <Icon className="h-4 w-4 text-slate-400 shrink-0" />
                        <span>{layer.title}</span>
                      </div>
                    </div>
                  </div>
                  <div className="space-y-1.5">
                    <div className="text-xs font-mono text-blue-300">{layer.components}</div>
                    <p className="text-xs text-slate-400 leading-relaxed">{layer.desc}</p>
                  </div>
                </div>
              );
            })}
          </div>
        </section>

        {/* TradingView Open-Source Chart Comparison */}
        <section className="space-y-3">
          <h2 className="text-sm font-semibold text-slate-200">
            类 TradingView 交互图表的开源实现方案对比
          </h2>
          <div className="border border-[#1E2636] rounded bg-[#0F1522] overflow-x-auto">
            <table className="w-full text-xs text-left">
              <thead className="bg-[#0B101B] text-slate-400 border-b border-[#1E2636]">
                <tr>
                  <th className="py-3 px-4 font-medium">开源方案</th>
                  <th className="py-3 px-3 font-medium">协议 / 授权</th>
                  <th className="py-3 px-3 font-medium">核心特点</th>
                  <th className="py-3 px-4 font-medium">适用阶段建议</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#182133]">
                {CHART_SOLUTIONS.map((item) => (
                  <tr key={item.name} className="hover:bg-[#131B2B]">
                    <td className="py-3.5 px-4 font-semibold text-white whitespace-nowrap">
                      {item.name}
                    </td>
                    <td className="py-3.5 px-3 font-mono text-emerald-400 whitespace-nowrap">
                      {item.license}
                    </td>
                    <td className="py-3.5 px-3 text-slate-300 leading-relaxed">{item.pros}</td>
                    <td className="py-3.5 px-4 text-slate-400 leading-relaxed">{item.fit}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        {/* Backend Quant Ecosystem Roadmap */}
        <section className="grid grid-cols-1 md:grid-cols-3 gap-5">
          <div className="border border-[#1E2636] rounded bg-[#0F1522] p-4 space-y-2">
            <div className="text-xs font-mono text-blue-400">01 · 执行与交易所接入</div>
            <h3 className="text-sm font-semibold text-white">CCXT + WebSocket 网关</h3>
            <p className="text-xs text-slate-400 leading-relaxed">
              加密市场首选开源 CCXT（支持 100+ 交易所统一 REST/WS 接口）；若扩展至国内期货/A股，可按同一适配器规范挂载 VN.PY CTP 或 QMT 接口。
            </p>
          </div>
          <div className="border border-[#1E2636] rounded bg-[#0F1522] p-4 space-y-2">
            <div className="text-xs font-mono text-blue-400">02 · 策略框架演进</div>
            <h3 className="text-sm font-semibold text-white">均线趋势 → Freqtrade / Nautilus</h3>
            <p className="text-xs text-slate-400 leading-relaxed">
              先以本系统内建的双均线趋势 + ATR 波动率过滤验证执行与风控；高并发低延迟阶段可将策略逻辑无缝迁移至 Rust/Python 混合引擎 NautilusTrader。
            </p>
          </div>
          <div className="border border-[#1E2636] rounded bg-[#0F1522] p-4 space-y-2">
            <div className="text-xs font-mono text-blue-400">03 · 因子研究平台</div>
            <h3 className="text-sm font-semibold text-white">Alpha 因子 → Microsoft Qlib</h3>
            <p className="text-xs text-slate-400 leading-relaxed">
              当因子池扩充至 30+ 指标后，引入开源 Qlib / Alphalens 进行批量 IC 衰减分析、中性化正交处理与 LightGBM 多因子合成打分。
            </p>
          </div>
        </section>
      </div>
    </div>
  );
}
