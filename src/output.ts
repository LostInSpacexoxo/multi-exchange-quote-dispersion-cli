import type { Snapshot } from "./scan.js";
export function render(snapshot: Snapshot, format: "table" | "csv" | "json") {
	if (format === "json") return JSON.stringify(snapshot);
	const { oracle, quotes, errors, symbol, timestamp, fixture } = snapshot;
	if (format === "csv") {
		const header = [
			"symbol",
			"timestamp",
			"fixture",
			"exchange",
			"market",
			"bid",
			"ask",
			"bidSize",
			"askSize",
			"mid",
			"quoteTime",
			"timestampSource",
			"deviationUsd",
			"deviationBps",
			"zScore",
			"outlier",
			"makerBps",
			"takerBps",
			"netEdgeBps",
			"median",
			"trimmedMean",
			"mad",
			"rangeBps",
			"iqrBps",
			"error",
		];
		const rows = quotes.map((q) => [
			symbol,
			timestamp,
			fixture,
			q.exchange,
			q.market,
			q.bid,
			q.ask,
			q.bidSize,
			q.askSize,
			q.mid,
			q.timestamp,
			q.timestampSource,
			q.deviationUsd,
			q.deviationBps,
			q.zScore,
			q.outlier,
			q.fees.maker,
			q.fees.taker,
			q.netEdgeBps,
			oracle?.median,
			oracle?.trimmedMean,
			oracle?.mad,
			oracle?.rangeBps,
			oracle?.iqrBps,
			"",
		]);
		for (const error of errors)
			rows.push([
				symbol,
				timestamp,
				fixture,
				error.exchange,
				...Array(header.length - 5).fill(""),
				error.reason,
			]);
		return [header, ...rows].map((row) => row.join(",")).join("\n");
	}
	const lines = [
		`${symbol}  ${new Date(timestamp).toISOString()}${fixture ? "  FIXTURE" : ""}`,
	];
	if (oracle)
		lines.push(
			`Median ${oracle.median}  Trimmed mean ${oracle.trimmedMean}  MAD ${oracle.mad}  Range ${oracle.rangeBps.toFixed(2)} bps  IQR ${oracle.iqrBps.toFixed(2)} bps`,
		);
	const cells = [
		[
			"Venue",
			"Market",
			"Bid",
			"Size",
			"Ask",
			"Size",
			"Mid",
			"Δ USD",
			"Δ bps",
			"Z",
			"Net bps",
			"Outlier",
		],
		...quotes.map((q) =>
			[
				q.exchange,
				q.market,
				q.bid,
				q.bidSize,
				q.ask,
				q.askSize,
				q.mid,
				Number(q.deviationUsd.toPrecision(6)),
				q.deviationBps.toFixed(2),
				q.zScore?.toFixed(2) ?? "-",
				q.netEdgeBps.toFixed(2),
				q.outlier ?? "-",
			].map(String),
		),
	];
	const widths = cells[0].map((_, i) =>
		Math.max(...cells.map((row) => row[i].length)),
	);
	for (const row of cells)
		lines.push(
			row
				.map((v, i) => v.padEnd(widths[i]))
				.join("  ")
				.trimEnd(),
		);
	for (const e of errors) lines.push(`${e.exchange}  ${e.reason}`);
	return lines.join("\n");
}
