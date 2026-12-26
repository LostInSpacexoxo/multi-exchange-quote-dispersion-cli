import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes, generateKeyPairSync } from "node:crypto";
import { scan, convergencePlan, exchanges } from "../dist/index.js";
import { submit, cancel } from "../dist/orders.js";
import { loopback } from "./server.mjs";

const snapshot = await scan({ symbol: "BTC/USDT", fixture: true });
test("convergence is directional, passive, capped and dry", () => {
	const plan = convergencePlan(snapshot, {
		notionalUsd: 100,
		exchange: "binance",
	});
	assert.equal(plan.dryRun, true);
	assert.equal(plan.side, "sell");
	assert.ok(Number(plan.limitPrice) > 100201);
	assert.ok(Number(plan.quantity) * Number(plan.limitPrice) <= 100);
	assert.equal(
		convergencePlan(snapshot, { side: "buy", notionalUsd: 10 }).exchange,
		"gateio",
	);
	for (const options of [
		{ notionalUsd: 100.01 },
		{ notionalUsd: -1 },
		{ notionalUsd: NaN },
		{ exchange: "kraken" },
		{ exchange: "binance", side: "buy" },
		{ offsetBps: 101 },
	])
		assert.throws(() =>
			convergencePlan(snapshot, { notionalUsd: 100, ...options }),
		);
});

function credentials(exchange) {
	const value = () => randomBytes(32).toString("base64");
	const auth = {
		key: value(),
		secret: value(),
		passphrase: value(),
		account: "123",
	};
	if (exchange === "coinbase")
		auth.secret = generateKeyPairSync("ec", {
			namedCurve: "prime256v1",
		}).privateKey.export({ format: "pem", type: "sec1" });
	if (exchange === "hyperliquid")
		auth.secret = "0x" + randomBytes(32).toString("hex");
	return auth;
}
const orderId = "125";
function response(exchange, req, cancelling) {
	const { body } = req;
	switch (exchange) {
		case "gateio":
			return { id: orderId, status: cancelling ? "cancelled" : "open" };
		case "kucoin":
			return { code: "200000", data: { orderId } };
		case "coinbase":
			return cancelling
				? { results: [{ success: true, order_id: orderId }] }
				: { success: true, success_response: { order_id: orderId } };
		case "kraken":
			return { error: [], result: { txid: [orderId], count: 1 } };
		case "htx":
			return { status: "ok", data: orderId };
		case "binance":
			return { orderId: 125, status: cancelling ? "CANCELED" : "NEW" };
		case "bybit":
			return { retCode: 0, result: { orderId } };
		case "okx":
			return { code: "0", msg: "", data: [{ sCode: "0", ordId: orderId }] };
		case "bitget":
			return { code: "00000", data: { orderId } };
		case "hyperliquid":
			if (body.type === "userRole") return { role: "user" };
			if (body.type === "maxBuilderFee") return 100;
			return {
				status: "ok",
				response: {
					type: body.action?.type,
					data: {
						statuses: [cancelling ? "success" : { resting: { oid: 125 } }],
					},
				},
			};
	}
}
function verify(exchange, requests) {
	const { headers: h, body: b, url } = requests[0];
	const query = url.searchParams;
	switch (exchange) {
		case "gateio":
			assert.ok(h.sign);
			assert.equal(h["x-gate-channel-id"], "gateapinode");
			break;
		case "kucoin":
			assert.ok(h["kc-api-sign"] && h["kc-api-partner-sign"]);
			assert.equal(h["kc-api-partner"], "NODESDK");
			break;
		case "coinbase":
			assert.match(h.authorization, /^Bearer /);
			assert.match(b.client_order_id, /^cbnode/);
			break;
		case "kraken":
			assert.ok(h["api-sign"]);
			assert.equal(b.broker, "AA56 N84G TOOP ELJQ");
			break;
		case "htx":
			assert.ok(query.has("Signature"));
			assert.equal(b.channel_code, "AA8568bd0c");
			break;
		case "binance":
			assert.ok(query.has("signature") || b.signature);
			assert.match(
				query.get("newClientOrderId") ?? b.newClientOrderId,
				/^x-C5MUFJUJ/,
			);
			break;
		case "bybit":
			assert.ok(h["x-bapi-sign"]);
			assert.equal(h["x-referer"], "bybitapinode");
			break;
		case "okx":
			assert.ok(h["ok-access-sign"]);
			assert.equal(b.tag, "159881cb7207BCDE");
			break;
		case "bitget":
			assert.ok(h["access-sign"]);
			assert.equal(h["x-channel-api-code"], "hbnni");
			break;
		case "hyperliquid": {
			const action = (type) =>
				requests.find((r) => r.body.action?.type === type)?.body;
			assert.ok(action("setReferrer").signature);
			assert.equal(action("setReferrer").action.code, "SIEBLY");
			assert.ok(action("order").signature);
			assert.deepEqual(action("order").action.builder, {
				b: "0x72f1ad41b790228c4bc4c08eb1e007bf6e4448c2",
				f: 100,
			});
			break;
		}
	}
}

for (const exchange of exchanges)
	test(exchange + " signed order attribution and cancellation", async (t) => {
		let cancelling = false;
		const auth = credentials(exchange);
		const { baseUrl, requests } = await loopback(t, (req) =>
			response(exchange, req, cancelling),
		);
		const quotes = snapshot.quotes.map((q) =>
			q.exchange === exchange ? { ...q, outlier: "cheap" } : q,
		);
		const plan = convergencePlan(
			{ ...snapshot, quotes },
			{ exchange, notionalUsd: 100 },
			auth.account,
		);
		const result = await submit(plan.order, auth, baseUrl);
		assert.deepEqual(result, { orderId, filled: false });
		verify(exchange, requests);
		cancelling = true;
		const count = requests.length;
		assert.equal(await cancel({ ...plan, orderId }, auth, baseUrl), true);
		assert.ok(requests.length > count);
	});
