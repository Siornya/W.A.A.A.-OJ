import { once } from "node:events";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";

export async function site() {
	const home = mkdtempSync(path.join(os.tmpdir(), "waaa-browser-test-"));
	process.env.OJ_HOME = home;
	const { app } = await import("../server/web.ts");
	const { db, passwordHash, run } = await import("../server/store.ts");
	run("INSERT INTO users(name,password,author) VALUES('author',?,1)", passwordHash("test-1234"));
	run("INSERT INTO users(name,password,admin) VALUES('inviter',?,1)", passwordHash("test-1234"));
	const server = app.listen(Number(process.env.OJ_TEST_PORT || 0), "127.0.0.1");
	await once(server, "listening");
	const address = server.address();
	assert(address && typeof address === "object");
	const base = "http://127.0.0.1:" + address.port;
	const worker = spawn(process.execPath, ["server/launch-worker.ts"], {
		env: process.env,
		stdio: "inherit",
	});
	return {
		base,
		async close() {
			worker.kill();
			if (worker.exitCode === null && worker.signalCode === null) await once(worker, "exit");
			server.closeAllConnections();
			await new Promise<void>((resolve) => server.close(() => resolve()));
			db.close();
			rmSync(home, { recursive: true, force: true });
		},
	};
}
if (import.meta.main) {
	const fixture = await site();
	console.log(fixture.base);
	await Promise.race([once(process, "SIGTERM"), once(process, "SIGINT")]);
	await fixture.close();
}
