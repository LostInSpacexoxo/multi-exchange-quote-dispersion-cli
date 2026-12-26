import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { scan, convergencePlan } from "../dist/index.js";
import { Journal } from "../dist/journal.js";

const plan = convergencePlan(
	await scan({ fixture: true, symbol: "BTC/USDT" }),
	{ exchange: "binance", notionalUsd: 100 },
);
const live = { ...plan, fixture: false };
const auth = {
	key: randomBytes(12).toString("hex"),
	secret: randomBytes(32).toString("hex"),
};
const hour = 3600000;
const start = Date.UTC(2026, 0, 1);
function journal(t) {
	const dir = mkdtempSync(join(tmpdir(), "dispersion-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	return dir;
}
test("durable pending slots and credential-bound tamper-evident receipts", (t) => {
	const dir = journal(t);
	const db = new Journal(dir);
	assert.throws(() => db.reserve(plan, auth));
	assert.throws(() => db.reserve({ ...live, notionalUsd: 101 }, auth));
	const row = db.reserve(live, auth, start);
	assert.throws(() => db.owned(row.id, "binance", auth));
	db.record(row, auth, { orderId: "123", filled: false });
	assert.throws(() => db.record(row, auth, { orderId: "234", filled: false }));
	db.reserve(live, auth, start);
	db.reserve({ ...live, notionalUsd: 50 }, auth, start);
	db.close();
	const other = new Journal(dir);
	assert.throws(() => other.reserve(live, auth, start + hour), /pending/);
	assert.throws(() => other.owned(row.id, "kraken", auth));
	assert.throws(() =>
		other.owned(row.id, "binance", { ...auth, key: "changed" }),
	);
	assert.throws(() =>
		other.owned(row.id, "binance", {
			...auth,
			secret: randomBytes(32).toString("hex"),
		}),
	);
	assert.equal(other.owned(row.id, "binance", auth).orderId, "123");
	const file = join(dir, "orders.sqlite");
	const tamper = new DatabaseSync(file);
	tamper.exec("UPDATE orders SET orderId='456' WHERE state='open'");
	tamper.close();
	assert.throws(() => other.owned(row.id, "binance", auth));
	other.close();
	for (const field of Object.values(auth))
		assert.equal(readFileSync(file).includes(field), false);
});
test("closed orders still count against hour and UTC day, across connections", (t) => {
	const dir = journal(t);
	const a = new Journal(dir),
		b = new Journal(dir);
	const close = (now, notionalUsd) => {
		const row = a.reserve({ ...live, notionalUsd }, auth, now);
		a.record(row, auth, { orderId: row.id, filled: false });
		b.finish(row.id, b.owned(row.id, "binance", auth), auth);
		assert.throws(() => a.owned(row.id, "binance", auth));
	};
	for (const now of [start, start + hour]) {
		close(now, 100);
		close(now, 100);
		close(now, 50);
		assert.throws(() => b.reserve(live, auth, now + hour - 1), /hour/);
	}
	assert.throws(() => b.reserve(live, auth, start + 2 * hour), /day/);
	close(start + 24 * hour, 100);
	a.close();
	b.close();
});
