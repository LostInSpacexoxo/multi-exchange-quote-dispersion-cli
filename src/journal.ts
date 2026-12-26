import { createHmac, randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Credentials } from "./clients.js";
import type { Exchange } from "./domain.js";
import type { Owned } from "./orders.js";
import { checkNotional, type Plan } from "./plan.js";

function seal(auth: Credentials, fields: unknown[]) {
	return createHmac("sha256", auth.secret)
		.update(
			JSON.stringify([auth.key, auth.passphrase, auth.account, ...fields]),
		)
		.digest("hex");
}
interface Reservation {
	id: string;
	exchange: Exchange;
	market: string;
	asset: number | null;
	cents: number;
	created: number;
}
function proof(
	auth: Credentials,
	row: Reservation,
	orderId: string | null,
	state: string,
) {
	return seal(auth, [
		row.id,
		row.exchange,
		row.market,
		row.asset,
		row.cents,
		row.created,
		orderId,
		state,
	]);
}
export class Journal {
	private db: DatabaseSync;
	constructor(
		directory = join(homedir(), ".multi-exchange-quote-dispersion-cli"),
	) {
		mkdirSync(directory, { recursive: true, mode: 0o700 });
		this.db = new DatabaseSync(join(directory, "orders.sqlite"));
		this.db.exec(`PRAGMA busy_timeout=5000;
 PRAGMA synchronous=FULL;
 CREATE TABLE IF NOT EXISTS orders(
 id TEXT PRIMARY KEY, exchange TEXT NOT NULL, market TEXT NOT NULL, asset INTEGER,
 cents INTEGER NOT NULL CHECK(cents BETWEEN 1 AND 10000), created INTEGER NOT NULL,
 orderId TEXT, state TEXT NOT NULL CHECK(state IN ('pending','open','closed')), proof TEXT NOT NULL
 ) STRICT;`);
	}
	close() {
		this.db.close();
	}
	reserve(plan: Plan, auth: Credentials, now = Date.now()) {
		const cents = checkNotional(plan.notionalUsd);
		if (
			plan.fixture ||
			plan.order.exchange !== plan.exchange ||
			plan.netEdgeBps <= 0
		)
			throw new Error("Live plan rejected");
		const row = {
			id: randomUUID(),
			exchange: plan.exchange,
			market: plan.market,
			asset: plan.spotAsset ?? null,
			cents,
			created: now,
		};
		// A competing process cannot read the budget and reserve in between these statements.
		this.db.exec("BEGIN IMMEDIATE");
		try {
			const usage = this.db
				.prepare(`SELECT
 COALESCE(SUM(cents) FILTER (WHERE created>?),0) AS hour,
 COALESCE(SUM(cents) FILTER (WHERE created>=?),0) AS day,
 COUNT(*) FILTER (WHERE state!='closed') AS active, MAX(created) AS latest FROM orders`)
				.get(now - 3600000, Math.floor(now / 86400000) * 86400000);
			if (!usage || Number(usage.latest) > now)
				throw new Error("Journal clock conflict");
			if (Number(usage.active) >= 3)
				throw new Error("Three open or pending orders");
			if (Number(usage.hour) + cents > 25000)
				throw new Error("Rolling hour limit exceeded");
			if (Number(usage.day) + cents > 50000)
				throw new Error("UTC day limit exceeded");
			this.db
				.prepare("INSERT INTO orders VALUES(?,?,?,?,?,?,NULL,'pending',?)")
				.run(
					row.id,
					row.exchange,
					row.market,
					row.asset,
					cents,
					now,
					proof(auth, row, null, "pending"),
				);
			this.db.exec("COMMIT");
			return row;
		} catch (e) {
			this.db.exec("ROLLBACK");
			throw e;
		}
	}
	record(
		row: Reservation,
		auth: Credentials,
		result: { orderId: string; filled: boolean },
	) {
		const state = result.filled ? "closed" : "open";
		const r = this.db
			.prepare(
				"UPDATE orders SET orderId=?,state=?,proof=? WHERE id=? AND state='pending' AND proof=?",
			)
			.run(
				result.orderId,
				state,
				proof(auth, row, result.orderId, state),
				row.id,
				proof(auth, row, null, "pending"),
			);
		if (r.changes !== 1) throw new Error("Invalid reservation");
	}
	owned(id: string, exchange: Exchange, auth: Credentials): Owned {
		const row = this.db
			.prepare(
				"SELECT * FROM orders WHERE id=? AND exchange=? AND state='open'",
			)
			.get(id, exchange) as
			| (Reservation & { orderId: string; proof: string })
			| undefined;
		if (
			!row ||
			!row.orderId ||
			row.proof !== proof(auth, row, row.orderId, "open")
		)
			throw new Error("No matching owned open order");
		return {
			exchange,
			market: row.market,
			spotAsset: row.asset ?? undefined,
			orderId: row.orderId,
		};
	}
	finish(id: string, order: Owned, auth: Credentials) {
		this.owned(id, order.exchange, auth);
		const r = this.db
			.prepare(
				"UPDATE orders SET state='closed',proof='' WHERE id=? AND orderId=? AND state='open'",
			)
			.run(id, order.orderId);
		if (r.changes !== 1) throw new Error("Receipt already closed");
	}
}
