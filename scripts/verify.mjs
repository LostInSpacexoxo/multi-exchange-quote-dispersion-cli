import { execFileSync } from "node:child_process";
import {
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
	mkdirSync,
	readdirSync,
	lstatSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import assert from "node:assert/strict";

const root = mkdtempSync(join(tmpdir(), "dispersion-consumer-"));
const pkg = JSON.parse(readFileSync("package.json", "utf8"));
const env = { ...process.env, npm_config_cache: join(root, "cache") };
function run(cmd, args, cwd = root) {
	return execFileSync(cmd, args, {
		cwd,
		env,
		encoding: "utf8",
		maxBuffer: 8 * 1024 * 1024,
	});
}
const forbidden = [
	/\/(workspace|home|Users|root|tmp|private|var\/folders)(?:\/|\b)|[a-z]:[\\/](Users|workspace)[\\/]/i,
	/-----BEGIN [A-Z ]*PRIVATE KEY-----|\b(?:gh[pousr]_|github_pat_|npm_|sk-(?:proj-)?|AKIA|ASIA|xox[baprs]-)[a-z0-9_-]{16,}/i,
	/(?:api[_-]?(?:secret|key)|private[_-]?key|password|passphrase|token|secret)\s*["']?\s*[:=]\s*['"][^'"\s]{6,}['"]/i,
	/(?:bearer\s+[\w.-]{20,}|:\/\/[^/\s:]+:[^/\s@]+@|\b(?:0x)?[a-f0-9]{64}\b)/i,
	/(?:^|\/)(?:\.env(?:\.|$)|\.npmrc|\.git\/)|\.(?:pem|p12|pfx|sqlite)$/im,
];
try {
	const packed = run(
		"npm",
		["pack", "--silent", "--pack-destination", root],
		process.cwd(),
	)
		.trim()
		.split("\n")
		.at(-1);
	assert.equal(packed, `${pkg.name}-${pkg.version}.tgz`);
	const archive = join(root, packed);
	const unpack = join(root, "unpack");
	mkdirSync(unpack);
	run("tar", ["-xzf", archive, "-C", unpack]);
	const files = readdirSync(unpack, { recursive: true });
	let count = 0;
	for (const file of files) {
		const path = join(unpack, file);
		const stat = lstatSync(path);
		if (stat.isDirectory()) continue;
		assert.ok(stat.isFile(), `Unexpected archive entry: ${file}`);
		const content = readFileSync(path, "utf8");
		for (const pattern of forbidden)
			assert.ok(
				!pattern.test(`${file}\n${content}`),
				`Sensitive content or path in ${file}`,
			);
		count++;
	}
	for (const name of [
		"README.md",
		"LICENSE",
		"dist/index.js",
		"dist/index.d.ts",
		"dist/cli.js",
	])
		assert.ok(files.includes(`package/${name}`));
	console.log(`Scanned all ${count} packed files`);
	writeFileSync(
		join(root, "package.json"),
		JSON.stringify({
			name: "isolated-consumer",
			private: true,
			type: "module",
		}),
	);
	run("npm", [
		"install",
		"--no-fund",
		"--no-audit",
		"--ignore-scripts",
		archive,
	]);
	const help = run(join(root, "node_modules", ".bin", pkg.name), ["--help"]);
	for (const command of [
		"scan",
		"watch",
		"convergence-plan",
		"cancel-owned",
		"mcp",
	])
		assert.ok(help.includes(command));
	const consumer = `import {scan, watch, convergencePlan, analyze, exchanges} from '${pkg.name}'
const options={symbol:'BTC/USDT',fixture:true}
const snapshot=await scan(options)
const plan=convergencePlan(snapshot,{notionalUsd:100})
if(exchanges.length!==10||snapshot.quotes.length!==10||!plan.dryRun||!analyze(snapshot.quotes).oracle) throw Error()
for await (const row of watch({...options,count:1})) if (!row.oracle) throw Error()
`;
	writeFileSync(join(root, "consumer.mjs"), consumer);
	run(process.execPath, ["consumer.mjs"]);
	writeFileSync(
		join(root, "consumer.mts"),
		consumer +
			`
import type {Snapshot,Exchange,Plan} from '${pkg.name}'
const typed:Snapshot=snapshot
const venue:Exchange=plan.exchange
const order:Plan=plan
if(order.order.exchange==='binance') { const qty:string=order.order.payload.quantity }
`,
	);
	run(process.execPath, [
		resolve("node_modules/typescript/bin/tsc"),
		"--strict",
		"--noEmit",
		"--module",
		"NodeNext",
		"--target",
		"ES2023",
		"consumer.mts",
	]);
	console.log(
		"Isolated install, CLI help, ESM runtime and strict TypeScript consumer passed",
	);
} finally {
	rmSync(root, { recursive: true, force: true });
}
