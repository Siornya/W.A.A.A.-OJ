import { setTimeout as delay } from "node:timers/promises";
// v0.6 A1, A3–A5. Requires Linux, isolate and an installed OJ toolchain.
import assert from "node:assert/strict";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, mkdirSync, statSync, writeFileSync, rmSync, renameSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { request, type APIRequestContext } from "playwright";
import { test, vi } from "vite-plus/test";

test("中断恢复与冷备份重放", { tags: ["judge"] }, async () => {
	const judge = path.resolve(process.env.OJ_JUDGE || "judge/build/catsilicide");
	const temp = mkdtempSync(path.join(os.tmpdir(), "waaa-recovery-"));
	let home = path.join(temp, "site");
	vi.stubEnv("OJ_HOME", home);
	const { db, run, one, blank, passwordHash } = await import("../server/store.ts");
	let web: ChildProcess | undefined;
	let activeWorker: ChildProcess | undefined;
	let baseURL = "";
	const sessions: APIRequestContext[] = [];
	async function start() {
		web = spawn(
			process.execPath,
			[
				"--input-type=module",
				"-e",
				`
		import {app} from "./server/web.ts";
		const server=app.listen(0,"127.0.0.1",()=>process.send(server.address().port));
		process.on("disconnect",()=>server.close(()=>process.exit()));
	`,
			],
			{ env: { ...process.env, OJ_HOME: home }, stdio: ["ignore", "inherit", "inherit", "ipc"] },
		);
		const [port] = await once(web, "message", { signal: AbortSignal.timeout(10000) });
		baseURL = "http://127.0.0.1:" + port + "/api/";
	}
	async function stop(child?: ChildProcess) {
		if (!child || child.exitCode !== null || child.signalCode !== null) return;
		const exited = once(child, "exit");
		child.kill("SIGTERM");
		await exited;
	}
	async function session() {
		const http = await request.newContext({ baseURL });
		sessions.push(http);
		async function get(url: string) {
			const r = await http.get(url);
			assert.equal(r.status(), 200, url + " " + (await r.text()).slice(0, 150));
			return (await r.json()).data;
		}
		async function post(url: string, fields: Record<string, string | number>, status = 303) {
			const token = (await (await http.get("account/login")).json()).token;
			const r = await http.post(url, { form: { ...fields, token }, maxRedirects: 0 });
			assert.equal(r.status(), status, url + " " + (await r.text()));
			return r.headers().location;
		}
		return { post, get };
	}
	function work() {
		execFileSync(judge, ["worker-once", home], { timeout: 90000 });
	}
	const square = '#include <stdio.h>\nint main(){int n; if(scanf("%d",&n)==1) printf("%d\\n",n*n);}';
	const password = "local-test-only";
	try {
		run("INSERT INTO users(name,password,admin) VALUES('admin',?,1)", passwordHash(password));
		for (const id of [1, 2]) {
			const ref = id + "/" + "a".repeat(32);
			const ans = id + "/" + "b".repeat(32);
			mkdirSync(path.join(home, "points", String(id)), { recursive: true });
			writeFileSync(path.join(home, "points", ref), "7\n");
			writeFileSync(path.join(home, "points", ans), "49\n");
			run("INSERT INTO point_files VALUES(?),(?)", ref, ans);
			const data = JSON.stringify({
				...blank(),
				zh: { title: "平方 " + id, body: "输出输入整数的平方" },
				authorToolchain: "waaa-author-1",
				cases: { "1": { source: "upload", inFile: ref, outFile: ans } },
			});
			run("INSERT INTO problems(id,owner,rev,draft) VALUES(?,1,1,?)", id, data);
			const report = run(
				"INSERT INTO jobs(kind,problem,user,rev,payload,state,verified) VALUES('verify',?,1,1,?,'done',?)",
				id,
				data,
				data,
			).lastInsertRowid;
			run("INSERT INTO versions(id,problem,rev,data,report) VALUES(?,?,1,?,?)", id, id, data, report);
			run("UPDATE problems SET published=? WHERE id=?", id, id);
		}
		await start();
		const admin = await session();
		await admin.post("account/login", { name: "admin", password });
		const invite = (await admin.get("options")).invite;
		const members = [];
		for (const name of ["alpha", "beta", "gamma"]) {
			const client = await session();
			if (!members.length) {
				await client.post("account/register", { name, password, invite: "unused-invalid-code" }, 400);
				assert.equal(one("SELECT id FROM users WHERE name=?", name), undefined);
			}
			await client.post("account/register", { name, password, invite });
			assert.equal(one("SELECT admin FROM users WHERE name=?", name)?.admin, 0);
			assert.equal(one("SELECT author FROM users WHERE name=?", name)?.author, 0);
			members.push(client);
		}
		const [a, b] = members;
		await admin.post("lists", { title: "全站练习", problems: "1000 1001" });
		const list = () => a.get("lists/1");
		assert.deepEqual(
			(await list()).problems.map((p: { solved: number }) => p.solved),
			[0, 0],
		);
		await a.post("teams", { action: "create", name: "Triple" });
		for (const [index, name] of ["beta", "gamma"].entries()) {
			await a.post("teams/1", { action: "invite", name });
			await members[index + 1].post("teams/1", { action: "accept" });
		}
		const now = Math.floor(Date.now() / 1000),
			startAt = now - 3600;
		await admin.post("contests", {
			name: "两题三人赛",
			starts: now + 3600,
			ends: now + 7200,
			freeze: 0,
			externalOpen: "0",
			problems: "1000 1001",
		});
		await a.post("contests/1/register", { team: 1 });
		run("UPDATE contests SET starts_at=? WHERE id=1", startAt);
		const jobs = [];
		for (const [i, minute] of [10, 25, 30].entries()) {
			const job = (
				await members[i].post("p/1000?contest=1", {
					version: 1,
					language: "c",
					code: i ? square : '#include <unistd.h>\nint main(){write(1,"0",1); sleep(1);}',
				})
			).slice(1);
			const id: number = (await members[i].get(job)).j.id;
			run("UPDATE jobs SET created=datetime(?,'unixepoch') WHERE id=?", startAt + 60 * minute, id);
			assert.equal((await members[i].get(job)).j.state, "queued");
			if (i === 0) {
				activeWorker = spawn(judge, ["worker", home], { stdio: "inherit" });
				const deadline = Date.now() + 60000;
				while (true) {
					const attempt = one("SELECT directory FROM judge_materials WHERE job=?", id);
					if (attempt) {
						const output = path.join(
							home,
							"artifacts",
							String(attempt.directory),
							"case-0/run/stdout",
						);
						if (statSync(output, { throwIfNoEntry: false })?.size) break;
					}
					assert.ok(Date.now() < deadline, "contestant program did not start");
					await delay(5);
				}
				const exited = once(activeWorker, "exit");
				activeWorker.kill("SIGKILL");
				await exited;
				assert.equal(one("SELECT state FROM jobs WHERE id=?", id)?.state, "running");
			}
			work();
			assert.equal((await members[i].get(job)).r.verdict, i ? "AC" : "WA");
			if (i === 0) {
				assert.equal(
					one(
						"SELECT count(*) n FROM judgements WHERE submission_id=? AND current=0 AND json_extract(result,'$.verdict')='JE'",
						id,
					)?.n,
					1,
				);
				assert.equal(
					one("SELECT count(*) n FROM judgements WHERE submission_id=? AND current=1", id)?.n,
					1,
				);
			}
			jobs.push(job);
		}
		const board = async () => (await a.get("contests/1")).standings;
		const rows = await board();
		assert.equal(rows.length, 1);
		assert.deepEqual([rows[0].name, rows[0].solved, rows[0].penalty], ["Triple", 1, 45]);
		await admin.post(jobs[1] + "/rejudge", {});
		assert.equal((await board())[0].penalty, 50);
		work();
		assert.deepEqual(await board(), rows);
		run("UPDATE contest_settings SET ends_at=? WHERE contest=1", now - 60);
		const practice = (await a.post("p/1001", { version: 2, language: "c", code: square })).slice(1);
		work();
		assert.equal((await a.get(practice)).r.verdict, "AC");
		assert.deepEqual(
			(await list()).problems.map((p: { solved: number }) => p.solved),
			[0, 1],
		);
		assert.equal((await b.get("lists/1")).problems[1].solved, 0);
		assert.deepEqual(await board(), rows);

		await stop(web);
		db.close();
		const archive = path.join(temp, "backup.tar");
		execFileSync("tar", ["-cf", archive, "-C", home, "."]);
		renameSync(home, path.join(temp, "offline-source"));
		home = path.join(temp, "restored");
		mkdirSync(home);
		execFileSync("tar", ["-xf", archive, "-C", home]);
		await start();
		const restored = await session();
		await restored.post("account/login", { name: "alpha", password });
		assert.equal((await restored.get("p/1001")).t.title, "平方 2");
		assert.deepEqual((await restored.get("contests/1")).standings, rows);
		assert.deepEqual(
			(await restored.get("lists/1")).problems.map((p: { solved: number }) => p.solved),
			[0, 1],
		);
		for (const [i, job] of jobs.entries())
			assert.equal((await restored.get(job)).r.verdict, i ? "AC" : "WA");
		const resubmitted = (
			await restored.post("p/1001", { version: 2, language: "c", code: square })
		).slice(1);
		work();
		assert.equal((await restored.get(resubmitted)).r.verdict, "AC");
		assert.deepEqual((await restored.get("contests/1")).standings, rows);
	} finally {
		await stop(activeWorker);
		await stop(web);
		for (const http of sessions) await http.dispose();
		if (db.isOpen) db.close();
		rmSync(temp, { recursive: true, force: true });
	}
});
