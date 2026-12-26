import type { Credentials } from "./clients.js";
import { type Exchange, parseExchange } from "./domain.js";
import { Journal } from "./journal.js";
import { submit, cancel, confirmedClosed } from "./orders.js";
import {
	type PlanOptions,
	convergencePlan,
	hyperliquidNotice,
	checkNotional,
} from "./plan.js";
import { collect, fetchBook, type ScanOptions } from "./scan.js";

interface Controls {
	live?: boolean;
	confirm?: boolean;
	exchange?: Exchange;
	fixture?: boolean;
}
function requireAuth(options: Controls) {
	if (options.exchange === "hyperliquid" && options.live)
		console.error(hyperliquidNotice);
	if (!options.live || !options.confirm || !options.exchange || options.fixture)
		throw new Error(
			"Requires --live --confirm --exchange and a non-fixture scan",
		);
	const exchange = parseExchange(options.exchange);
	const read = (suffix: string) => {
		const name = `${exchange.toUpperCase()}_${suffix}`;
		const value = process.env[name];
		if (!value?.trim()) throw new Error(`Missing ${name}`);
		return value;
	};
	const auth: Credentials =
		exchange === "hyperliquid"
			? { secret: read("PRIVATE_KEY") }
			: { key: read("API_KEY"), secret: read("API_SECRET") };
	if (["kucoin", "okx", "bitget"].includes(exchange))
		auth.passphrase = read("API_PASSPHRASE");
	if (exchange === "htx") auth.account = read("ACCOUNT_ID");
	if (exchange === "coinbase")
		auth.secret = auth.secret.replaceAll("\\n", "\n");
	return { exchange, auth };
}

export async function execute(
	options: Controls & PlanOptions & ScanOptions,
	loopback?: string,
) {
	const { auth } = requireAuth(options);
	checkNotional(options.notionalUsd);
	if ((options.maxAgeMs ?? 5000) > 5000)
		throw new Error("Live freshness limit is 5000 ms");
	const snapshot = await collect(options, (exchange, symbol) =>
		fetchBook(exchange, symbol, loopback),
	);
	const plan = convergencePlan(snapshot, options, auth.account);
	const journal = new Journal();
	try {
		const row = journal.reserve(plan, auth);
		try {
			if (
				snapshot.quotes.some(
					(q) => Date.now() - q.timestamp > (options.maxAgeMs ?? 5000),
				)
			)
				throw new Error("Stale snapshot");
			const result = await submit(plan.order, auth, loopback);
			journal.record(row, auth, result);
			return {
				dryRun: false,
				receipt: row.id,
				exchange: plan.exchange,
				market: plan.market,
				side: plan.side,
				quantity: plan.quantity,
				limitPrice: plan.limitPrice,
				...result,
			};
		} catch {
			throw new Error(
				`Submission unconfirmed. Reservation ${row.id} retained. Check the venue before retrying.`,
			);
		}
	} finally {
		journal.close();
	}
}

export async function cancelOwned(
	options: Controls & { receipt: string },
	loopback?: string,
) {
	const { auth, exchange } = requireAuth(options);
	const journal = new Journal();
	try {
		const owned = journal.owned(options.receipt, exchange, auth);
		const accepted = await cancel(owned, auth, loopback).catch(() => false);
		const closed = await confirmedClosed(owned, auth, accepted, loopback).catch(
			() => false,
		);
		if (!closed)
			throw new Error(
				"Closure unconfirmed. Receipt retained. Check the venue.",
			);
		journal.finish(options.receipt, owned, auth);
		return { dryRun: false, receipt: options.receipt, exchange, closed };
	} finally {
		journal.close();
	}
}
