import { clients, type Credentials } from "./clients.js";
import type { Exchange } from "./domain.js";
import type { OrderTemplate } from "./plan.js";

function receipt(id: unknown, filled = false) {
	if (typeof id === "number" && Number.isSafeInteger(id) && id > 0)
		id = String(id);
	if (
		typeof id !== "string" ||
		!/^[-A-Za-z0-9_]{1,128}$/.test(id) ||
		id === "0"
	)
		throw new Error("Missing order receipt");
	return { orderId: id, filled };
}
export async function submit(
	order: OrderTemplate,
	auth: Credentials,
	baseUrl?: string,
) {
	const sdk = clients(auth, baseUrl);
	// Several clients add fields to their input before signing.
	const request = structuredClone(order);
	switch (request.exchange) {
		case "gateio": {
			const r = await sdk.gateio().submitSpotOrder(request.payload);
			return receipt(r.id, r.status === "closed");
		}
		case "kucoin": {
			const r = await sdk.kucoin().submitHFOrder(request.payload);
			return receipt(r.code === "200000" && r.data.orderId);
		}
		case "coinbase": {
			const r = await sdk.coinbase().submitOrder(request.payload);
			return receipt(r.success && r.success_response?.order_id);
		}
		case "hyperliquid": {
			const r = await sdk.hyperliquid().submitOrder(request.payload);
			if (r.status === "ok") {
				const status = r.response.data.statuses[0];
				if ("resting" in status) return receipt(status.resting.oid);
				if ("filled" in status) return receipt(status.filled.oid, true);
			}
			throw new Error("Unconfirmed order");
		}
		case "kraken": {
			const r = await sdk.kraken().submitOrder(request.payload);
			return receipt(!r.error.length && r.result.txid[0]);
		}
		case "htx": {
			const r = await sdk.htx().submitOrder(request.payload);
			return receipt(r.status === "ok" && r.data);
		}
		case "binance": {
			const r = await sdk.binance().submitNewOrder(request.payload);
			return receipt(r.orderId, r.status === "FILLED");
		}
		case "bybit": {
			const r = await sdk.bybit().submitOrder(request.payload);
			return receipt(r.retCode === 0 && r.result.orderId);
		}
		case "okx": {
			const [r] = await sdk.okx().submitOrder(request.payload);
			return receipt(r.sCode === "0" && r.ordId);
		}
		case "bitget": {
			const r = await sdk.bitget().spotSubmitOrder(request.payload);
			return receipt(r.code === "00000" && r.data.orderId);
		}
	}
}

export interface Owned {
	exchange: Exchange;
	market: string;
	spotAsset?: number;
	orderId: string;
}
export async function cancel(
	owned: Owned,
	auth: Credentials,
	baseUrl?: string,
): Promise<boolean> {
	const { orderId, market: symbol, exchange, spotAsset } = owned;
	const sdk = clients(auth, baseUrl);
	switch (exchange) {
		case "gateio": {
			const r = await sdk
				.gateio()
				.cancelSpotOrder({ order_id: orderId, currency_pair: symbol });
			return r.id === orderId && r.status === "cancelled";
		}
		case "kucoin": {
			const r = await sdk.kucoin().cancelHFOrder({ orderId, symbol });
			return r.code === "200000" && r.data.orderId === orderId;
		}
		case "coinbase": {
			const r = await sdk.coinbase().cancelOrders({ order_ids: [orderId] });
			return r.results[0].success && r.results[0].order_id === orderId;
		}
		case "hyperliquid": {
			if (
				!spotAsset ||
				spotAsset < 10000 ||
				!Number.isSafeInteger(Number(orderId))
			)
				return false;
			const r = await sdk
				.hyperliquid()
				.cancelOrders({ cancels: [{ a: spotAsset, o: Number(orderId) }] });
			return r.status === "ok" && r.response.data.statuses[0] === "success";
		}
		case "kraken": {
			const r = await sdk.kraken().cancelOrder({ txid: orderId });
			return !r.error.length && r.result.count === 1 && !r.result.pending;
		}
		case "htx": {
			const r = await sdk.htx().cancelOrderById({ orderId, symbol });
			return r.status === "ok" && r.data === orderId;
		}
		case "binance": {
			const r = await sdk.binance().cancelOrder({ symbol, orderId });
			return String(r.orderId) === orderId && r.status === "CANCELED";
		}
		case "bybit": {
			const r = await sdk
				.bybit()
				.cancelOrder({ category: "spot", symbol, orderId });
			return r.retCode === 0 && r.result.orderId === orderId;
		}
		case "okx": {
			const [r] = await sdk
				.okx()
				.cancelOrder({ instId: symbol, ordId: orderId });
			return r.sCode === "0" && r.ordId === orderId;
		}
		case "bitget": {
			const r = await sdk.bitget().spotCancelOrder({ symbol, orderId });
			return r.code === "00000" && r.data.orderId === orderId;
		}
	}
}

