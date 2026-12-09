import assert from "node:assert/strict";
import { assertStatus, type ExpectedStatus } from "./http-status.ts";
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { request, type APIRequestContext } from "playwright";

process.env.OJ_HOME = mkdtempSync(path.join(os.tmpdir(), "waaa-contests-"));
const { app } = await import("../server/web.ts");
const { db, one, run, all, passwordHash, blank } = await import("../server/store.ts");
const server = app.listen(0, "127.0.0.1");
await once(server, "listening");
const addr = server.address();
assert(addr && typeof addr === "object");
const baseURL = "http://127.0.0.1:" + addr.port + "/api/";
const sessions: APIRequestContext[] = [];
function finishJob(id: number, expected: string) {
	execFileSync(
		process.env.OJ_JUDGE || path.resolve("judge/build/catsilicide"),
		["worker-once", process.env.OJ_HOME!],
		{ timeout: 90000 },
	);
	assert.equal(
		one("SELECT json_extract(result,'$.verdict') AS verdict FROM jobs WHERE id=?", id)?.verdict,
		expected,
	);
}
async function client(name?: string) {
	const http = await request.newContext({ baseURL });
	sessions.push(http);
	const token = async () => (await (await http.get("")).json()).token as string;
	let csrf = await token();
	async function post(url: string, form: Record<string, string | number>, status: ExpectedStatus = 303) {
		const r = await http.post(url, { form: { ...form, token: csrf }, maxRedirects: 0 });
		assertStatus(r.status(), status, url + " " + (await r.text()));
		return r.headers().location;
	}
	if (name) {
		await post("account/login", { name, password: "test-1234" });
		csrf = await token();
	}
	async function get(url: string, status: ExpectedStatus = 200) {
		const r = await http.get(url);
		assertStatus(r.status(), status, url + " " + (await r.text()));
		return status === 200 ? (await r.json()).data : undefined;
	}
	return { post, get, http, csrf };
}
try {
	const hash = passwordHash("test-1234");
	for (const [i, name] of ["admin", "author", "captain", "member", "solo"].entries())
		run(
			"INSERT INTO users(id,name,password,admin,author) VALUES(?,?,?,?,?)",
			i + 1,
			name,
			hash,
			Number(i === 0),
			Number(i === 1),
		);
	for (const id of [1, 2, 3]) {
		const draft = {
			...blank(),
			cases: { "1": { source: "upload", in: "5", out: "5" } },
			zh: { title: "题目" + id, body: "测试题面" },
			...(id === 3
				? { submissionType: "answers", cases: { "1": { source: "upload", in: "5", out: "5" } } }
				: {}),
		};
		const json = JSON.stringify({ ...draft, authorToolchain: "waaa-author-1" });
		run("INSERT INTO problems(id,owner,rev,draft) VALUES(?,2,1,?)", id, json);
		const report = run(
			"INSERT INTO jobs(kind,problem,user,rev,payload,state,verified) VALUES('verify',?,2,1,?,'done',?)",
			id,
			json,
			json,
		).lastInsertRowid;
		if (id === 1) {
			run("INSERT INTO versions(id,problem,rev,data,report) VALUES(1,1,1,?,?)", json, report);
			run("UPDATE problems SET published=1 WHERE id=1");
		}
	}
	const [admin, author, cap, member, solo, guest] = await Promise.all(
		["admin", "author", "captain", "member", "solo", undefined].map(client),
	);
	const { invite, externalInvite } = await admin.get("options");
	const register = async (name: string, code: string, external: number) => {
		const session = await client();
		await session.post("account/register", {
			name,
			password: "test-1234",
			invite: code,
			external: 1 - external,
		});
		assert.equal(one("SELECT external FROM users WHERE name=?", name)?.external, external);
		return client(name);
	};
	const outsider = await register("外部用户", externalInvite, 1);
	const insider = await register("内部用户", invite, 0);
	assert.equal((await insider.get("problems")).total, 1);
	assert.equal((await outsider.get("problems")).items.length, 0);
	for (const route of ["history", "studio", "admin"]) await outsider.get(route, "denied");
	await outsider.get("help");
	await guest.get("help");
	assert.equal((await guest.get("")).problems.length, 0);
	assert.deepEqual(
		(await insider.get("")).problems.map((p: { id: number }) => p.id),
		[1000],
	);
	await outsider.get("p/1000", "denied");
	await outsider.get("p/1000/submit", "denied");
	await outsider.post("p/1000", { code: "int main(){}" }, "denied");
	const options = await outsider.get("options");
	assert.equal(options.invite, undefined);
	assert.equal(options.externalInvite, undefined);
	await cap.post("teams", { action: "create", name: "Alpha" });
	await solo.post("teams", { action: "create", name: "Beta" });
	for (const [owner, team] of [
		[cap, 1],
		[solo, 2],
	] as const) {
		await owner.post("teams", { action: "invite", team, name: "member" });
		await member.post("teams", { action: "accept", team });
	}
	assert.equal((await member.get("teams")).teams.length, 2);
	const form = { title: "练习", problems: "P1000" };
	await cap.post("lists", form, "denied");
	await author.post("lists", form);
	await cap.post("lists", { ...form, team: 1 });
	const memberList = (await member.post("lists", { ...form, team: 1 })).slice(1);
	await solo.post("lists", { ...form, team: 1 }, "denied");
	await cap.post(memberList, { ...form, rev: 1, visibility: "public" }, "denied");
	await member.post(memberList, { ...form, rev: 1, visibility: "invalid" }, 400);
	await guest.get(memberList, "denied");
	await member.post(memberList, { ...form, rev: 1, visibility: "public" });
	await guest.get(memberList, 401);
	assert.equal((await outsider.get(memberList)).problems.length, 0);
	assert.equal(
		(await outsider.get("lists")).items.find(
			(list: { title: string; id: number }) => list.id === Number(memberList.split("/")[1]),
		).total,
		0,
	);
	await solo.post(memberList, { action: "delete", rev: 2 }, 403);
	await solo.post(memberList, { ...form, rev: 2 }, "denied");
	await member.post(memberList, { ...form, rev: 1, visibility: "private" }, 409);
	await member.post(memberList, { ...form, rev: 2, visibility: "private" });
	await outsider.get(memberList, "denied");
	await guest.get("lists", 401);
	await member.get("lists/2");
	await guest.get("lists/2", "denied");
	await solo.get("lists/2", "denied");
	await cap.post("lists/2", { ...form, rev: 1 });
	await cap.post("lists/2", { ...form, rev: 1 }, 409);
	const now = Math.floor(Date.now() / 1000);
	const contest = { name: "校赛", starts: now + 3600, ends: now + 14400, freeze: 5, studioIds: "1 2 3" };
	await author.post("contests", contest, "denied");
	await admin.post("contests", contest, 400);
	await admin.post("contests", { ...contest, externalOpen: "other" }, 400);
	await admin.post("contests", { ...contest, externalOpen: "1", unfreezeAt: contest.ends - 1 }, 400);
	await admin.post("contests", { ...contest, externalOpen: "0", showDetails: "invalid" }, 400);
	await admin.post("contests", { ...contest, externalOpen: "1", rated: "1" });
	await admin.post("contests", { ...contest, name: "内部训练", studioIds: "1", externalOpen: "0" });
	assert.deepEqual(
		(await guest.get("")).contests.map((c: { id: number }) => c.id),
		[1],
	);
	assert.equal((await insider.get("")).contests.length, 2);
	await outsider.get("contests/2", "denied");
	await guest.get("contests/2", "denied");
	assert.equal((await outsider.get("contests")).items.length, 1);
	await outsider.post("contests/2/register", {}, "denied");
	await insider.post("teams", { action: "create", name: "混合队" });
	const mixedTeam = Number(one("SELECT id FROM teams WHERE name='混合队'")!.id);
	await insider.post("teams", { action: "invite", team: mixedTeam, name: "外部用户" });
	await outsider.post("lists", { ...form, team: mixedTeam }, "denied");
	assert(!(await outsider.get("lists")).teams.some((t: { id: number }) => t.id === mixedTeam));
	await outsider.post("teams", { action: "accept", team: mixedTeam });
	await insider.post("contests/2/register", { team: mixedTeam }, "denied");
	const outsideTeamUrl = await outsider.post("teams", { action: "create", name: "外部参赛队" });
	const outsideTeam = Number(outsideTeamUrl.split("/").at(-1));
	await outsider.post("lists", { ...form, team: outsideTeam }, 400);
	await outsider.post("lists", form, "denied");

	await admin.post("p/1000/access", { externalOpen: "1", difficulty: "困难", tags: "数学" }, 409);
	assert.equal((await admin.get("p/1000")).info.difficulty, null);
	assert.deepEqual((await admin.get("p/1000")).info.tags, []);
	assert.equal((await guest.get("contests/1")).problems.length, 0);
	await member.post("contests/1/register", { team: 1 }, "denied");
	assert.deepEqual(
		(await cap.get("contests/1")).teams[0].members.map((m: { id: number }) => m.id),
		[3, 4],
	);
	await cap.post("contests/1/register", { team: 1, roster: "3" }, 409);
	await cap.post("contests/1/register", { team: 1, roster: "3,4" });
	await member.post("contests/1/register", {}, 409);
	await solo.post("contests/1/register", { team: 2 }, 409);
	await solo.post("contests/1/register", {});
	assert.equal(one("SELECT count(*) AS n FROM contest_entries")!.n, 2);
	await outsider.post("contests/1/register", {});
	await outsider.get("p/1000?contest=1", "denied");
	await outsider.get("teams");
	await member.post("teams", { action: "leave", team: 1 });
	await member.get("lists/2", "denied");
	await member.post(memberList, { ...form, rev: 3, visibility: "public" }, "denied");
	assert.equal((await member.get("contests/1")).members.length, 2);
	await member.get("p/1001?contest=1", "denied");
	await guest.get("p/1001", "denied");
	assert.equal((await guest.get("problems")).items.length, 0);
	run("UPDATE contests SET starts_at=? WHERE id=1", now - 3600);
	run("UPDATE contest_settings SET ends_at=? WHERE contest=1", now + 120);
	const problem = (await member.get("p/1001?contest=1")).p;
	await guest.get("p/1001?contest=1", "denied");
	const submit = (await member.get("p/1001/submit?contest=1")).p;
	assert.equal(submit.published, problem.published);
	const jobUrl = await member.post("p/1001?contest=1", {
		version: problem.published,
		language: "c",
		code: '#include <stdio.h>\nint main(){puts("5");}',
	});
	const jobId = (await cap.get(jobUrl.slice(1))).j.id;
	await solo.get(jobUrl.slice(1), "denied");
	const start = now - 3600;
	const older = (minute: number, verdict: string) => {
		const id = run(
			"INSERT INTO jobs(kind,problem,user,rev,version,payload,state,result,created) VALUES('submit',2,4,1,?,'null','done',?,datetime(?,'unixepoch'))",
			problem.published,
			JSON.stringify({ verdict }),
			start + minute * 60,
		).lastInsertRowid;
		run("INSERT INTO contest_jobs VALUES(?,1)", id);
	};
	older(5, "WA");
	older(6, "CE");
	older(7, "JE");
	assert.equal((await member.get("")).jobs[0].submissionNumber, Number(jobUrl.split("/").at(-1)));
	assert.deepEqual((await author.get("")).jobs, []);
	assert.deepEqual((await guest.get("")).jobs, []);
	finishJob(jobId, "AC");
	let c = await member.get("contests/1");
	assert.equal(c.frozen, true);
	assert.equal(c.standings[0].solved, 0);
	assert.equal(c.jobs.length, 4);
	assert.equal(c.jobs[0].elapsedSeconds, 7 * 60);
	await outsider.get("p/1000/submit?contest=1");
	await outsider.get("p/1000?contest=999", "denied");
	await outsider.get(jobUrl.slice(1), "denied");
	const answers = (await member.get("p/1002/submit?contest=1")).p;
	assert.equal(
		(await member.http.get("p/1002/inputs/" + answers.published + "/1?contest=1")).status(),
		200,
	);
	const upload = await member.http.post("p/1002/answers/" + answers.published + "?contest=1", {
		headers: { "X-CSRF-Token": member.csrf },
		multipart: { answers: { name: "1.out", mimeType: "text/plain", buffer: Buffer.from("5") } },
	});
	assert.equal(upload.status(), 201, await upload.text());
	assert.equal(all("SELECT * FROM contest_jobs").length, 5);
	const externalJob = await outsider.post("p/1001?contest=1", {
		version: problem.published,
		language: "c",
		code: "int main(){}",
	});
	const external = (await outsider.get(externalJob.slice(1))).j;
	assert.equal(external.contest, 1);
	await outsider.get("p/1002/inputs/" + answers.published + "/1", "denied");
	assert.equal(
		(await outsider.http.get("p/1002/inputs/" + answers.published + "/1?contest=1")).status(),
		200,
	);
	run("UPDATE jobs SET state='done',result=? WHERE id=?", JSON.stringify({ verdict: "WA" }), external.id);
	run("UPDATE jobs SET created=datetime(?,'unixepoch') WHERE id=?", start + 50 * 60, external.id);
	run("UPDATE contest_settings SET ends_at=? WHERE contest=1", now - 150);
	run("UPDATE jobs SET created=datetime(?,'unixepoch') WHERE id=?", start + 55 * 60, jobId);
	const answerJob = Number((await upload.json()).job);
	run("UPDATE jobs SET created=datetime(?,'unixepoch') WHERE id=?", start + 57 * 60, answerJob);
	c = await guest.get("contests/1");
	assert.equal(c.awaitingResults, true);
	assert.equal((await member.get("profile")).contests[0].place, null);
	finishJob(answerJob, "AC");
	assert.equal((await guest.get("contests/1")).frozen, true);
	assert.equal((await member.get("profile")).rating, 1500);
	assert.equal((await member.get("profile")).contests[0].place, null);
	await admin.post("contests/1/unfreeze", {});
	c = await guest.get("contests/1");
	assert.equal(c.awaitingResults, false);
	assert.equal(c.phase, "after");
	assert.equal(c.standings[0].solved, 2);
	assert.equal(c.standings[0].penalty, 132);
	assert.equal(c.problems.length, 3);
	assert.equal((await guest.get("problems")).items.length, 3);
	await guest.get("p/1001");
	await member.post("p/1001?contest=1", { version: problem.published, code: "int main(){}" }, "denied");
	assert.equal((await cap.get("profile")).contests[0].place, 1);
	assert.equal((await member.get("profile")).contests[0].rating, 1520);
	assert.equal((await cap.get("profile")).rating, 1512);
	assert.equal((await outsider.get("profile")).rating, 1484);
	assert.equal((await solo.get("profile")).contests[0].rating, null);
	assert.equal(c.standings[0].rating, 1500);
	assert.equal(c.standings[0].delta, 16);
	await outsider.get("p/1001");
	const practice = await outsider.post("p/1001", {
		version: problem.published,
		language: "c",
		code: "int main(){}",
	});
	finishJob((await outsider.get(practice.slice(1))).j.id, "WA");
	const practiceResult = await outsider.get(practice.slice(1));
	for (const [viewer, solved] of [
		[member, 1],
		[outsider, 0],
	] as const) {
		const problems = (await viewer.get("profile")).problems;
		assert.equal(problems.find((p: { id: number }) => p.id === 1001)?.solved, solved);
	}
	assert.equal(practiceResult.j.contest, undefined);
	assert.equal(practiceResult.r.run, undefined);
	assert.equal(practiceResult.r.cases, undefined);
	for (const actor of [author, outsider, guest])
		await actor.post("p/1001/access", { externalOpen: "0", difficulty: "困难", tags: "数学" }, "denied");
	await admin.post("p/1001/access", { externalOpen: "0", difficulty: "未知", tags: "数学" }, 400);
	const protectedSettings = (await admin.get("p/1001")).info;
	assert.equal(protectedSettings.difficulty, null);
	assert.deepEqual(protectedSettings.tags, []);
	assert.equal(protectedSettings.externalOpen, true);
	const externalList = (
		await outsider.post("lists", {
			...form,
			team: mixedTeam,
			visibility: "public",
			problems: "1001 1000",
		})
	).slice(1);
	await guest.get(externalList, 401);
	assert.equal((await outsider.get(externalList)).problems.length, 2);
	await admin.post("p/1001/access", { externalOpen: "0" });
	assert.equal((await outsider.get("problems")).total, 2);
	await outsider.get("p/1001?contest=1", "denied");
	await outsider.get("p/1001", "denied");
	await guest.get("p/1001", "denied");
	assert.deepEqual(
		(await outsider.get("contests/1")).problems.map((p: { id: number }) => p.id),
		[1000, 1002],
	);
	assert.equal((await outsider.get(externalList)).problems.length, 1);
	await outsider.post(externalList, { ...form, rev: 1, visibility: "private" });
	assert.deepEqual(
		(await insider.get(externalList)).problems.map((p: { id: number }) => p.id),
		[1001, 1000],
	);
	await guest.get(externalList, "denied");
	console.log("PASS 成员创建、公开与收回、队外和游客访问、外部队员及题目权限");
	await insider.get("p/1001");
	await admin.post("p/1001/access", { externalOpen: "1" });
	assert.equal((await outsider.get("problems")).total, 3);
	await outsider.get("p/1001");
	// The second lineup is identical to the first one despite using a brand new team.
	await cap.post("teams", { action: "create", name: "重组" });
	const remake = Number(one("SELECT id FROM teams WHERE name='重组'")!.id);
	await cap.post("teams", { action: "invite", team: remake, name: "member" });
	await member.post("teams", { action: "accept", team: remake });
	assert.equal((await cap.get("teams")).teams.find((t: { id: number }) => t.id === remake).rating, 1516);
	await admin.post("contests", {
		...contest,
		name: "重组后比赛",
		studioIds: "1",
		externalOpen: "1",
		rated: "1",
	});
	await cap.post("contests/3/register", { team: remake });
	await outsider.post("contests/3/register", {});
	const teams = all("SELECT id FROM contest_entries WHERE contest=3 ORDER BY id");
	run("UPDATE contests SET starts_at=? WHERE id=3", now - 140);
	run("UPDATE contest_settings SET ends_at=? WHERE contest=3", now - 10);
	for (const [index, user] of [
		3,
		Number(one("SELECT id FROM users WHERE name='外部用户'")!.id),
	].entries()) {
		const j = run(
			"INSERT INTO jobs(kind,problem,user,rev,version,payload,state,result,created) VALUES('submit',1,?,1,1,'null','done',?,datetime(?,'unixepoch'))",
			user,
			JSON.stringify({ verdict: "AC" }),
			now - 80,
		);
		run("INSERT INTO contest_jobs VALUES(?,?)", j.lastInsertRowid, teams[index].id);
	}
	await admin.post("contests/3/unfreeze", {});
	const tied = await cap.get("contests/3");
	assert.equal(tied.standings[0].place, 1);
	assert.equal(tied.standings[1].place, 1);
	const unit = tied.standings.find((r: { name: string }) => r.name === "重组");
	assert.equal(unit.rating, 1516);
	assert.ok(unit.delta < 0);
	assert.equal((await cap.get("profile")).rating, 1512 + unit.delta);
	assert.equal((await member.get("profile")).rating, 1520 + unit.delta);
	// A teammate's later AC on the same problem must not earn a second contribution.
	const rivalJob = one("SELECT job FROM contest_jobs WHERE entry=?", teams[1].id)!.job;
	const repeat = run(
		"INSERT INTO jobs(kind,problem,user,rev,version,payload,state,result,created) VALUES('submit',1,4,1,1,'null','done',?,datetime(?,'unixepoch'))",
		JSON.stringify({ verdict: "AC" }),
		now - 70,
	);
	run("INSERT INTO contest_jobs VALUES(?,?)", repeat.lastInsertRowid, teams[0].id);
	run("UPDATE jobs SET result=? WHERE id=?", JSON.stringify({ verdict: "WA" }), rivalJob);
	const win = (await cap.get("contests/3")).standings[0].delta;
	assert.ok(win > 0);
	assert.equal((await cap.get("profile")).rating, 1512 + 1.25 * win);
	assert.equal((await member.get("profile")).rating, 1520 + 0.75 * win);
	run("UPDATE jobs SET result=? WHERE id=?", JSON.stringify({ verdict: "AC" }), rivalJob);
	// Revising the first contest to zero solves revokes its changes and replays the later tie.
	for (const id of [jobId, answerJob])
		run("UPDATE jobs SET result=? WHERE id=?", JSON.stringify({ verdict: "WA" }), id);
	for (const session of [cap, member, outsider]) assert.equal((await session.get("profile")).rating, 1500);
	assert.equal((await cap.get("contests/3")).standings[0].delta, 0);
	assert.equal((await cap.get("profile")).contests.find((e: { id: number }) => e.id === 1).rating, null);
	assert.equal((await cap.get("teams")).teams.find((t: { id: number }) => t.id === remake).rating, 1500);
	const detail = await cap.get("teams/" + remake);
	assert.equal(detail.team.members[0].id, 3);
	assert.equal(detail.history.at(-1).rating, 1500);
	await outsider.get("teams/" + remake, "denied");
	await outsider.get("teams/" + mixedTeam);
	await member.post("teams/" + remake, { action: "disband" }, "denied");
	await cap.post("teams/" + remake, { action: "invite", name: "solo" });
	await solo.get("teams/" + remake);
	await cap.post("teams/" + remake, { action: "disband" });
	await cap.get("teams/" + remake, "denied");
	await solo.post("teams/" + remake, { action: "accept" }, "handled");
	assert.ok(!(await solo.get("teams")).teams.some((team: { id: number }) => team.id === remake));
	await cap.post("lists", { title: "已解散队伍", problems: "1000", team: remake }, "denied");
	assert.ok(!(await cap.get("teams")).teams.some((t: { id: number }) => t.id === remake));
	assert.equal((await cap.get("contests/3")).members.length, 2);
	assert.equal((await cap.get("profile")).rating, 1500);
	console.log("PASS 平均 Rating、个人与队伍同榜、首 AC 分配、重组队伍、并列与跨场重评");
	const digest = "a".repeat(64);
	run("INSERT INTO attachment_blobs VALUES(?,?)", digest, Buffer.from("比赛手册"));
	const registeredVersion = {
		...blank(),
		zh: { title: "报名测试", body: "测试" },
		cases: { "1": { source: "upload", in: "5", out: "5" } },
		publicFiles: [{ name: "guide.txt", digest }],
		policy: "evaluation:\n    stop: first-failure\nfeedback:\n    showPerformance: false",
	};
	const data = JSON.stringify({ ...registeredVersion, authorToolchain: "waaa-author-1" });
	const report = run(
		"INSERT INTO jobs(kind,problem,user,rev,payload,state,verified) VALUES('verify',1,2,20,?,'done',?)",
		data,
		data,
	).lastInsertRowid;
	const locked = Number(
		run("INSERT INTO versions(problem,rev,data,report) VALUES(1,20,?,?)", data, report).lastInsertRowid,
	);
	run("UPDATE problems SET published=? WHERE id=1", locked);
	const moderated = await admin.post("contests", {
		...contest,
		name: "审批回归",
		externalOpen: "0",
		studioIds: "1",
		moderated: "1",
		showDetails: "all",
	});
	const cid = Number(moderated.split("/").at(-1)),
		path = moderated.slice(1),
		manage = path + "/registrations";
	run("UPDATE problems SET published=1 WHERE id=1");
	const download = "p/1000/attachments/" + locked + "/" + digest + "?name=guide.txt&contest=" + cid;
	await solo.post(path + "/register", {});
	assert.equal((await solo.get(path)).mine.status, "pending");
	await solo.get(manage, "denied");
	const entry = (await admin.get(manage)).entries[0];
	assert.equal(entry.roster, "solo");
	await solo.post(manage + "/" + entry.id, { action: "approve" }, "denied");
	run("UPDATE contests SET starts_at=unixepoch()-60 WHERE id=?", cid);
	await solo.get("p/1000?contest=" + cid, "denied");
	await solo.get(download, "denied");
	assert.equal((await solo.get(path)).standings.length, 0);
	await admin.post(manage + "/" + entry.id, { action: "approve" });
	const pv = (await solo.get("p/1000/submit?contest=" + cid)).p.published;
	const submitted = await solo.post("p/1000?contest=" + cid, {
		version: pv,
		language: "c",
		code: "int main(){}",
	});
	const id = (await solo.get(submitted.slice(1))).j.id;
	assert.equal(await (await solo.http.get(download)).text(), "比赛手册");
	finishJob(id, "WA");
	const result = (await solo.get(submitted.slice(1))).r;
	assert.equal(result.run, undefined);
	const [execution] = result.cases[0].executions;
	assert.ok(execution.memoryKiB > 0 && execution.cpuSeconds >= 0);
	// An older multi-round communication report includes a redundant final run and private judge data.
	const role = (cpuSeconds: number, memoryKiB: number) => ({ cpuSeconds, memoryKiB, status: "OK" });
	const rounds = [
		{ number: 1, verdict: "AC", roles: [role(0.25, 1024), role(0.5, 2048)] },
		{ number: 2, verdict: "WA", roles: [role(0.75, 512), role(1, 4096)] },
	];
	run(
		"UPDATE jobs SET result=? WHERE id=?",
		JSON.stringify({
			verdict: "WA",
			showPerformance: false,
			cases: [
				{
					id: "1",
					verdict: "WA",
					run: role(1.75, 4096),
					passes: rounds.map((round) => ({ ...round, checker: { message: "private" } })),
				},
			],
		}),
		id,
	);
	const [point] = (await solo.get(submitted.slice(1))).r.cases;
	assert.deepEqual(point.executions, [
		{ pass: 1, role: 0, verdict: "AC", status: "OK", cpuSeconds: 0.25, memoryKiB: 1024 },
		{ pass: 1, role: 1, verdict: "AC", status: "OK", cpuSeconds: 0.5, memoryKiB: 2048 },
		{ pass: 2, role: 0, verdict: "WA", status: "OK", cpuSeconds: 0.75, memoryKiB: 512 },
		{ pass: 2, role: 1, verdict: "WA", status: "OK", cpuSeconds: 1, memoryKiB: 4096 },
	]);
	await admin.post(manage + "/" + entry.id, { action: "cancel" });
	await solo.post("p/1000?contest=" + cid, { version: pv, code: "int main(){}" }, "denied");
	assert.equal((await solo.get(path)).mine.status, "cancelled");
	await solo.get(download, "denied");
	assert.equal((await solo.get(path)).standings.length, 0);
	assert.equal((await solo.get(submitted.slice(1))).j.contest, cid);
	console.log("PASS 报名审批、取消、报名表权限、榜单与指标可见性");
	// The same judged submission must follow the contest while live and its bound version after end.
	for (const [override, problemDetails, live, after] of [
		["", "first-failure", "first-failure", "first-failure"],
		["none", "all", "none", "all"],
		["all", "none", "all", "none"],
		["first-failure", "", "first-failure", "none"],
	]) {
		const snapshot = JSON.stringify({
			...registeredVersion,
			authorToolchain: "waaa-author-1",
			...(problemDetails && { showDetails: problemDetails }),
			policy: registeredVersion.policy + (problemDetails ? "\n    showDetails: " + problemDetails : ""),
		});
		const reportId = run(
			"INSERT INTO jobs(kind,problem,user,rev,payload,state,verified) VALUES('verify',1,2,21,?,'done',?)",
			snapshot,
			snapshot,
		).lastInsertRowid;
		const version = Number(
			run("INSERT INTO versions(problem,rev,data,report) VALUES(1,21,?,?)", snapshot, reportId)
				.lastInsertRowid,
		);
		run("UPDATE problems SET published=? WHERE id=1", version);
		const contestPath = (
			await admin.post("contests", {
				...contest,
				studioIds: "1",
				externalOpen: "0",
				showDetails: override,
			})
		).slice(1);
		const contestId = Number(contestPath.split("/").at(-1));
		run("UPDATE problems SET published=1 WHERE id=1");
		await solo.post(contestPath + "/register", {});
		run("UPDATE contests SET starts_at=unixepoch()-60 WHERE id=?", contestId);
		const resultPath = (
			await solo.post("p/1000?contest=" + contestId, {
				version,
				language: "c",
				code: "int main(){}",
			})
		).slice(1);
		const pending = (await solo.get(resultPath)).j;
		assert.equal(pending.caseCount, live === "all" ? 1 : undefined);
		finishJob(pending.id, "WA");
		async function checkFeedback(expected: string) {
			const label = expected === "first-failure" ? "1" : null;
			const { r } = await solo.get(resultPath);
			assert.equal(r.failedCase, label ?? undefined);
			assert.deepEqual(
				r.cases?.map((point: { verdict: string }) => point.verdict),
				expected === "all" ? ["WA"] : undefined,
			);
			assert.equal((await solo.get(contestPath)).jobs[0].failedCase, label);
			assert.equal((await solo.get("history")).jobs[0].failedCase, label);
			assert.equal((await solo.get("p/1000")).recent[0].failedCase, label);
		}
		await checkFeedback(live);
		if (!problemDetails) {
			// Historical result with a saved label but no visibility fields.
			run(
				"UPDATE jobs SET result=json_set(json_remove(result,'$.showDetails'),'$.failedCase','1') WHERE id=?",
				pending.id,
			);
		}
		run("UPDATE contest_settings SET ends_at=unixepoch() WHERE contest=?", contestId);
		await checkFeedback(after);
	}
	console.log("PASS 比赛四种反馈选择、等待状态、赛后恢复绑定版本、旧提交缺省隐藏");
	console.log("队伍、报名互斥、私有题单、比赛提交流程、封榜与赛后发布通过");
} finally {
	for (const session of sessions) await session.dispose();
	server.closeAllConnections();
	await new Promise<void>((resolve) => server.close(() => resolve()));
	db.close();
	rmSync(process.env.OJ_HOME, { recursive: true, force: true });
}
