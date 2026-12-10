import { setTimeout as delay } from "node:timers/promises";
import assert from "node:assert/strict";
import { testSite, testBrowser } from "./fixtures/site.ts";
import { test } from "vite-plus/test";

test("封榜、裁判导出与成绩公布", { tags: ["integration"] }, async () => {
	const {
		baseURL,
		store: { run, passwordHash },
	} = await testSite();
	const { addContestProblems, submitAt } = await import("./fixtures/contest-history.ts");
	const now = Math.floor(Date.now() / 1000);
	const start = now - 120 * 60;
	run("INSERT INTO contests VALUES(1,'程序设计决赛',?)", start);
	run(
		"INSERT INTO contest_settings(contest,ends_at,freeze_minutes,external_open) VALUES(1,?,10,1)",
		now + 1200,
	);
	addContestProblems(1, [1, 2, 3]);
	for (const team of ["Alpha", "Beta"]) run("INSERT INTO contest_entries(contest,name) VALUES(1,?)", team);
	run(
		"INSERT INTO users(id,name,password,admin) VALUES(1,'jury',?,1),(2,'player',?,0)",
		passwordHash("jury-pass"),
		passwordHash("player-pass"),
	);
	run("INSERT INTO contest_roster VALUES(1,2,2)");
	submitAt(1, 1, start + 20 * 60, "AC");
	submitAt(2, 1, start + 30 * 60, "AC");
	submitAt(2, 2, start + 35 * 60, "WA");
	const browser = await testBrowser();
	const contestant = await browser.newPage({ baseURL, reducedMotion: "reduce" });
	await contestant.clock.install();
	await contestant.goto("/contests/1#standings");
	await contestant.getByRole("heading", { name: "榜单", exact: true }).waitFor();
	assert.equal(await contestant.locator('a[href="/contests/1/screen"]').count(), 0);
	const judge = await browser.newPage({ baseURL, reducedMotion: "reduce" });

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
	submitAt(2, 2, start + 115 * 60, "AC");
	submitAt(2, 3, start + 116 * 60, "WA");
	const pending = submitAt(1, 3, start + 117 * 60);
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
		submitAt(entry, 1, start + 115 * 60, verdict, user);
	}
	const profile = async () => (await (await contestant.request.get("/api/profile")).json()).data;
	await contestant.goto("/contests/2#standings");
	await contestant.getByText("已封榜，等待公布最终成绩。").waitFor();
	const frozenProfile = await profile();
	assert.equal(frozenProfile.rating, 1500);
	assert.equal(frozenProfile.contests.find((c: { id: number }) => c.id === 2).place, null);
	run("UPDATE contest_settings SET unfreeze_at=unixepoch()+1 WHERE contest=2");
	await delay(1100);
	await contestant.clock.fastForward(15000);
	await contestant.getByText("已封榜，等待公布最终成绩。").waitFor({ state: "hidden" });
	const publishedProfile = await profile();
	assert.equal(publishedProfile.rating, 1516);
	assert.equal(publishedProfile.contests.find((c: { id: number }) => c.id === 2).place, 1);
});
