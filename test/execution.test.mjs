import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir, homedir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { execute, cancelOwned } from "../dist/live.js";
import { loopback } from "./server.mjs";

test("live workflow reserves before HTTP, restricts cancellation and keeps ambiguous attempts", async (t) => {
	const dir = mkdtempSync(join(tmpdir(), "owned-"));
	const env = { ...process.env };
	const ephemeral = () => randomBytes(32).toString("hex");
	const secret = ephemeral();
	Object.assign(process.env, {
		HOME: dir,
		USERPROFILE: dir,
		BINANCE_API_KEY: ephemeral(),
		BINANCE_API_SECRET: secret,
	});
	t.after(() => {
		for (const name of [
			"HOME",
			"USERPROFILE",
			"BINANCE_API_KEY",
			"BINANCE_API_SECRET",
		]) {
			if (env[name] === undefined) delete process.env[name];
			else process.env[name] = env[name];
		}
		rmSync(dir, { recursive: true, force: true });
	});
	assert.equal(homedir(), dir);
	const rows = () => {
		const db = new DatabaseSync(
			join(dir, ".multi-exchange-quote-dispersion-cli", "orders.sqlite"),
			{ readOnly: true },
		);
		try {
			return db
				.prepare("select state,orderId from orders order by rowid")
				.all();
		} finally {
			db.close();
		}
	};
	let pendingWhileSending = false,
		ambiguous = false;
	const { baseUrl, requests } = await loopback(t, (req) => {
		const path = req.url.pathname;
		const book = { bids: [["99", "2"]], asks: [["101", "1"]] };
		if (path.endsWith("/spot/order_book"))
			return { ...book, update: Date.now() };
		if (path.endsWith("level2_20"))
			return { code: "200000", data: { ...book, time: Date.now() } };
		if (path.endsWith("/api/v3/depth"))
			return { bids: [["89", "1"]], asks: [["91", "1"]] };
		if (path.endsWith("/api/v3/order")) {
			if (req.method === "POST") {
				pendingWhileSending = rows().at(-1).state === "pending";
				return ambiguous ? {} : { orderId: 125, status: "NEW" };
			}
			if (
				req.method === "DELETE" &&
				req.url.searchParams.get("orderId") === "125"
			)
				return { orderId: 125, status: "CANCELED" };
		}
	});
	const options = {
		live: true,
		confirm: true,
		exchange: "binance",
		symbol: "BTC/USDT",
		notionalUsd: 100,
		exchanges: ["binance", "gateio", "kucoin"],
	};
	const result = await execute(options, baseUrl);
	assert.ok(pendingWhileSending);
	assert.equal(result.side, "buy");
	assert.equal(rows()[0].state, "open");
	const cancel = { ...options, receipt: result.receipt };
	const before = requests.length;
	process.env.BINANCE_API_SECRET = ephemeral();
	await assert.rejects(cancelOwned(cancel, baseUrl), /matching/);
	process.env.BINANCE_API_SECRET = secret;
	await assert.rejects(
		cancelOwned({ ...cancel, receipt: "125" }, baseUrl),
		/matching/,
	);
	assert.equal(requests.length, before);
	assert.equal((await cancelOwned(cancel, baseUrl)).closed, true);
	assert.equal(rows()[0].state, "closed");
	await assert.rejects(cancelOwned(cancel, baseUrl), /matching/);
	ambiguous = true;
	await assert.rejects(execute(options, baseUrl), /unconfirmed/);
	assert.equal(rows()[1].state, "pending");
	await assert.rejects(execute(options, baseUrl), /hour/);
	assert.equal(requests.filter((r) => r.method === "POST").length, 2);
});
