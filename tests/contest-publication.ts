// Check what contestants and the jury can see before and after publishing.
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { chromium } from "playwright";

const home = mkdtempSync(path.join(tmpdir(), "oj-contest-publication-"));
process.env.OJ_HOME = home;
const { app } = await import("../server/web.ts");
const { run, db, passwordHash } = await import("../server/store.ts");
const now = Math.floor(Date.now() / 1000);
const start = now - 120 * 60;
run("INSERT INTO contests VALUES(1,'程序设计决赛',?)", start);
run(
	"INSERT INTO contest_settings(contest,ends_at,freeze_minutes,external_open) VALUES(1,?,10,1)",
	now + 1200,
);
for (const id of [1, 2, 3]) {
	run("INSERT INTO problems(id,rev,draft) VALUES(?,1,'{}')", id);
	const report = run(
		"INSERT INTO jobs(kind,problem,rev,payload,state) VALUES('verify',?,1,'{}','done')",
		id,
	);
	run("INSERT INTO versions VALUES(?,?,1,'{}',?)", id, id, report.lastInsertRowid);
	run("INSERT INTO contest_problems VALUES(1,?,?,?)", id, id, id - 1);
}
for (const team of ["Alpha", "Beta"]) run("INSERT INTO contest_entries(contest,name) VALUES(1,?)", team);
run(
	"INSERT INTO users(id,name,password,admin) VALUES(1,'jury',?,1),(2,'player',?,0)",
	passwordHash("jury-pass"),
	passwordHash("player-pass"),
);
run("INSERT INTO contest_roster VALUES(1,2,2)");
function submit(entry: number, problem: number, minute: number, verdict?: string) {
	const job = run(
		"INSERT INTO jobs(kind,problem,rev,payload,state,result,created) VALUES('submit',?,1,'{}',?,?,datetime(?,'unixepoch'))",
		problem,
		verdict ? "done" : "queued",
		verdict ? JSON.stringify({ verdict }) : null,
		start + minute * 60,
	).lastInsertRowid;
	run("INSERT INTO contest_jobs VALUES(?,?)", job, entry);
	return job;
}
submit(1, 1, 20, "AC");
submit(2, 1, 30, "AC");
submit(2, 2, 35, "WA");
const server = app.listen(0, "127.0.0.1");
await once(server, "listening");
const addr = server.address();
assert(addr && typeof addr === "object");
const baseURL = "http://127.0.0.1:" + addr.port;
const browser = await chromium.launch();
try {
	const context = await browser.newContext({ baseURL, reducedMotion: "reduce" });
	const contestant = await context.newPage();
	await contestant.clock.install();
	await contestant.goto("/contests/1#standings");
	await contestant.getByRole("heading", { name: "榜单", exact: true }).waitFor();
	assert.equal(await contestant.locator('a[href="/contests/1/screen"]').count(), 0);
	const jury = await browser.newContext({ baseURL, reducedMotion: "reduce" });
	const judge = await jury.newPage();

	async function login(page: typeof judge, name: string) {
		const token = (await (await page.request.get("/api/account/login")).json()).token;
		const login = await page.request.post("/api/account/login", {
			form: { name, password: name + "-pass", token },
			maxRedirects: 0,
		});
		assert.equal(login.status(), 303);
	}
	await login(judge, "jury");
	assert.equal((await judge.request.get("/api/contests/1/screen")).status(), 404);
	await login(contestant, "player");
	run("UPDATE contest_settings SET ends_at=? WHERE contest=1", now + 60);
	submit(2, 2, 115, "AC");
	submit(2, 3, 116, "WA");
	const pending = submit(1, 3, 117);
	const feedPath = "/api/contests/1/event-feed.ndjson";
	assert.equal((await judge.request.get(feedPath)).status(), 409);
	assert.equal((await contestant.request.get(feedPath)).status(), 403);
	await contestant.goto("/contests/1");
	await contestant.getByText(/排名 \? · 通过 2 题 · 罚时 165 分钟/).waitFor();
	const juryBoard = (await (await judge.request.get("/api/contests/1")).json()).data;
	assert.equal(juryBoard.standings[0].name, "Beta");
	assert.equal(juryBoard.standings[0].penalty, 165);
	run("UPDATE contest_settings SET ends_at=? WHERE contest=1", now);
	assert.equal((await judge.request.get(feedPath)).status(), 409);
	run("UPDATE jobs SET state='done',result=? WHERE id=?", JSON.stringify({ verdict: "CE" }), pending);
	const playerToken = (await (await contestant.request.get("/api/contests/1")).json()).token;
	assert.equal(
		(
			await contestant.request.post("/api/contests/1/unfreeze", { form: { token: playerToken } })
		).status(),
		403,
	);
	const feedResponse = await judge.request.get(feedPath);
	assert.equal(feedResponse.status(), 200);
	const feed = (await feedResponse.text())
		.trim()
		.split("\n")
		.map((line) => JSON.parse(line));
	assert.equal(feed.filter((event) => event.type === "submissions").length, 6);
	assert.equal(
		feed.filter((event) => event.type === "judgements" && event.data.judgement_type_id === "AC").length,
		3,
	);
	assert.equal(feed.at(-1).data.thawed, null);
	await contestant.goto("/contests/1#standings");
	const heldRow = contestant.getByRole("row", { name: /Beta/ });
	assert.deepEqual((await heldRow.getByRole("cell").allTextContents()).slice(0, 3), ["2", "1", "30"]);

	await judge.goto("/contests/1#standings");
	await judge.getByRole("button", { name: "立即解封并公布最终榜" }).click();
	await judge.waitForURL("**/contests/1#standings");
	await contestant.reload();
	const ordinary = contestant.getByRole("row", { name: /Beta/ });
	assert.deepEqual((await ordinary.getByRole("cell").allTextContents()).slice(0, 3), ["1", "2", "165"]);
	// A scheduled thaw uses the same public visibility rule for standings, profile places and ratings.
	run("INSERT INTO contests VALUES(2,'定时公布',?)", start);
	run(
		"INSERT INTO contest_settings(contest,ends_at,freeze_minutes,external_open,unfreeze_at) VALUES(2,?,10,1,unixepoch()+60)",
		now,
	);
	run("INSERT INTO rated_contests(contest) VALUES(2)");
	run("INSERT INTO contest_problems VALUES(2,1,1,0)");
	for (const [entry, user, name, verdict] of [
		[51, 1, "Alpha", "WA"],
		[52, 2, "Beta", "AC"],
	] as const) {
		run("INSERT INTO contest_entries(id,contest,name) VALUES(?,2,?)", entry, name);
		run("INSERT INTO contest_roster VALUES(2,?,?)", entry, user);
		const job = run(
			"INSERT INTO jobs(kind,problem,user,rev,payload,state,result,created) VALUES('submit',1,?,1,'{}','done',?,datetime(?,'unixepoch'))",
			user,
			JSON.stringify({ verdict }),
			start + 115 * 60,
		);
		run("INSERT INTO contest_jobs VALUES(?,?)", job.lastInsertRowid, entry);
	}
	const profile = async () => (await (await contestant.request.get("/api/profile")).json()).data;
	await contestant.goto("/contests/2#standings");
	await contestant.getByText("已封榜，等待公布最终成绩。").waitFor();
	assert.equal((await profile()).rating, 1500);
	assert.equal((await profile()).contests.find((c: { id: number }) => c.id === 2).place, null);
	run("UPDATE contest_settings SET unfreeze_at=unixepoch()+1 WHERE contest=2");
	await delay(1100);
	await contestant.clock.fastForward(15000);
	await contestant.getByText("已封榜，等待公布最终成绩。").waitFor({ state: "hidden" });
	assert.equal((await profile()).rating, 1516);
	assert.equal((await profile()).contests.find((c: { id: number }) => c.id === 2).place, 1);
	run("UPDATE contest_settings SET external_open=0 WHERE contest=1");
	const guest = await browser.newPage({ baseURL });
	assert.equal((await guest.request.get("/api/contests/1")).status(), 404);
	console.log("PASS 选手与裁判榜、裁判导出、手动及定时解封、个人名次和 Rating");
} finally {
	await browser.close();
	server.closeAllConnections();
	await new Promise<void>((resolve) => server.close(() => resolve()));
	db.close();
	rmSync(home, { recursive: true, force: true });
}
