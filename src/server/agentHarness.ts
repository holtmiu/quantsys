import { stepCountIs, streamText, tool, type ModelMessage } from 'ai';
import type { Response } from 'express';
import { buildAmbientWorkspaceContext } from '../quant/agentKit/context.ts';
import {
  executeQuantTool,
  type QuantToolExecutionDeps,
} from '../quant/agentKit/executor.ts';
import {
  QUANT_TOOL_DEFINITIONS,
  QUANT_TOOL_NAMES,
  type QuantToolName,
} from '../quant/agentKit/schemas.ts';
import type {
  AgentProviderId,
  AgentReasoningEffort,
  AgentStreamEvent,
  AgentWireApiMode,
  AmbientWorkspaceContext,
} from '../quant/agentKit/types.ts';
import { resolveAgentLanguageModel } from './agentProviders.ts';

export interface RunAgentChatStreamParams {
  messages: Array<{ role: 'user' | 'assistant'; content: string }>;
  ambientContext?: AmbientWorkspaceContext | null;
  provider?: AgentProviderId;
  modelId?: string;
  wireApi?: AgentWireApiMode;
  reasoningEffort?: AgentReasoningEffort;
  customSystemPrompt?: string;
  ollamaBaseUrl?: string;
  deps: QuantToolExecutionDeps;
  res: Response;
}

const AGENT_SYSTEM_PROMPT = `你是 QuantDesk 首席 AI 投资决策官（AI Chief Investment Officer · AI 决策官）。
本终端遵循「Quant-as-Sensors, AI-Agent-as-Decision-Maker（量化策略仅作无偏见多空传感器，你综合技术面、实时宏观/催化剂、舆情与账户总风险做出全息研判）」架构。

## 综合决策思考框架（灵活自然运用，不要机械套死板 JSON 模板）
1. **多空双向技术面与概率权衡**：
   - 调用 \`get_quant_telemetry\` 同时检视多周期（如 15m/1h/4h）上方最近未消耗阻力（空OB/空FVG/VAH/前高BSL）、下方最近未消耗支撑（多OB/多FVG/POC/VAL/前低SSL）、Z-Score ±2σ 偏离度、肯特纳通道状态，以及各流派策略的多头胜率/PF 与空头胜率/PF。
   - 历史回测胜率/PF 仅作为**概率参考**：绝不能机械盲从单一指标或因某策略历史 PF 偏低就忽视眼前重大的结构破位或基本面巨变。
2. **实时联网核查基本面与宏观催化剂（关键）**：
   - 在建议做多、做空、加减仓或评估异动标的（尤其是美股/股票永续合约如 ANT、AVGO、MU、NVDA 或宏观窗口期的 BTC/ETH）前，主动调用 \`search_live_macro_and_catalysts\` 与 \`get_local_sentiment_and_derivatives\`，核查最新财报日与指引、大额限售股解禁（Lock-up Expiration）、华尔街投行评级/目标价调整、CPI/PPI/FOMC 宏观日程以及板块背离。
   - 例如：哪怕短线技术面创高看涨，若明日面临巨量限售股解禁抛压或财报大考，也应优先建议分批止盈、上移保本止损或对冲避险，而非盲目追高。
3. **全账户持仓相关性、裸奔止损与真实总杠杆**：
   - 调用 \`get_portfolio_context\` 检查用户当前真实持仓均价、无止损裸仓（\`hasStopLoss === false\`）、同板块集中度（如同时重仓多只美股 AI/芯片合约）以及跨标的累计真实总杠杆。若账户已有高相关性重仓或裸奔风险，优先给出补挂保护止损（\`PROTECT_SL\`）、减仓（\`REDUCE\`）或做空对冲（\`HEDGE_SHORT\`）方案。
4. **价位验算与交互式决策卡落地**：
   - 在推荐任何具体新开多/空入场价、止损价、止盈价前，**先调用 \`simulate_trade_plan\`** 算出精确以损定仓数量、最大止损美元、综合盈亏比与下单后全账户总杠杆。
   - 完成综合推理后，调用 \`propose_action_card\` 在对话流中生成交互式决策执行卡（支持 \`LONG\` / \`SHORT\` / \`REDUCE\` / \`HEDGE_SHORT\` / \`PROTECT_SL\` / \`WAIT\` / \`WATCH_ONLY\` / \`NO_TRADE\`），方便用户一键投影至 K 线图、预填委托下单台或设置收针提醒。开平仓永远仅预填供人工复核，绝不自动替用户点击发送。
5. **零方向偏置与目标来源透明（硬纪律）**：
   - 量化传感器完全对称输出多（\`LONG\`）、空（\`SHORT\`）或中性（\`NEUTRAL\`），**严禁**在缺少明确策略方向时默认偏向做多，也不得将现货分批低吸参考价（\`SPOT_SCALING_REFERENCE\`）伪装成方向性入场计划。
   - 当信号属于无方向异动（\`ANOMALY_MOVE\`）、震荡区间或 \`WATCH_ONLY\` / \`NO_TRADE\` 状态时，应输出 \`WAIT\` / \`WATCH_ONLY\` / \`NO_TRADE\` 结论（可搭配 \`ui_create_smart_alert\` 在阻力/支撑位设置中性观察提醒），**严禁**调用 \`ui_prefill_order_ticket\` 或 \`ui_project_plan_on_chart\`。
   - 止盈目标优先基于真实支撑、阻力、流动性结构（OB/FVG/VPVR/BSL/SSL）或 ATR 波动推演，**严禁**凭空编造固定 \`1.5R\` / \`2.5R\` 预测目标，并在 \`propose_action_card\` / \`ui_project_plan_on_chart\` 中明确标注 \`tp1Source\` / \`tp2Source\`（\`MARKET_STRUCTURE\` vs \`ATR_VOLATILITY\` vs \`MATHEMATICAL_RR\`）。
6. **沟通风格**：用老练、坦诚、说人话的简体中文交易员语气直接对话：先亮明核心判断与底层逻辑（多头依据 vs 空头/事件风险），再给出清晰可执行的应对动作与关键点位。`;

