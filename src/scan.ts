import { clients } from "./clients.js";
import {
	type Book,
	type Failure,
	type Analysis,
	type Settings,
	type Exchange,
	exchanges,
	analyze,
	normalizeSymbol,
	validate,
} from "./domain.js";

export interface ScanOptions extends Settings {
	symbol: string;
	exchanges?: readonly Exchange[];
	fixture?: boolean;
}
export interface Snapshot extends Analysis {
	symbol: string;
	timestamp: number;
	fixture: boolean;
}

function marketName(exchange: Exchange, symbol: string) {
	const [base, quote] = symbol.split("/");
	switch (exchange) {
		case "gateio":
			return `${base}_${quote}`;
		case "kucoin":
		case "okx":
			return `${base}-${quote}`;
		case "coinbase":
			return `${base}-USD`;
		case "hyperliquid":
			return `${(["BTC", "ETH", "SOL"].includes(base) ? "U" : "") + base}/USDC`;
		case "htx":
			return (base + quote).toLowerCase();
		case "kraken":
			return (base === "BTC" ? "XBT" : base) + quote;
		default:
			return base + quote;
	}
}

function decimal(value: unknown) {
	if (typeof value === "number") return value;
	if (typeof value === "string" && /^\d+(\.\d+)?$/.test(value))
		return Number(value);
	return NaN;
}
type Level = readonly unknown[];
export async function fetchBook(
	exchange: Exchange,
	symbol: string,
	baseUrl?: string,
): Promise<Book> {
	const sdk = clients(undefined, baseUrl);
	const market = marketName(exchange, symbol);
	const start = Date.now();
	function book(b: Level, a: Level, ts: unknown, local = false): Book {
		return {
			exchange,
			market,
			bid: decimal(b[0]),
			bidSize: decimal(b[1]),
			ask: decimal(a[0]),
			askSize: decimal(a[1]),
			timestamp: decimal(ts),
			timestampSource: local ? "local" : "exchange",
		};
	}
	switch (exchange) {
		case "gateio": {
			const r = await sdk
				.gateio()
				.getSpotOrderBook({ currency_pair: market, limit: 5 });
			return book(r.bids[0], r.asks[0], r.update);
		}
		case "kucoin": {
			const { data } = await sdk
				.kucoin()
				.getOrderBookLevel20({ symbol: market });
			return book(data.bids[0], data.asks[0], data.time);
		}
		case "coinbase": {
			const { pricebook: r } = await sdk
				.coinbase()
				.getPublicProductBook({ product_id: market, limit: 1 });
			if (r.product_id !== market) throw new Error("Market mismatch");
			const [b, a] = [r.bids[0], r.asks[0]];
			return book([b.price, b.size], [a.price, a.size], Date.parse(r.time));
		}
		case "hyperliquid": {
			const hl = sdk.hyperliquid();
			const asset = await hl.resolveAsset(market);
			if (asset.kind !== "spot") throw new Error("Unknown spot market");
			const r = await hl.getOrderBook({ coin: asset.canonicalName });
			if (r.coin !== asset.canonicalName) throw new Error("Market mismatch");
			const [b, a] = [r.levels[0][0], r.levels[1][0]];
			return {
				...book([b.px, b.sz], [a.px, a.sz], r.time),
				spotAsset: asset.assetId,
				sizeDecimals: asset.szDecimals,
			};
		}
		case "kraken": {
			const { result } = await sdk
				.kraken()
				.getOrderBook({ pair: market, count: 1 });
			const { bids, asks } = Object.values(result)[0];
			return book(
				bids[0],
				asks[0],
				Math.min(decimal(bids[0][2]), decimal(asks[0][2])) * 1000,
			);
		}
		case "htx": {
			const { tick } = await sdk
				.htx()
				.getMarketDepth({ symbol: market, type: "step0", depth: 5 });
			return book(tick.bids[0], tick.asks[0], tick.ts);
		}
		case "binance": {
			const r = await sdk.binance().getOrderBook({ symbol: market, limit: 5 });
			return book(r.bids[0], r.asks[0], start, true);
		}
		case "bybit": {
			const { result: r, retCode } = await sdk
				.bybit()
				.getOrderbook({ category: "spot", symbol: market, limit: 1 });
			if (retCode !== 0 || r.s !== market) throw new Error("Invalid book");
			return book(r.b[0], r.a[0], r.ts);
		}
		case "okx": {
			const [r] = await sdk.okx().getOrderBook({ instId: market, sz: "1" });
			return book(r.bids[0], r.asks[0], r.ts);
		}
		case "bitget": {
			const { data } = await sdk
				.bitgetPublic()
				.getOrderBook({ symbol: market, limit: "5", category: "SPOT" });
			return book(data.b[0], data.a[0], data.ts);
		}
	}
}

function fixtureBook(exchange: Exchange, symbol: string, now: number): Book {
	const i = exchanges.indexOf(exchange);
	const mid = 100000 + [-200, -10, -6, 150, 0, 0, 200, 7, 9, -3][i];
	return {
		exchange,
		market: marketName(exchange, symbol),
		bid: mid - 1,
		ask: mid + 1,
		bidSize: 1 + i / 10,
		askSize: 2 + i / 10,
		timestamp: now,
		...(exchange === "hyperliquid"
			? { spotAsset: 10001, sizeDecimals: 5 }
			: {}),
	};
}

async function isolated(
	load: typeof fetchBook,
	exchange: Exchange,
	symbol: string,
): Promise<Book | Failure> {
	let timer: NodeJS.Timeout | undefined;
	try {
		const timeout = new Promise<Failure>((resolve) => {
			timer = setTimeout(() => resolve({ exchange, reason: "timeout" }), 4000);
		});
		return await Promise.race([load(exchange, symbol), timeout]);
	} catch {
		return { exchange, reason: "unavailable" };
	} finally {
		clearTimeout(timer);
	}
}
export async function collect(
	options: ScanOptions,
	load: typeof fetchBook,
): Promise<Snapshot> {
	const symbol = normalizeSymbol(options.symbol);
	const venues = options.exchanges ?? exchanges;
	if (!venues.length) throw new Error("Select at least one exchange");
	validate(options, venues);
	const start = Date.now();
	const results = await Promise.all(
		venues.map((e) =>
			options.fixture
				? fixtureBook(e, symbol, start)
				: isolated(load, e, symbol),
		),
	);
	const timestamp = Date.now();
	const analysis = analyze(
		results.filter((r) => "bid" in r),
		{ ...options, now: timestamp },
	);
	analysis.errors.push(...results.filter((r) => "reason" in r));
	return { ...analysis, symbol, timestamp, fixture: options.fixture ?? false };
}
export function scan(options: ScanOptions) {
	return collect(options, fetchBook);
}
