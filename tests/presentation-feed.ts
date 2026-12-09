import assert from "node:assert/strict";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

const home = mkdtempSync(path.join(tmpdir(), "oj-present-"));
process.env.OJ_HOME = home;
const { app } = await import("../server/web.ts");
const { cdsPassword } = await import("../server/presentation-api.ts");
const { db, run } = await import("../server/store.ts");
const worker = new DatabaseSync(path.join(home, "oj.sqlite"));
const server = app.listen(0, "127.0.0.1");
const abort = new AbortController();
let restarted: ChildProcess | undefined;
try {
	await once(server, "listening");
	const address = server.address();
	assert(address && typeof address === "object");
	const origin = "http://127.0.0.1:" + address.port;
	const url = origin + "/icpc/api/contests/1";
	run("INSERT INTO contests VALUES(1,'决赛',unixepoch()-3600)");
	run("INSERT INTO contest_settings(contest,ends_at,freeze_minutes) VALUES(1,unixepoch()+60,10)");
	run("INSERT INTO contest_entries(contest,name) VALUES(1,'Alpha')");
	run("INSERT INTO problems(id,rev,draft) VALUES(1,1,'{}')");
	run("INSERT INTO jobs(id,kind,problem,rev,payload,state) VALUES(1,'verify',1,1,'{}','done')");
	run("INSERT INTO versions VALUES(1,1,1,'{}',1)");
	run("INSERT INTO contest_problems VALUES(1,1,1,0)");
	run(`INSERT INTO jobs(id,kind,problem,rev,payload,state,result,created)
		VALUES(2,'submit',1,1,'{}','done','{"verdict":"AC"}',datetime('now','-5 seconds'))`);
	run("INSERT INTO contest_jobs VALUES(2,1)");

	const directory = path.join(home, "cds");
	execFileSync(process.execPath, ["server/setup-presentations.ts", "1", origin, directory]);
	const xml = readFileSync(path.join(directory, "cdsConfig.xml"), "utf8");
	assert(xml.includes('url="' + url + '"'));
	const credential = /user="([^"]+)" password="([^"]+)"/.exec(xml);
	assert(credential);
	const headers = {
		Authorization: "Basic " + Buffer.from(credential[1] + ":" + credential[2]).toString("base64"),
	};
	assert.equal((await fetch(url)).status, 401);
	assert.equal((await fetch(url.replace(/1$/, "2"), { headers })).status, 404);
	assert.equal((await fetch(url + "/event-feed?since_token=expired", { headers })).status, 400);
	assert.deepEqual(await (await fetch(url + "/judgements", { headers })).json(), []);
	assert.deepEqual(await (await fetch(url + "/judgement-types", { headers })).json(), []);

	const studio = {
		Authorization: "Basic " + Buffer.from("studio-1:" + cdsPassword(1, "studio")).toString("base64"),
	};
	assert.equal((await fetch(url.replace(/1$/, "2") + "/judgements", { headers: studio })).status, 404);
	assert.deepEqual(await (await fetch(url + "/judgements", { headers: studio })).json(), []);
	run("UPDATE contest_settings SET ends_at=unixepoch()-1 WHERE contest=1");
	assert.deepEqual(await (await fetch(url + "/judgements", { headers })).json(), []);
	assert.equal(
		((await (await fetch(url + "/judgements", { headers: studio })).json()) as unknown[]).length,
		1,
	);
	run("UPDATE jobs SET state='queued' WHERE id=2");
	assert.deepEqual(await (await fetch(url + "/judgements", { headers: studio })).json(), []);
	run("UPDATE jobs SET state='done' WHERE id=2");
	run("UPDATE contest_settings SET ends_at=unixepoch()+60 WHERE contest=1");
	async function* events(suffix = "") {
		const response = await fetch(url + "/event-feed" + suffix, {
			headers,
			signal: AbortSignal.any([abort.signal, AbortSignal.timeout(15000)]),
		});
		assert.equal(response.status, 200);
		const reader = response.body!.getReader();
		const decoder = new TextDecoder();
		let buffer = "";
		try {
			for (;;) {
				const { done, value } = await reader.read();
				if (done) throw Error("Event stream ended early");
				buffer += decoder.decode(value, { stream: true });
				const lines = buffer.split("\n");
				buffer = lines.pop()!;
				for (const line of lines) if (line) yield JSON.parse(line);
			}
		} finally {
			await reader.cancel();
		}
	}
	let token = "";
	for await (const event of events()) {
		assert.notEqual(event.type, "judgements");
		if (event.type === "submissions") {
			assert.equal(event.id, "2");
			token = event.token;
			break;
		}
	}
	// Restart between delivery and resume. The worker can commit while the web process is down.
	const closed = once(server, "close");
	server.close();
	server.closeAllConnections();
	await closed;
	worker.exec("UPDATE contest_settings SET ends_at=unixepoch()-1,unfreeze_at=unixepoch() WHERE contest=1");
	const child = spawn(process.execPath, ["server/web.ts"], {
		env: { ...process.env, PORT: String(address.port) },
		stdio: ["ignore", "pipe", "inherit"],
	});
	restarted = child;
	await Promise.race([
		once(child.stdout, "data", { signal: AbortSignal.timeout(10000) }),
		once(child, "exit").then(() => {
			throw Error("Web process exited before startup");
		}),
	]);
	const changes = events("?since_token=" + encodeURIComponent(token));
	let thawed = false;
	let judgement = "";
	for (;;) {
		const { value: event } = await changes.next();
		assert.notEqual(event.type, "submissions");
		if (event.type === "state") thawed = !!event.data.thawed;
		if (event.type === "judgements") {
			assert(thawed);
			assert.equal(event.data.judgement_type_id, "AC");
			judgement = event.id;
			break;
		}
	}
	worker.exec("UPDATE jobs SET state='queued',result=NULL WHERE id=2");
	for (;;) {
		const { value: event } = await changes.next();
		if (event.type === "judgements") {
			assert.equal(event.id, judgement);
			assert.equal(event.data, null);
			break;
		}
	}
	await changes.return();
	console.log("Presentation feed passed: provisioning, access, freeze, resume, thaw and rejudge");
} finally {
	abort.abort();
	if (server.listening) {
		server.closeAllConnections();
		server.close();
	}
	if (restarted && restarted.exitCode === null && restarted.signalCode === null) {
		const exited = once(restarted, "exit");
		restarted.kill();
		await exited;
	}
	worker.close();
	db.close();
	rmSync(home, { recursive: true, force: true });
}