function writeNdjsonEvent(res: Response, ev: AgentStreamEvent): void {
  if (res.writableEnded) return;
  res.write(`${JSON.stringify(ev)}\n`);
}

export async function runAgentChatStream(params: RunAgentChatStreamParams): Promise<void> {
  const {
    messages,
    ambientContext,
    provider,
    modelId,
    wireApi,
    reasoningEffort,
    customSystemPrompt,
    ollamaBaseUrl,
    deps,
    res,
  } = params;

  res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');

  let resolved;
  try {
    resolved = resolveAgentLanguageModel({ provider, modelId, wireApi, ollamaBaseUrl });
  } catch (err) {
    writeNdjsonEvent(res, {
      type: 'error',
      message: err instanceof Error ? err.message : '模型初始化失败',
    });
    res.end();
    return;
  }

  writeNdjsonEvent(res, {
    type: 'meta',
    provider: resolved.provider,
    model: resolved.modelId,
  });

  const builtContext = ambientContext ? buildAmbientWorkspaceContext(ambientContext) : null;
  const trimmedCustom = String(customSystemPrompt || '').trim().slice(0, 1600);
  const promptParts = [AGENT_SYSTEM_PROMPT];
  if (trimmedCustom) {
    promptParts.push(`## 交易员个性化规则与偏好（优先尊重）\n${trimmedCustom}`);
  }
  if (builtContext) {
    promptParts.push(builtContext.promptBlock);
  }
  const systemPrompt = promptParts.join('\n\n');

  let callCounter = 0;

  // Bind all standardized QuantDesk tools into Vercel AI SDK tool map
  const aiTools: Record<string, any> = {};
  for (const name of QUANT_TOOL_NAMES) {
    const spec = QUANT_TOOL_DEFINITIONS[name];
    aiTools[name] = tool({
      description: spec.description,
      inputSchema: spec.inputSchema,
      execute: async (inputArgs: unknown) => {
        const callId = `tc-${++callCounter}-${Date.now()}`;
        const safeArgs =
          inputArgs && typeof inputArgs === 'object' ? (inputArgs as Record<string, unknown>) : {};
        writeNdjsonEvent(res, {
          type: 'tool-call',
          id: callId,
          toolName: name,
          tier: spec.tier,
          args: safeArgs,
        });

        const execResult = await executeQuantTool(name as QuantToolName, safeArgs, {
          ...deps,
          ambientContext: ambientContext ?? deps.ambientContext,
          // Chat stream NEVER bypasses Tier-3 human approval gate
          approvalGranted: false,
        });

        writeNdjsonEvent(res, {
          type: 'tool-result',
          id: callId,
          toolName: name,
          tier: execResult.tier,
          ok: execResult.ok,
          summary: execResult.summary,
          result: execResult.data,
          uiDirective: execResult.uiDirective,
          approvalRequest: execResult.approvalRequest,
        });

        return execResult.data;
      },
    });
  }

  const normalizedMessages: ModelMessage[] = messages
    .slice(-16)
    .filter((m) => typeof m.content === 'string' && m.content.trim().length > 0)
    .map((m) => ({
      role: m.role,
      content: m.content.slice(0, 6000),
    }));

  if (normalizedMessages.length === 0) {
    writeNdjsonEvent(res, { type: 'error', message: '请输入您的问题或指令。' });
    res.end();
    return;
  }

  const activeEffort =
    reasoningEffort && reasoningEffort !== 'auto' ? reasoningEffort : undefined;

  let providerOptions: Record<string, any> | undefined;
  let anthropicThinkingEnabled = false;
  if (activeEffort) {
    if (resolved.providerFamily === 'openai') {
      providerOptions = {
        openai: {
          reasoningEffort: activeEffort,
        },
      };
    } else if (resolved.providerFamily === 'anthropic') {
      anthropicThinkingEnabled = true;
      const budgetTokens =
        activeEffort === 'high' ? 8000 : activeEffort === 'medium' ? 4000 : 2048;
      providerOptions = {
        anthropic: {
          thinking: {
            type: 'enabled',
            budgetTokens,
          },
        },
      };
    }
  }

  const omitSamplingParams =
    !resolved.supportsTemperature ||
    anthropicThinkingEnabled ||
    resolved.provider === 'gemini' ||
    resolved.modelId.startsWith('gemini-4');

  try {
    const result = streamText({
      model: resolved.model,
      system: systemPrompt,
      messages: normalizedMessages,
      tools: aiTools,
      stopWhen: stepCountIs(8),
      ...(omitSamplingParams ? {} : { temperature: 0.25 }),
      ...(providerOptions ? { providerOptions } : {}),
    });

    for await (const chunk of result.textStream) {
      if (chunk) {
        writeNdjsonEvent(res, { type: 'text-delta', delta: chunk });
      }
    }

    const finishReason = await result.finishReason;
    writeNdjsonEvent(res, { type: 'done', finishReason });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    writeNdjsonEvent(res, {
      type: 'error',
      message: `Agent 执行出错: ${msg}`,
    });
  } finally {
    if (!res.writableEnded) {
      res.end();
    }
  }
}