// For asynchronous cancel APIs, the initial response only accepts the request.
// Require an independent terminal status before releasing the journal slot.
export async function confirmedClosed(
	owned: Owned,
	auth: Credentials,
	accepted: boolean,
	baseUrl?: string,
): Promise<boolean> {
	const { orderId, market: symbol, exchange } = owned;
	const sdk = clients(auth, baseUrl);
	switch (exchange) {
		case "kucoin": {
			const r = await sdk
				.kucoin()
				.getHFOrderDetailsByOrderId({ orderId, symbol });
			return (
				r.code === "200000" && r.data.id === orderId && r.data.active === false
			);
		}
		case "coinbase": {
			const { order } = await sdk.coinbase().getOrder({ order_id: orderId });
			return (
				order.order_id === orderId &&
				["CANCELLED", "FILLED", "EXPIRED"].includes(order.status)
			);
		}
		case "htx": {
			const r = await sdk.htx().getOrder({ orderId });
			return (
				r.status === "ok" &&
				String(r.data.id) === orderId &&
				["canceled", "partial-canceled", "filled"].includes(r.data.state)
			);
		}
		case "bybit": {
			const r = await sdk
				.bybit()
				.getHistoricOrders({ category: "spot", symbol, orderId });
			return (
				r.retCode === 0 &&
				r.result.list.some(
					(o) =>
						o.orderId === orderId &&
						["Cancelled", "Filled", "PartiallyFilledCanceled"].includes(
							o.orderStatus,
						),
				)
			);
		}
		case "okx": {
			const [r] = await sdk
				.okx()
				.getOrderDetails({ instId: symbol, ordId: orderId });
			return r.ordId === orderId && ["canceled", "filled"].includes(r.state);
		}
		case "bitget": {
			const r = await sdk.bitget().getSpotOrder({ orderId });
			return (
				r.code === "00000" &&
				r.data.some(
					(o) =>
						o.orderId === orderId && ["cancelled", "filled"].includes(o.status),
				)
			);
		}
		case "gateio": {
			if (accepted) return true;
			const r = await sdk
				.gateio()
				.getSpotOrder({ order_id: orderId, currency_pair: symbol });
			return (
				r.id === orderId && (r.status === "closed" || r.status === "cancelled")
			);
		}
		case "binance": {
			if (accepted) return true;
			const r = await sdk.binance().getOrder({ symbol, orderId });
			return (
				String(r.orderId) === orderId &&
				["CANCELED", "EXPIRED", "FILLED"].includes(r.status)
			);
		}
		case "kraken": {
			if (accepted) return true;
			const r = await sdk.kraken().getOrders({ txid: orderId });
			return (
				!r.error.length &&
				["canceled", "closed", "expired"].includes(r.result[orderId].status)
			);
		}
		case "hyperliquid": {
			if (accepted) return true;
			const r = await sdk.hyperliquid().getOrderStatus({ oid: orderId });
			return (
				r.status === "order" &&
				String(r.order.order.oid) === orderId &&
				["canceled", "filled"].includes(r.order.status)
			);
		}
	}
}
