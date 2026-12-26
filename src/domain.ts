export const exchanges = [
	"gateio",
	"kucoin",
	"coinbase",
	"hyperliquid",
	"kraken",
	"htx",
	"binance",
	"bybit",
	"okx",
	"bitget",
] as const;
export type Exchange = (typeof exchanges)[number];
export interface Fees {
	maker: number;
	taker: number;
}
export interface Settings {
	outlierBps?: number;
	zThreshold?: number;
	maxAgeMs?: number;
	fees?: Partial<Record<Exchange, Fees>>;
}
export interface Book {
	exchange: Exchange;
	market: string;
	bid: number;
	ask: number;
	bidSize: number;
	askSize: number;
	timestamp: number;
	timestampSource?: "exchange" | "local";
	spotAsset?: number;
	sizeDecimals?: number;
}
export interface Failure {
	exchange: Exchange;
	reason: "stale" | "invalid" | "unavailable" | "timeout";
}
export interface Quote extends Book {
	mid: number;
	deviationBps: number;
	deviationUsd: number;
	zScore: number | null;
	outlier: "rich" | "cheap" | null;
	fees: Fees;
	netEdgeBps: number;
}
export interface Oracle {
	median: number;
	trimmedMean: number;
	mad: number;
	rangeBps: number;
	iqrBps: number;
}
export interface Analysis {
	oracle: Oracle | null;
	quotes: Quote[];
	errors: Failure[];
}

export function parseExchange(value: string): Exchange {
	const exchange = exchanges.find((e) => e === value);
	if (!exchange) throw new Error("Unsupported exchange");
	return exchange;
}
export function normalizeSymbol(symbol: string) {
	const normalized = symbol.toUpperCase();
	if (
		!/^[A-Z0-9]{2,15}\/(USD|USDC|USDT)$/.test(normalized) ||
		new Set(normalized.split("/")).size !== 2
	)
		throw new Error("Expected BASE/USD, BASE/USDT or BASE/USDC");
	return normalized;
}
export function positive(n: number, name: string) {
	if (!Number.isFinite(n) || n <= 0)
		throw new Error(`${name} must be positive and finite`);
	return n;
}
export function validate(options: Settings, venues: readonly Exchange[]) {
	if (new Set(venues).size !== venues.length)
		throw new Error("Duplicate exchange");
	for (const e of venues) parseExchange(e);
	positive(options.outlierBps ?? 8, "outlier-bps");
	positive(options.zThreshold ?? 2.5, "z-threshold");
	positive(options.maxAgeMs ?? 5000, "max-age-ms");
	for (const [venue, fee] of Object.entries(options.fees ?? {})) {
		parseExchange(venue);
		if (
			![fee.maker, fee.taker].every(
				(x) => Number.isFinite(x) && x >= 0 && x <= 10000,
			)
		)
			throw new Error("Invalid fees");
	}
}

function quantile(sorted: number[], q: number) {
	const index = (sorted.length - 1) * q;
	const lower = Math.floor(index);
	return (
		sorted[lower] + (sorted[Math.ceil(index)] - sorted[lower]) * (index - lower)
	);
}

export function analyze(
	books: readonly Book[],
	options: Settings & { now?: number } = {},
): Analysis {
	validate(
		options,
		books.map((b) => b.exchange),
	);
	const now = options.now ?? Date.now();
	if (!Number.isSafeInteger(now)) throw new Error("Invalid clock");
	const errors: Failure[] = [];
	const valid = books
		.filter((book) => {
			const { bid, ask, bidSize, askSize, timestamp, exchange } = book;
			if (
				![bid, ask, bidSize, askSize].every(
					(n) => Number.isFinite(n) && n >= 1e-18 && n <= 1e18,
				) ||
				bid > ask ||
				!Number.isFinite(timestamp) ||
				timestamp > now + 1000
			) {
				errors.push({ exchange, reason: "invalid" });
				return false;
			}
			if (now - timestamp > (options.maxAgeMs ?? 5000)) {
				errors.push({ exchange, reason: "stale" });
				return false;
			}
			return true;
		})
		.map((b) => ({ ...b, mid: (b.bid + b.ask) / 2 }));
	if (!valid.length) return { oracle: null, quotes: [], errors };
	const mids = valid.map((b) => b.mid).sort((a, b) => a - b);
	const median = quantile(mids, 0.5);
	const mad = quantile(
		mids.map((m) => Math.abs(m - median)).sort((a, b) => a - b),
		0.5,
	);
	const trim = Math.floor(mids.length / 10);
	const middle = mids.slice(trim, mids.length - trim);
	const bps = (v: number) => (v * 10000) / median;
	const oracle = {
		median,
		mad,
		trimmedMean: middle.reduce((a, b) => a + b) / middle.length,
		rangeBps: bps(mids[mids.length - 1] - mids[0]),
		iqrBps: bps(quantile(mids, 0.75) - quantile(mids, 0.25)),
	};
	const quotes = valid.map((q): Quote => {
		const deviationUsd = q.mid - median;
		const deviationBps = bps(deviationUsd);
		const zScore = mad === 0 ? null : (0.6744897501960817 * deviationUsd) / mad;
		const flagged =
			Math.abs(deviationBps) >= (options.outlierBps ?? 8) ||
			Math.abs(zScore ?? 0) >= (options.zThreshold ?? 2.5);
		const fees = options.fees?.[q.exchange] ?? { maker: 2, taker: 5 };
		const builderBps = q.exchange === "hyperliquid" ? 10 : 0;
		return {
			...q,
			deviationUsd,
			deviationBps,
			zScore,
			fees,
			outlier: flagged ? (deviationUsd > 0 ? "rich" : "cheap") : null,
			netEdgeBps: Math.abs(deviationBps) - fees.maker - fees.taker - builderBps,
		};
	});
	return { oracle, quotes, errors };
}
