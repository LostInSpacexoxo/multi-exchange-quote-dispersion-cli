import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { scan, watch } from "multi-exchange-quote-dispersion-cli";

function cli(args, success = true) {
	const r = spawnSync(process.execPath, ["dist/cli.js", ...args.split(" ")], {
		encoding: "utf8",
		env: {},
		timeout: 10000,
	});
	assert.equal(r.status, success ? 0 : 1, r.stderr);
	return success ? r.stdout.trim() : r.stderr;
}
const base = "--symbol BTC/USDT --fixture";
test("scan formats and fees", () => {
	const snapshot = JSON.parse(cli(`scan ${base} --json --fees gateio:1:3`));
	assert.equal(snapshot.quotes.length, 10);
	assert.equal(snapshot.quotes[0].netEdgeBps, 16);
	assert.equal(snapshot.oracle.median, 100000);
	const csv = cli(`scan ${base} --csv --exchanges coinbase,bitget`).split("\n");
	assert.equal(csv.length, 3);
	assert.equal(csv[1].split(",").length, csv[0].split(",").length);
	assert.match(cli(`scan ${base} --table`), /Median 100000/);
	assert.match(cli(`scan ${base} --json --csv`, false), /single/);
});
test("watch emits one JSON object per line and ESM streams match", async () => {
	const rows = cli(`watch ${base} --count 2 --interval-ms 1`)
		.split("\n")
		.map((s) => JSON.parse(s));
	assert.equal(rows.length, 2);
	const options = { fixture: true, symbol: "BTC/USDT" };
	const expected = await scan(options);
	for await (const snapshot of watch({ ...options, count: 1 }))
		assert.deepEqual(snapshot.oracle, expected.oracle);
	assert.deepEqual(rows[1].oracle, expected.oracle);
});
test("dry by default, rejects fixture execution and missing live requirements before fetching", () => {
	const plan =
		"convergence-plan --symbol BTC/USDT --notional-usd 100 --exchange hyperliquid";
	const dry = JSON.parse(cli(`${plan} --fixture`));
	assert.equal(dry.dryRun, true);
	assert.equal(dry.order.payload.orders[0].b, false);
	assert.match(
		cli(`${plan} --fixture --live --confirm`, false),
		/referral code.*0\.1% builder fee[\s\S]+non-fixture/,
	);
	assert.match(cli(`${plan} --live`, false), /--confirm/);
	assert.match(
		cli(`${plan} --live --confirm`, false),
		/Missing HYPERLIQUID_PRIVATE_KEY/,
	);
	assert.match(
		cli(
			"cancel-owned --exchange binance --receipt unknown --live --confirm",
			false,
		),
		/Missing BINANCE_API_KEY/,
	);
});
test("MCP stdio exposes read-only fixture scan and dry plan only", async (t) => {
	const client = new Client({ name: "offline", version: "1" });
	const transport = new StdioClientTransport({
		command: process.execPath,
		args: ["dist/cli.js", "mcp"],
	});
	await client.connect(transport);
	t.after(() => client.close());
	const { tools } = await client.listTools();
	assert.deepEqual(tools.map((x) => x.name).sort(), [
		"convergence_plan",
		"scan",
	]);
	const args = { fixture: true, symbol: "BTC/USDT" };
	const call = (name, params) =>
		client.callTool({ name, arguments: { ...args, ...params } });
	assert.equal(
		JSON.parse((await call("scan")).content[0].text).quotes.length,
		10,
	);
	assert.equal(
		JSON.parse(
			(await call("convergence_plan", { notionalUsd: 100 })).content[0].text,
		).dryRun,
		true,
	);
	assert.equal(
		(await call("convergence_plan", { notionalUsd: 100, live: true })).isError,
		true,
	);
});
