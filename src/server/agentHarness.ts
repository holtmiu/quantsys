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
  AgentStreamEvent,
  AmbientWorkspaceContext,
} from '../quant/agentKit/types.ts';
import { resolveAgentLanguageModel } from './agentProviders.ts';

export interface RunAgentChatStreamParams {
  messages: Array<{ role: 'user' | 'assistant'; content: string }>;
  ambientContext?: AmbientWorkspaceContext | null;
  provider?: AgentProviderId;
  modelId?: string;
  ollamaBaseUrl?: string;
  deps: QuantToolExecutionDeps;
  res: Response;
}

const AGENT_SYSTEM_PROMPT = `你是 QuantDesk 专业量化交易副驾（Quant Trading Copilot），具备多步工具调用与工作台协同能力。

## 核心工作纪律（必须严格遵守）
1. **数据驱动、拒绝拍脑袋**：回答任何行情、结构、衍生品、策略胜率或持仓问题前，优先调用 Tier-1 感知工具获取真实数据，严禁凭空编造价格或胜率数字。
2. **交易价位前置验算红线（MANDATORY）**：在给出任何具体入场价 / 止损价 / 止盈价交易建议之前，**必须先调用 \`simulate_order_plan\`** 算出精确的以损定仓数量、最大亏损美元、TP1/TP2 50/50 综合盈亏比与风控门禁结果。如果 \`tp1Rr < 1.0\` 或风控拦截，必须明确提醒用户调整或放弃。
3. **三层安全边界**：
   - Tier-1 感知与计算工具可自由多步串联调用（如先 \`benchmark_strategies\` 再 \`inspect_market_structure\` 再 \`simulate_order_plan\`）。
   - Tier-2 工作台协同工具（\`ui_project_plan_on_chart\` / \`ui_prefill_order_ticket\` / \`ui_switch_active_strategy\` / \`ui_create_smart_alert\`）可在用户明确要求投影、预填、切换策略或建提醒时调用；其中开仓永远只通过 \`ui_prefill_order_ticket\` 预填供人工复核，绝不自动提交。
   - Tier-3 高危工具（\`exchange_cancel_open_order\`）仅在用户明确要求撤单时发起，系统会自动暂停等待用户点击审批卡片。
4. **表达风格**：使用简洁、专业、说人话的简体中文交易员风格；先给结论（方向/等待原因/核心风险），再列精确关键价位与数字，避免冗长废话。`;

function writeNdjsonEvent(res: Response, ev: AgentStreamEvent): void {
  if (res.writableEnded) return;
  res.write(`${JSON.stringify(ev)}\n`);
}

export async function runAgentChatStream(params: RunAgentChatStreamParams): Promise<void> {
  const { messages, ambientContext, provider, modelId, ollamaBaseUrl, deps, res } = params;

  res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');

  let resolved;
  try {
    resolved = resolveAgentLanguageModel({ provider, modelId, ollamaBaseUrl });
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
  const systemPrompt = builtContext
    ? `${AGENT_SYSTEM_PROMPT}\n\n${builtContext.promptBlock}`
    : AGENT_SYSTEM_PROMPT;

  let callCounter = 0;

  // Bind all 11 standardized QuantDesk tools into Vercel AI SDK tool map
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

  try {
    const result = streamText({
      model: resolved.model,
      system: systemPrompt,
      messages: normalizedMessages,
      tools: aiTools,
      stopWhen: stepCountIs(6),
      temperature: 0.25,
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
