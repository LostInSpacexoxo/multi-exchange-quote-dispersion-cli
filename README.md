# multi-exchange-quote-dispersion-cli

```sh
npm install multi-exchange-quote-dispersion-cli
npx multi-exchange-quote-dispersion-cli scan --symbol BTC/USDT --fixture
```

From GitHub, with Node.js 22.13+ and npm installed, use

```sh
npm install github:LostInSpacexoxo/multi-exchange-quote-dispersion-cli
npx multi-exchange-quote-dispersion-cli --help
```

Compare ten spot markets using public Siebly SDK calls. Scans need no credentials. Plans default to dry runs. Add `--fixture` for offline synthetic data, including synthetic asset IDs.

**Hyperliquid disclosure.** On the signed order path, `@siebly/hyperliquid-api` sets a referral code and can approve a **0.1% builder fee**. The SDK can send separate signed actions. Live Hyperliquid commands also print the notice to stderr. All signed requests use the SDK's own signing and attribution behavior.

## Scan and watch

```sh
npx multi-exchange-quote-dispersion-cli scan --symbol BTC/USDT --table
npx multi-exchange-quote-dispersion-cli scan --symbol BTC/USDT --outlier-bps 8 --z-threshold 2.5 --json
npx multi-exchange-quote-dispersion-cli scan --symbol BTC/USDT --exchanges binance,bybit,okx --fees okx:3:8 --csv
npx multi-exchange-quote-dispersion-cli watch --symbol BTC/USDT --interval-ms 5000 --count 3 --fixture
```

The default table shows both prices, base sizes and deviations. JSON includes individual timestamps and errors. CSV has one row per venue. Watch emits one JSON object per line, waits between completed scans and defaults to three snapshots. A scan with no usable quotes returns a null oracle and exits nonzero. A partial scan still reports healthy venues.

| Venue | Siebly SDK | BTC/USDT spot market |
| --- | --- | --- |
| gateio | gateio-api | BTC_USDT |
| kucoin | kucoin-api | BTC-USDT |
| coinbase | coinbase-api | BTC-USD |
| hyperliquid | @siebly/hyperliquid-api | UBTC/USDC via spot metadata |
| kraken | @siebly/kraken-api | XBTUSDT |
| htx | @siebly/htx-api | btcusdt |
| binance | binance | BTCUSDT |
| bybit | bybit-api | BTCUSDT |
| okx | okx-api | BTC-USDT |
| bitget | bitget-api | BTCUSDT |

Use `BASE/USD`, `BASE/USDT` or `BASE/USDC`. Coinbase always uses USD. Hyperliquid uses USDC and maps BTC, ETH and SOL to their U-prefixed spot assets. Other venues use the requested quote currency. Check the returned `market` before acting. The calculations assume dollar parity and equivalent underlying assets. Stablecoin moves or wrapped-asset premiums can appear as outliers. Unsupported pairs can fail independently.

### Reading a snapshot

- Each venue gets one concurrent request budget of four seconds. The scanner discards crossed, malformed and stale books. The default `--max-age-ms` is 5000. Kraken uses the older best-level update. Binance depth lacks a book timestamp, so `timestampSource: "local"` measures age from request start and cannot detect an old upstream book.
- Each fresh venue gets one vote. The mid is the average of best bid and ask. The oracle reports the median, mean after trimming the lowest and highest 10% (rounded down per tail), and median absolute deviation (MAD). Range and interpolated interquartile range use the median as the bps denominator.
- A deviation is mid minus median. The modified z-score is `0.67448975 × deviation / MAD`. A zero MAD yields a null score and leaves the bps criterion active. Meeting either absolute threshold flags a positive deviation as rich or a negative one as cheap.
- Estimated net edge in bps subtracts one maker and one taker fee from the absolute deviation, plus 10 bps on Hyperliquid. Defaults of 2 and 5 bps are illustrative. Supply actual assumptions with repeated `--fees venue:maker:taker`. The estimate excludes spread, slippage, transfers, inventory risk and currency conversion.

## Convergence plans

```sh
npx multi-exchange-quote-dispersion-cli convergence-plan --symbol BTC/USDT --notional-usd 100 --side auto --offset-bps 2 --fixture
npx multi-exchange-quote-dispersion-cli convergence-plan --symbol BTC/USDT --notional-usd 50 --exchange binance --side sell --fixture
```

