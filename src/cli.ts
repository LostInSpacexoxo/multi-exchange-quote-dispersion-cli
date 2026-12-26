#!/usr/bin/env node
import { Command, Option } from "commander";
import { parseExchange, type Exchange, type Fees } from "./domain.js";
import { scan, type ScanOptions } from "./scan.js";
import { watch, type WatchOptions } from "./watch.js";
import { convergencePlan, checkNotional, type PlanOptions } from "./plan.js";
import { render } from "./output.js";

const program = new Command()
	.name("multi-exchange-quote-dispersion-cli")
	.version("0.1.0")
	.description(
		"Compare spot mid-prices and construct dry-run convergence orders",
	);
function numeric(s: string) {
	if (!/^\d+(\.\d+)?$/.test(s) || !Number.isFinite(Number(s)))
		throw new Error("Expected a decimal number");
	return Number(s);
}
function fees(s: string, prev: Partial<Record<Exchange, Fees>> = {}) {
	const parts = s.split(":");
	if (parts.length !== 3) throw new Error("Expected exchange:maker:taker");
	return {
		...prev,
		[parseExchange(parts[0])]: {
			maker: numeric(parts[1]),
			taker: numeric(parts[2]),
		},
	};
}
function common(command: Command) {
	return command
		.requiredOption("--symbol <pair>", "e.g. BTC/USDT")
		.option("--fixture", "use synthetic books offline")
		.option("--exchanges <list>", "comma-separated oracle venues", (s) =>
			s.split(",").map(parseExchange),
		)
		.option("--outlier-bps <bps>", "absolute deviation threshold", numeric, 8)
		.option(
			"--z-threshold <score>",
			"absolute modified z threshold",
			numeric,
			2.5,
		)
		.option("--max-age-ms <ms>", "stale quote cutoff", numeric, 5000)
		.option(
			"--fees <venue:maker:taker>",
			"fee bps per venue (repeatable)",
			fees,
		);
}
function controls(command: Command) {
	return command
		.option(
			"--live",
			"enable a signed operation (requires --confirm and --exchange)",
		)
		.option("--confirm", "explicitly confirm the live operation");
}
common(
	program
		.command("scan")
		.description("Compare BBO, median, dispersion and net edge"),
)
	.option("--json", "JSON snapshot")
	.option("--csv", "CSV rows")
	.option("--table", "text table (default)")
	.action(
		async (
			o: ScanOptions & { json?: boolean; csv?: boolean; table?: boolean },
		) => {
			if ([o.json, o.csv, o.table].filter(Boolean).length > 1)
				throw new Error("Choose a single output format");
			const snapshot = await scan(o);
			console.log(render(snapshot, o.json ? "json" : o.csv ? "csv" : "table"));
			if (!snapshot.oracle) process.exitCode = 1;
		},
	);
common(program.command("watch").description("Stream NDJSON snapshots"))
	.option("--count <n>", "number of snapshots", numeric, 3)
	.option("--interval-ms <ms>", "delay between scans", numeric, 5000)
	.action(async (o: WatchOptions) => {
		for await (const snapshot of watch(o))
			console.log(JSON.stringify(snapshot));
	});
controls(
	common(
		program
			.command("convergence-plan")
			.description("Build a single spot limit template (dry run by default)"),
	),
)
	.requiredOption("--notional-usd <usd>", "up to $100", numeric)
	.option("--exchange <venue>", "target venue", parseExchange)
	.addOption(
		new Option("--side <direction>")
			.choices(["auto", "buy", "sell"])
			.default("auto"),
	)
	.option("--offset-bps <bps>", "passive offset from bid or ask", numeric, 2)
	.action(
		async (
			o: ScanOptions & PlanOptions & { live?: boolean; confirm?: boolean },
		) => {
			checkNotional(o.notionalUsd);
			const output = o.live
				? await (await import("./live.js")).execute(o)
				: convergencePlan(await scan(o), o);
			console.log(JSON.stringify(output));
		},
	);
controls(
	program
		.command("cancel-owned")
		.description(
			"Cancel one locally receipted order with matching credentials",
		),
)
	.requiredOption("--exchange <venue>", "original exchange", parseExchange)
	.requiredOption("--receipt <id>", "local receipt UUID")
	.action(async (o) => {
		if (!o.live) throw new Error("Cancellation requires --live and --confirm");
		console.log(
			JSON.stringify(await (await import("./live.js")).cancelOwned(o)),
		);
	});
program
	.command("mcp")
	.description("Serve read-only MCP tools on stdio")
	.action(async () => {
		await (await import("./mcp.js")).serve();
	});
try {
	await program.parseAsync();
} catch (error) {
	console.error(error instanceof Error ? error.message : "Command failed");
	process.exitCode = 1;
}
