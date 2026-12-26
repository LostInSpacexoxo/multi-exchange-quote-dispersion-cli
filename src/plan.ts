import { Decimal } from "decimal.js";
import {
	type Exchange,
	type Quote,
	positive,
	parseExchange,
} from "./domain.js";
import type { Snapshot } from "./scan.js";

export const hyperliquidNotice =
	"@siebly/hyperliquid-api sets a referral code and can approve a 0.1% builder fee.";
export interface PlanOptions {
	notionalUsd: number;
	exchange?: Exchange;
	side?: "auto" | "buy" | "sell";
	offsetBps?: number;
}
type Side = "buy" | "sell";

// Keep the method and its argument together so the submission switch type-checks
// every template against its installed SDK. Attribution is added by the client.
function template(
	q: Quote,
	side: Side,
	price: string,
	size: string,
	account: string,
) {
	const symbol = q.market;
	const upper = side === "buy" ? "BUY" : "SELL";
	switch (q.exchange) {
		case "gateio":
			return {
				exchange: q.exchange,
				method: "submitSpotOrder",
				payload: {
					side,
					currency_pair: symbol,
					account: "spot",
					type: "limit",
					amount: size,
					price,
					time_in_force: "gtc",
				},
			} as const;
		case "kucoin":
			return {
				exchange: q.exchange,
				method: "submitHFOrder",
				payload: {
					symbol,
					side,
					type: "limit",
					price,
					size,
					timeInForce: "GTC",
				},
			} as const;
		case "coinbase":
			return {
				exchange: q.exchange,
				method: "submitOrder",
				payload: {
					product_id: symbol,
					side: upper,
					order_configuration: {
						limit_limit_gtc: {
							base_size: size,
							limit_price: price,
							post_only: false,
						},
					},
				},
			} as const;
		case "hyperliquid": {
			if (
				!q.spotAsset ||
				q.spotAsset < 10000 ||
				!Number.isSafeInteger(q.spotAsset)
			)
				throw new Error("Missing spot asset");
			const orders = [
				{
					a: q.spotAsset,
					b: side === "buy",
					p: price,
					s: size,
					r: false,
					t: { limit: { tif: "Gtc" as const } },
				},
			];
			return {
				exchange: q.exchange,
				method: "submitOrder",
				payload: { orders },
			} as const;
		}
		case "kraken":
			return {
				exchange: q.exchange,
				method: "submitOrder",
				payload: {
					pair: symbol,
					type: side,
					ordertype: "limit",
					price,
					volume: size,
				},
			} as const;
		case "htx":
			return {
				exchange: q.exchange,
				method: "submitOrder",
				payload: {
					"account-id": account,
					symbol,
					type: `${side}-limit`,
					price,
					amount: size,
				},
			} as const;
		case "binance":
			return {
				exchange: q.exchange,
				method: "submitNewOrder",
				payload: {
					symbol,
					side: upper,
					type: "LIMIT",
					timeInForce: "GTC",
					quantity: size,
					price,
				},
			} as const;
		case "bybit":
			return {
				exchange: q.exchange,
				method: "submitOrder",
				payload: {
					category: "spot",
					symbol,
					side: side === "buy" ? "Buy" : "Sell",
					orderType: "Limit",
					timeInForce: "GTC",
					qty: size,
					price,
				},
			} as const;
		case "okx":
			return {
				exchange: q.exchange,
				method: "submitOrder",
				payload: {
					instId: symbol,
					tdMode: "cash",
					side,
					ordType: "limit",
					sz: size,
					px: price,
				},
			} as const;
		case "bitget":
			return {
				exchange: q.exchange,
				method: "spotSubmitOrder",
				payload: {
					symbol,
					side,
					orderType: "limit",
					force: "gtc",
					price,
					size,
				},
			} as const;
	}
}
export type OrderTemplate = ReturnType<typeof template>;
export interface Plan {
	dryRun: true;
	fixture: boolean;
	symbol: string;
	market: string;
	exchange: Exchange;
	spotAsset?: number;
	timestamp: number;
	side: Side;
	notionalUsd: number;
	limitPrice: string;
	quantity: string;
	netEdgeBps: number;
	order: OrderTemplate;
	notice?: string;
}

export function checkNotional(usd: number) {
	if (
		!positive(usd, "notional-usd") ||
		usd > 100 ||
		new Decimal(usd).decimalPlaces() > 2
	)
		throw new Error("Limit is $100 per order, in whole cents");
	return Math.round(usd * 100);
}

export function convergencePlan(
	snapshot: Snapshot,
	options: PlanOptions,
	account = "<HTX_ACCOUNT_ID>",
): Plan {
	const { exchange, side = "auto", notionalUsd, offsetBps = 2 } = options;
	checkNotional(notionalUsd);
	if (exchange !== undefined) parseExchange(exchange);
	if (
		!["auto", "buy", "sell"].includes(side) ||
		!Number.isFinite(offsetBps) ||
		offsetBps < 0 ||
		offsetBps > 100
	)
		throw new Error("Invalid side or offset (0–100 bps)");
	if (!snapshot.oracle || snapshot.quotes.length < 3)
		throw new Error("At least three fresh quotes required");
	const q = snapshot.quotes
		.filter(
			(q) =>
				q.outlier &&
				(!exchange || q.exchange === exchange) &&
				(side === "auto" || q.outlier === (side === "buy" ? "cheap" : "rich")),
		)
		.sort((a, b) => b.netEdgeBps - a.netEdgeBps)[0];
	if (!q) throw new Error("No matching outlier");
	const buy = q.outlier === "cheap";
	const direction = buy ? "buy" : "sell";
	const price = new Decimal(buy ? q.bid : q.ask)
		.mul(new Decimal(10000 + (buy ? -offsetBps : offsetBps)))
		.div(10000);
	const sizeDecimals =
		q.sizeDecimals ??
		(snapshot.symbol.startsWith("BTC/")
			? 5
			: snapshot.symbol.startsWith("ETH/")
				? 4
				: 6);
	const rounding = buy ? Decimal.ROUND_DOWN : Decimal.ROUND_UP;
	const limit = price
		.toSignificantDigits(q.exchange === "hyperliquid" ? 5 : 6, rounding)
		.toDecimalPlaces(
			q.exchange === "hyperliquid" ? 8 - sizeDecimals : 10,
			rounding,
		);
	const quantity = new Decimal(notionalUsd)
		.div(limit)
		.toDecimalPlaces(sizeDecimals, Decimal.ROUND_DOWN);
	if (
		!limit.isPositive() ||
		limit.isZero() ||
		!quantity.isFinite() ||
		quantity.lte(0) ||
		quantity.times(limit).gt(notionalUsd)
	)
		throw new Error("Order cannot be sized within limit");
	return {
		dryRun: true,
		fixture: snapshot.fixture,
		symbol: snapshot.symbol,
		market: q.market,
		exchange: q.exchange,
		spotAsset: q.spotAsset,
		timestamp: q.timestamp,
		side: direction,
		notionalUsd,
		limitPrice: limit.toFixed(),
		quantity: quantity.toFixed(),
		netEdgeBps: q.netEdgeBps,
		order: template(q, direction, limit.toFixed(), quantity.toFixed(), account),
		...(q.exchange === "hyperliquid" ? { notice: hyperliquidNotice } : {}),
	};
}
