import crypto from 'node:crypto';
import type { Request, Response } from 'express';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { buildAmbientWorkspaceContext } from '../quant/agentKit/context.ts';
import {
  executeQuantTool,
  type QuantToolExecutionDeps,
} from '../quant/agentKit/executor.ts';
import {
  QUANT_TOOL_DEFINITIONS,
  QUANT_TOOL_NAMES,
} from '../quant/agentKit/schemas.ts';
import type { AmbientWorkspaceContext } from '../quant/agentKit/types.ts';
import { STRATEGY_PLUGIN_ORDER, STRATEGY_PLUGINS } from '../quant/strategies/registry.ts';

let latestAmbientWorkspaceSnapshot: AmbientWorkspaceContext | null = null;

export function updateMcpWorkspaceSnapshot(ctx: AmbientWorkspaceContext | null | undefined): void {
  if (ctx) {
    latestAmbientWorkspaceSnapshot = ctx;
  }
}

export function getLatestMcpWorkspaceSnapshot(): AmbientWorkspaceContext | null {
  return latestAmbientWorkspaceSnapshot;
}

function timingSafeBearerMatch(actualHeader: string, expectedToken: string): boolean {
  const prefix = 'Bearer ';
  if (!actualHeader.startsWith(prefix)) return false;
  const candidate = actualHeader.slice(prefix.length).trim();
  const a = Buffer.from(candidate, 'utf8');
  const b = Buffer.from(expectedToken, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

/**
 * Security gate for `/mcp`:
 * - If `MCP_AUTH_TOKEN` is configured, requires exact `Authorization: Bearer <token>` (timing-safe).
 * - If `MCP_AUTH_TOKEN` is unset, allows ONLY strict loopback clients (`127.0.0.1` / `::1`) so external
 *   hosts can never invoke MCP tools unauthenticated.
 */
export function authorizeMcpRequest(params: {
  authorizationHeader?: string;
  remoteAddress?: string;
  forwardedFor?: string;
  configuredToken?: string;
}): { allowed: boolean; reason?: string } {
  const token = String(params.configuredToken || '').trim();
  const authHeader = String(params.authorizationHeader || '').trim();

  if (token) {
    if (timingSafeBearerMatch(authHeader, token)) {
      return { allowed: true };
    }
    return {
      allowed: false,
      reason: 'Unauthorized MCP request: valid Authorization: Bearer <MCP_AUTH_TOKEN> header required.',
    };
  }

  // No token configured -> strict loopback-only access
  const forwarded = String(params.forwardedFor || '').trim();
  if (forwarded) {
    return {
      allowed: false,
      reason: 'Unauthorized remote MCP request: configure MCP_AUTH_TOKEN to allow proxied/external MCP access.',
    };
  }
  const addr = String(params.remoteAddress || '').trim();
  const isLoopback = addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1';
  if (!isLoopback) {
    return {
      allowed: false,
      reason: 'Unauthorized MCP request: only localhost access is permitted when MCP_AUTH_TOKEN is unset.',
    };
  }
  return { allowed: true };
}

export function createQuantDeskMcpServer(depsFactory: () => QuantToolExecutionDeps): McpServer {
  const server = new McpServer({
    name: 'quantdesk-mcp',
    version: '1.0.0',
  });

  // Register all 11 standardized QuantDesk tools on the MCP Server
  for (const name of QUANT_TOOL_NAMES) {
    const spec = QUANT_TOOL_DEFINITIONS[name];
    server.registerTool(
      name,
      {
        title: spec.title,
        description: `[Tier ${spec.tier}${spec.requiresApproval ? ' · Approval Required' : ''}] ${spec.description}`,
        inputSchema: spec.inputSchema.shape,
      },
      async (inputArgs: Record<string, unknown>) => {
        const deps = depsFactory();
        const res = await executeQuantTool(name, inputArgs, {
          ...deps,
          ambientContext: deps.ambientContext ?? latestAmbientWorkspaceSnapshot,
          // External MCP clients cannot bypass Tier-3 human approval without explicit approval route
          approvalGranted: false,
        });
        return {
          content: [
            {
              type: 'text' as const,
              text: JSON.stringify(
                {
                  ok: res.ok,
                  toolName: res.toolName,
                  tier: res.tier,
                  summary: res.summary,
                  data: res.data,
                  uiDirective: res.uiDirective ?? null,
                  approvalRequest: res.approvalRequest ?? null,
                },
                null,
                2
              ),
            },
          ],
        };
      }
    );
  }

  // Register MCP Resources: ambient workspace context + strategy plugin catalog
  server.registerResource(
    'workspace-context',
    'quantdesk://workspace/context',
    {
      title: 'QuantDesk Ambient Workspace Context',
      description: 'Live terminal symbol, timeframe, active strategy, ticket draft, and portfolio summary (< 500 tokens).',
      mimeType: 'application/json',
    },
    async () => {
      const built = latestAmbientWorkspaceSnapshot
        ? buildAmbientWorkspaceContext(latestAmbientWorkspaceSnapshot)
        : null;
      return {
        contents: [
          {
            uri: 'quantdesk://workspace/context',
            mimeType: 'application/json',
            text: JSON.stringify(
              built
                ? {
                    estimatedTokens: built.estimatedTokens,
                    promptBlock: built.promptBlock,
                    snapshot: built.snapshot,
                  }
                : { note: 'No active frontend session snapshot received yet.' },
              null,
              2
            ),
          },
        ],
      };
    }
  );

  server.registerResource(
    'strategies-catalog',
    'quantdesk://strategies/catalog',
    {
      title: 'QuantDesk Strategy Plugins Catalog',
      description: 'All 5 registered QuantDesk quantitative strategy plugins, categories, and recommended timeframes.',
      mimeType: 'application/json',
    },
    async () => {
      const catalog = STRATEGY_PLUGIN_ORDER.map((id) => {
        const p = STRATEGY_PLUGINS[id];
        return {
          id: p.id,
          name: p.name,
          shortName: p.shortName,
          category: p.category,
          recommendedTimeframes: p.recommendedTimeframes,
          description: p.description,
          defaultConfig: p.defaultConfig,
        };
      });
      return {
        contents: [
          {
            uri: 'quantdesk://strategies/catalog',
            mimeType: 'application/json',
            text: JSON.stringify({ strategies: catalog }, null, 2),
          },
        ],
      };
    }
  );

  return server;
}

export function createMcpExpressHandler(depsFactory: () => QuantToolExecutionDeps) {
  return async (req: Request, res: Response): Promise<void> => {
    const auth = authorizeMcpRequest({
      authorizationHeader: req.header('authorization'),
      remoteAddress: req.socket.remoteAddress,
      forwardedFor: req.header('x-forwarded-for'),
      configuredToken: process.env.MCP_AUTH_TOKEN,
    });

    if (!auth.allowed) {
      res.status(401).json({
        jsonrpc: '2.0',
        error: {
          code: -32001,
          message: auth.reason ?? 'Unauthorized',
        },
        id: null,
      });
      return;
    }

    if (req.method === 'GET' || req.method === 'DELETE') {
      res.status(405).json({
        jsonrpc: '2.0',
        error: {
          code: -32000,
          message: 'Stateless Streamable HTTP MCP endpoint: send JSON-RPC requests via POST /mcp.',
        },
        id: null,
      });
      return;
    }

    const mcpServer = createQuantDeskMcpServer(depsFactory);
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });

    res.on('close', () => {
      void transport.close();
      void mcpServer.close();
    });

    try {
      await mcpServer.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (err) {
      if (!res.headersSent) {
        res.status(500).json({
          jsonrpc: '2.0',
          error: {
            code: -32603,
            message: err instanceof Error ? err.message : 'Internal MCP server error',
          },
          id: null,
        });
      }
    }
  };
}
