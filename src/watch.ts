import { setTimeout as delay } from "node:timers/promises";
import { scan, type ScanOptions } from "./scan.js";

export interface WatchOptions extends ScanOptions {
	intervalMs?: number;
	count?: number;
	signal?: AbortSignal;
}
export async function* watch(options: WatchOptions) {
	const { count = 3, intervalMs = 5000, signal } = options;
	if (
		!Number.isSafeInteger(count) ||
		count < 1 ||
		!Number.isSafeInteger(intervalMs) ||
		intervalMs < 1 ||
		intervalMs > 2147483647
	)
		throw new Error("Invalid count or interval-ms");
	for (let i = 0; i < count && !signal?.aborted; i++) {
		if (i) await delay(intervalMs, undefined, { signal });
		yield await scan(options);
	}
}
