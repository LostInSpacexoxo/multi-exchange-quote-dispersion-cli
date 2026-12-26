import assert from "node:assert/strict";
import test from "node:test";
import { exchanges } from "../dist/index.js";
import { collect, fetchBook } from "../dist/scan.js";
import { loopback } from "./server.mjs";

test("all ten SDKs parse unsigned spot books from HTTP", async (t) => {
	const ts = Date.now();
	const bids = [["99", "2", ts / 1000]],
		asks = [["101", "3", ts / 1000]];
	const book = { bids, asks, ts };
	const { baseUrl, requests } = await loopback(t, ({ url, body }) => {
		const path = url.pathname;
		if (path.endsWith("/spot/order_book")) return { ...book, update: ts };
		if (path.endsWith("level2_20"))
			return { code: "200000", data: { ...book, time: ts } };
		if (path.endsWith("/product_book"))
			return {
				pricebook: {
					product_id: "BTC-USD",
					bids: [{ price: "99", size: "2" }],
					asks: [{ price: "101", size: "3" }],
					time: new Date(ts).toISOString(),
				},
			};
		if (path.endsWith("/Depth"))
			return { error: [], result: { XBTUSDT: book } };
		if (path.endsWith("/market/depth")) return { status: "ok", tick: book };
		if (path.endsWith("/api/v3/depth")) return book;
		if (path.endsWith("/v5/market/orderbook"))
			return { retCode: 0, result: { s: "BTCUSDT", b: bids, a: asks, ts } };
		if (path.endsWith("/market/books"))
			return { code: "0", msg: "", data: [book] };
		if (path.endsWith("/api/v3/market/orderbook"))
			return { code: "00000", data: { b: bids, a: asks, ts } };
		if (body.type === "spotMeta")
			return {
				tokens: [
					{ index: 0, name: "USDC" },
					{ index: 1, name: "UBTC", szDecimals: 5 },
				],
				universe: [{ index: 5, tokens: [1, 0], name: "@5" }],
			};
		if (body.type === "perpDexs") return [null];
		if (body.type === "allPerpMetas") return [{ universe: [] }];
		if (body.type === "l2Book" && body.coin === "@5")
			return {
				coin: "@5",
				time: ts,
				levels: [[{ px: "99", sz: "2" }], [{ px: "101", sz: "3" }]],
			};
	});
	for (const e of exchanges) {
		const r = await fetchBook(e, "BTC/USDT", baseUrl);
		assert.deepEqual([r.bid, r.ask, r.bidSize, r.askSize], [99, 101, 2, 3], e);
		assert.ok(Math.abs(r.timestamp - ts) < 1000, e);
		if (e === "hyperliquid") assert.equal(r.spotAsset, 10005);
	}
	for (const r of requests)
		assert.doesNotMatch(
			Object.keys(r.headers).join(" "),
			/authorization|api-key|api-sign|signature|apikey/i,
		);
});

test("starts all calls before waiting and isolates failures", async () => {
	const started = [];
	const r = await collect({ symbol: "BTC/USDT" }, async (exchange) => {
		started.push(exchange);
		await Promise.resolve();
		if (started.length !== 10 || exchange === "okx")
			throw new Error("private details");
		return {
			exchange,
			market: "BTCUSDT",
			bid: 1,
			ask: 2,
			bidSize: 1,
			askSize: 2,
			timestamp: Date.now(),
		};
	});
	assert.equal(r.quotes.length, 9);
	assert.deepEqual(r.errors, [{ exchange: "okx", reason: "unavailable" }]);
});
