import { getConfig } from "@/lib/config";

const SERVER_NAME = "ai-workspace";

/** Permission rule matching every tool of the server `aiwMcpConfigArgs` connects. */
export const AIW_MCP_SERVER = `mcp__${SERVER_NAME}`;

/**
 * `--mcp-config` for this server's own MCP endpoint, so an agent can list
 * workspaces and start operations. The flag takes any number of values: keep
 * another flag after it, or the CLI reads what follows as more configs.
 */
export function aiwMcpConfigArgs(): string[] {
  return [
    "--mcp-config",
    JSON.stringify({
      mcpServers: { [SERVER_NAME]: { type: "http", url: `http://localhost:${getConfig().server.port}/api/mcp` } },
    }),
  ];
}