Plans require three fresh quotes. Auto selects the matching outlier with the largest estimated net edge, buying cheap or selling rich. Use `--exchange` to target one venue and `--exchanges` to select the oracle set. The offset moves the limit below the bid or above the ask by 0–100 bps. Orders are single spot limits. There is no hedge, automatic exit or guarantee of a maker fill.

The output includes the SDK method and input payload before signing. SDKs may generate client IDs or add broker fields. HTX uses an account ID placeholder in dry runs. Price rounds away from the spread to six significant digits, five on Hyperliquid. Quantity rounds down to five decimals for BTC, four for ETH and six otherwise, using SDK size metadata on Hyperliquid. Venue-specific tick sizes, minimums and balances can still cause rejections. Review the market, precision and order size first.

### Live operations

To submit, omit `--fixture` and explicitly supply **all** of `--exchange`, `--live` and `--confirm` on a plan. The command rescans the market and requires positive estimated edge and a freshness cutoff of at most five seconds. It never submits a saved template. The selected side and price may change between scans.

Provide credentials through the process environment only. Use the uppercase venue name for `VENUE`.

| Venue | Required environment variables |
| --- | --- |
| gateio, kraken, binance, bybit | `VENUE_API_KEY`, `VENUE_API_SECRET` |
| kucoin, okx, bitget | Same pair plus `VENUE_API_PASSPHRASE` |
| htx | Same pair plus `HTX_ACCOUNT_ID` |
| coinbase | `COINBASE_API_KEY` (CDP name), `COINBASE_API_SECRET` (CDP private key) |
| hyperliquid | `HYPERLIQUID_PRIVATE_KEY` |

The tool reserves the requested whole-cent notional in a local SQLite journal before sending. Limits across all credentials and markets sharing that journal are **$100 per order, $250 per rolling hour, $500 per UTC day and three open or pending orders**. Closing an order frees its slot while its reservation still counts toward time limits. The journal lives in `~/.multi-exchange-quote-dispersion-cli/orders.sqlite`. Keep it private and persistent. Separate machines or home directories do not share limits.

Save the local `receipt` UUID returned by submission. The following command requests a real cancellation when supplied with a matching receipt and credentials.

```sh
npx multi-exchange-quote-dispersion-cli cancel-owned --exchange binance --receipt "$RECEIPT" --live --confirm
```

Only authenticated open receipts are eligible. The journal binds the venue, market and exchange order ID to the original credentials without saving those credentials. Cancellation never accepts a raw exchange order ID as authority. An order may have already filled. A confirmed terminal status closes the receipt. An ambiguous cancellation keeps its slot and can be checked again with the same command. An unconfirmed submission stays pending without a cancellable receipt. Reconcile it directly at the venue before further action. There is no automatic retry or pending-slot expiry.

## Typed ESM and MCP

```ts
import { scan, convergencePlan, watch, type Snapshot } from 'multi-exchange-quote-dispersion-cli'

const options = { symbol: 'BTC/USDT', fixture: true }
const snapshot: Snapshot = await scan(options)
console.log(snapshot.oracle, snapshot.errors)
console.log(convergencePlan(snapshot, { notionalUsd: 100 }).order)
for await (const row of watch({ ...options, count: 2, intervalMs: 100 })) {
  console.log(row.quotes.filter(q => q.outlier))
}
```

Use `analyze(books, settings)` for previously normalized books with millisecond timestamps. Pass `fees: { binance: { maker: 2, taker: 5 } }` in scan or analysis settings for per-venue estimates.

Run `npx multi-exchange-quote-dispersion-cli mcp` as a stdio MCP server. Its read-only tools are `scan` and `convergence_plan`. They accept camelCase arguments such as `symbol`, `fixture`, `exchanges` and, for plans, `notionalUsd`. Neither the MCP tools nor the public ESM exports provide signed execution.

## Development

```sh
npm ci
npm run typecheck
npm run build
npm run lint
npm test
npm run verify:package
```

Offline tests use synthetic data, ephemeral signing material and loopback HTTP. Package verification requires tar and npm registry access. It scans the archive, installs it in an isolated project and checks help, imports and strict TypeScript compilation.

The separate public smoke test refuses to run without explicit opt-in. `RUN_LIVE_TESTS=1 npm run test:live` calls all ten public markets, prints per-venue PASS or FAIL and exits nonzero on any failure. It needs no credentials and never submits orders.

MIT licensed.
