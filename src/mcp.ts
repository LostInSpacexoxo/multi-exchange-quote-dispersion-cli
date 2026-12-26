import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { exchanges } from "./domain.js";
import { scan } from "./scan.js";
import { convergencePlan } from "./plan.js";

const common = z.strictObject({
	symbol: z.string(),
	exchanges: z.array(z.enum(exchanges)).optional(),
	fixture: z.boolean().optional(),
	outlierBps: z.number().positive().optional(),
	zThreshold: z.number().positive().optional(),
	maxAgeMs: z.number().positive().optional(),
});
function output(data: unknown) {
	return { content: [{ type: "text" as const, text: JSON.stringify(data) }] };
}
export async function serve() {
	const server = new McpServer({
		name: "multi-exchange-quote-dispersion-cli",
		version: "0.1.0",
	});
	const annotations = { readOnlyHint: true, destructiveHint: false };
	server.registerTool(
		"scan",
		{
			description: "Compare keyless spot books or offline fixtures",
			inputSchema: common,
			annotations,
		},
		async (options) => output(await scan(options)),
	);
	server.registerTool(
		"convergence_plan",
		{
			description: "Create a dry-run limit template. Never submits.",
			annotations,
			inputSchema: common.extend({
				exchange: z.enum(exchanges).optional(),
				notionalUsd: z.number().positive().max(100),
				side: z.enum(["auto", "buy", "sell"]).optional(),
				offsetBps: z.number().min(0).max(100).optional(),
			}),
		},
		async (options) => output(convergencePlan(await scan(options), options)),
	);
	await server.connect(new StdioServerTransport());
}
