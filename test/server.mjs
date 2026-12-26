import { createServer } from "node:http";
import { Socket } from "node:net";
import { once } from "node:events";
import assert from "node:assert/strict";

export async function loopback(t, respond) {
	const connect = Socket.prototype.connect;
	t.mock.method(Socket.prototype, "connect", function (...args) {
		const options = Array.isArray(args[0]) ? args[0][0] : args[0];
		assert.equal(options.host, "127.0.0.1");
		return connect.apply(this, args);
	});
	const requests = [];
	const server = createServer(async (req, res) => {
		let raw = "";
		for await (const chunk of req) raw += chunk;
		const url = new URL(req.url, "http://127.0.0.1");
		const request = {
			url,
			headers: req.headers,
			method: req.method,
			body: raw.startsWith("{")
				? JSON.parse(raw)
				: Object.fromEntries(new URLSearchParams(raw)),
		};
		requests.push(request);
		const result = respond(request);
		res.writeHead(result === undefined ? 404 : 200, {
			"content-type": "application/json",
		});
		res.end(JSON.stringify(result ?? {}));
	});
	server.listen(0, "127.0.0.1");
	await once(server, "listening");
	t.after(() => {
		server.close();
		server.closeAllConnections();
	});
	return { baseUrl: "http://127.0.0.1:" + server.address().port, requests };
}
