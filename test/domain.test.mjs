import test from "node:test";
import assert from "node:assert/strict";
import { analyze, exchanges, scan } from "../dist/index.js";

function books(...prices) {
	return prices.map((mid, i) => ({
		exchange: exchanges[i],
		market: "BTCUSDT",
		bid: mid - 0.1,
		ask: mid + 0.1,
		bidSize: 1,
		askSize: 2,
		timestamp: 10000,
	}));
}

test("interpolates quartiles, normalizes deviations and deducts both fees", () => {
	const { oracle, quotes } = analyze(books(90, 99, 101, 110), {
		now: 10000,
		outlierBps: 500,
		zThreshold: 1,
		fees: { gateio: { maker: 3, taker: 7 } },
	});
	assert.equal(oracle.median, 100);
	assert.equal(oracle.mad, 5.5);
	assert.equal(oracle.rangeBps, 2000);
	assert.equal(oracle.iqrBps, 650);
	assert.equal(quotes[0].deviationUsd, -10);
	assert.equal(quotes[0].deviationBps, -1000);
	assert.equal(quotes[0].netEdgeBps, 990);
	assert.ok(Math.abs(quotes[0].zScore + (0.67448975 * 10) / 5.5) < 1e-7);
	assert.deepEqual(
		quotes.map((q) => q.outlier),
		["cheap", null, null, "rich"],
	);
});
test("trim tails, handle zero MAD and isolate stale/invalid books", () => {
	const data = books(1, 100, 100, 100, 100, 100, 100, 100, 100, 200);
	const snapshot = analyze(data, { now: 10000 });
	assert.equal(snapshot.oracle.trimmedMean, 100);
	assert.equal(snapshot.quotes[0].zScore, null);
	assert.equal(snapshot.quotes[0].outlier, "cheap");
	data[0].timestamp = 1;
	data[9].bid = 210;
	const filtered = analyze(data, { now: 10000 });
	assert.equal(filtered.oracle.rangeBps, 0);
	assert.deepEqual(
		filtered.errors.map((e) => e.reason),
		["stale", "invalid"],
	);
	assert.equal(analyze([]).oracle, null);
});
test("z-score alone flags a rich venue and validation rejects duplicate votes", async () => {
	const data = books(99, 100, 101, 120);
	assert.equal(
		analyze(data, { now: 10000, outlierBps: 5000 }).quotes[3].outlier,
		"rich",
	);
	assert.throws(() => analyze([data[0], data[0]]));
	await assert.rejects(scan({ symbol: "BTC/EUR", fixture: true }));
	await assert.rejects(
		scan({ symbol: "BTC/USD", fixture: true, zThreshold: NaN }),
	);
});
