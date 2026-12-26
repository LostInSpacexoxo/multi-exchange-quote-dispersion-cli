import { SpotClient as Htx } from "@siebly/htx-api";
import { RestClient as Hyperliquid } from "@siebly/hyperliquid-api";
import { SpotClient as Kraken } from "@siebly/kraken-api";
import { MainClient as Binance } from "binance";
import {
	RestClientV2 as Bitget,
	RestClientV3 as BitgetPublic,
} from "bitget-api";
import { RestClientV5 as Bybit } from "bybit-api";
import { CBAdvancedTradeClient as Coinbase } from "coinbase-api";
import { RestClient as Gate } from "gateio-api";
import { SpotClient as Kucoin } from "kucoin-api";
import { RestClient as Okx } from "okx-api";

export interface Credentials {
	key?: string;
	secret: string;
	passphrase?: string;
	account?: string;
}

// Internal transport seam for loopback integration tests. Never read a URL from CLI or environment.
export function clients(auth?: Credentials, baseUrl?: string) {
	if (baseUrl && !/^http:\/\/127\.0\.0\.1:\d+$/.test(baseUrl))
		throw new Error("Loopback only");
	const network = {
		timeout: auth ? 10000 : 4000,
		maxRedirects: 0,
		proxy: false as const,
	};
	const common = {
		...(baseUrl ? { baseUrl } : {}),
		...(auth ? { apiKey: auth.key, apiSecret: auth.secret } : {}),
	};
	return {
		gateio: () => new Gate(common, network),
		kucoin: () =>
			new Kucoin({ ...common, apiPassphrase: auth?.passphrase }, network),
		coinbase: () =>
			new Coinbase(
				{
					baseUrl,
					cdpApiKey: auth
						? { name: auth.key ?? "", privateKey: auth.secret }
						: undefined,
				},
				network,
			),
		hyperliquid: () =>
			new Hyperliquid({ baseUrl, privateKey: auth?.secret }, network),
		kraken: () => new Kraken(common, network),
		htx: () => new Htx(common, network),
		binance: () =>
			new Binance(
				{ baseUrl, api_key: auth?.key, api_secret: auth?.secret },
				network,
			),
		bybit: () =>
			new Bybit({ baseUrl, key: auth?.key, secret: auth?.secret }, network),
		okx: () => new Okx({ ...common, apiPass: auth?.passphrase }, network),
		bitgetPublic: () => new BitgetPublic(common, network),
		bitget: () => new Bitget({ ...common, apiPass: auth?.passphrase }, network),
	};
}
