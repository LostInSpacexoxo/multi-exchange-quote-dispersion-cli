if (process.env.RUN_LIVE_TESTS !== "1") {
	console.error("Public network tests require RUN_LIVE_TESTS=1");
	process.exit(1);
}
const { scan, exchanges } = await import("../dist/index.js");
const { quotes, errors } = await scan({ symbol: "BTC/USDT", maxAgeMs: 10000 });
for (const exchange of exchanges) {
	const q = quotes.find((q) => q.exchange === exchange);
	if (q) console.log(`${exchange} PASS ${q.market} ${q.mid}`);
	else {
		console.log(
			`${exchange} FAIL ${errors.find((e) => e.exchange === exchange)?.reason ?? "missing"}`,
		);
		process.exitCode = 1;
	}
}
