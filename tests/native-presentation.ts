// Drive the standalone Vue applications over the native service, using historical submissions.
import assert from "node:assert/strict";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:https";
import { tmpdir } from "node:os";
import path from "node:path";
import { chromium } from "playwright";
import type { StandingRow } from "../shared/standings.ts";

const home = mkdtempSync(path.join(tmpdir(), "oj-native-presentation-"));
process.env.OJ_HOME = home;
const { db, run } = await import("../server/store.ts");
const { app } = await import("../server/web.ts");
const oj = app.listen(0, "127.0.0.1");
await once(oj, "listening");
const address = oj.address();
assert(address && typeof address === "object");
const site = "http://127.0.0.1:" + address.port;
const displayHome = mkdtempSync(path.join(tmpdir(), "oj-detached-display-"));
const key = path.join(home, "tls.key"),
	cert = path.join(home, "tls.crt");
execFileSync(
	"openssl",
	[
		"req",
		"-x509",
		"-newkey",
		"rsa:2048",
		"-nodes",
		"-days",
		"1",
		"-subj",
		"/CN=localhost",
		"-addext",
		"subjectAltName=IP:127.0.0.1",
		"-keyout",
		key,
		"-out",
		cert,
	],
	{ stdio: "ignore" },
);
const upstream = createServer({ key: readFileSync(key), cert: readFileSync(cert) }, app);
upstream.listen(0, "127.0.0.1");
await once(upstream, "listening");
const tlsAddress = upstream.address();
assert(tlsAddress && typeof tlsAddress === "object");
const tlsOrigin = "https://127.0.0.1:" + tlsAddress.port;
let apiEnv: Record<string, string> = {};
const browser = await chromium.launch();
let service: ChildProcess | undefined;
let base = "";
async function start(port = "0") {
	const child = spawn(
		path.resolve("presentation/build/oj-presentation"),
		[apiEnv.OJ_CONTEST_URL, displayHome, path.resolve("dist"), port],
		{
			env: {
				...process.env,
				...apiEnv,
				OJ_HOME: undefined,
				OJ_API_CA_FILE: cert,
				OJ_SCREEN_PASSWORD: "projector-test",
				OJ_DIRECTOR_PASSWORD: "director-test",
			},
			stdio: ["ignore", "pipe", "inherit"],
		},
	);
	service = child;
	const [line] = await Promise.race([
		once(child.stdout, "data", { signal: AbortSignal.timeout(10000) }),
		once(child, "exit").then(() => {
			throw Error("展示服务启动失败");
		}),
	]);
	const url = String(line).match(/http:\/\/127\.0\.0\.1:\d+/);
	assert(url);
	base = url[0];
}
async function stop() {
	if (service && service.exitCode === null && service.signalCode === null) {
		const exited = once(service, "exit");
		service.kill();
		await exited;
	}
}
try {
	const now = Math.floor(Date.now() / 1000);
	const startTime = now - 120 * 60;
	run("INSERT INTO contests VALUES(1,'城市程序设计赛',?)", startTime);
	run(
		"INSERT INTO contest_settings(contest,ends_at,freeze_minutes,external_open) VALUES(1,?,30,1)",
		now + 3600,
	);
	run("INSERT INTO contest_entries(contest,name) VALUES(1,'Alpha'),(1,'Beta'),(1,'张三'),(1,'李四')");
	for (const p of [1, 2]) {
		run("INSERT INTO problems(id,rev,draft) VALUES(?,1,'{}')", p);
		const report = run(
			"INSERT INTO jobs(kind,problem,rev,payload,state) VALUES('verify',?,1,'{}','done')",
			p,
		);
		run("INSERT INTO versions VALUES(?,?,1,'{}',?)", p, p, report.lastInsertRowid);
		run("INSERT INTO contest_problems VALUES(1,?,?,?)", p, p, p - 1);
	}
	function submit(team: number, p: number, minute: number, verdict?: string) {
		const id = run(
			"INSERT INTO jobs(kind,problem,rev,payload,state,result,created) VALUES('submit',?,1,'{}',?,?,datetime(?,'unixepoch'))",
			p,
			verdict ? "done" : "queued",
			verdict ? JSON.stringify({ verdict }) : null,
			startTime + minute * 60,
		).lastInsertRowid;
		run("INSERT INTO contest_jobs VALUES(?,?)", id, team);
		return id;
	}
	submit(1, 1, 20, "AC");
	submit(2, 1, 30, "AC");
	run("UPDATE contests SET starts_at=? WHERE id=1", now + 120);
	const config = path.join(home, "operator-config");
	execFileSync(process.execPath, ["server/setup-presentations.ts", "--native", "1", tlsOrigin, config]);
	apiEnv = Object.fromEntries(
		readFileSync(path.join(config, "presentation.env"), "utf8")
			.trim()
			.split("\n")
			.map((line) => {
				const parts = /^([A-Z_]+)='([^']*)'$/.exec(line);
				assert(parts);
				return [parts[1], parts[2]];
			}),
	);
	await start();
	const viewer = await browser.newContext({
		httpCredentials: { username: "screen", password: "projector-test" },
	});
	const director = await browser.newContext({
		httpCredentials: { username: "director", password: "director-test" },
	});
	const main = await viewer.newPage(),
		side = await viewer.newPage(),
		desk = await director.newPage();
	for (const page of [main, side, desk]) page.setDefaultTimeout(8000);
	await Promise.all([
		main.goto(base + "/screen/main"),
		side.goto(base + "/screen/side"),
		desk.goto(base + "/director"),
	]);
	const assign = async (screen: string, mode: string) => {
		await desk.getByRole("button", { name: new RegExp("^" + screen + " ·") }).click();
		await desk.getByRole("button", { name: mode, exact: true }).click();
	};
	const beta = main.getByRole("row", { name: /Beta/ });
	await main.getByText("比赛开始后公布榜单", { exact: true }).waitFor();
	const early = await (await main.request.get(base + "/api/screen/main")).json();
	assert.equal(early.problemCount, 0);
	assert.deepEqual(early.rows, []);
	run("UPDATE contests SET starts_at=? WHERE id=1", startTime);
	await main.getByText("比赛中", { exact: true }).waitFor();
	await assign("side", "比赛时钟");
	await side.getByText("距结束", { exact: true }).waitFor();
	await beta.getByRole("cell", { name: "30", exact: true }).first().waitFor();
	assert.equal((await fetch(base + "/api/director")).status, 401);
	assert.equal(
		(
			await main.request.post(base + "/api/director", {
				headers: {
					Authorization: "Basic " + Buffer.from("screen:projector-test").toString("base64"),
					"X-Presentation-Command": "1",
				},
				data: { op: "seek", step: 1, revision: 0 },
			})
		).status(),
		403,
	);

	run("UPDATE contest_settings SET ends_at=? WHERE contest=1", now + 60);
	const lateJudge = submit(2, 2, 40);
	submit(2, 2, 115, "AC");
	submit(1, 2, 118, "WA");
	await main.getByText("已封榜", { exact: true }).waitFor();
	await assign("side", "评测队列");
	await side.getByRole("row", { name: /Beta.*115.*待判/ }).waitFor();
	await side.getByRole("row", { name: /Beta.*40.*待判/ }).waitFor();
	run("UPDATE jobs SET state='done',result=? WHERE id=?", JSON.stringify({ verdict: "WA" }), lateJudge);
	await side.getByRole("row", { name: /Beta.*40.*WA/ }).waitFor();
	run("UPDATE contest_settings SET ends_at=? WHERE contest=1", now - 1);
	await desk.getByText("已揭晓 0 / 2", { exact: true }).waitFor();
	await assign("main", "赛后滚榜");
	await main.getByText("已揭晓 0 / 2", { exact: true }).waitFor();
	const control = async () => await (await desk.request.get(base + "/api/director")).json();
	const getScreen = async () => await (await main.request.get(base + "/api/screen/main")).json();
	const revision = (await control()).revision;
	await desk.getByRole("button", { name: "揭晓下一题" }).click();
	await main.getByText(/已揭晓 1 \/ 2.*Beta.*通过.*第 1 名/).waitFor();
	assert.equal((await beta.getByRole("cell").allTextContents()).slice(0, 3).join(","), "1,2,165");
	const conflict = await desk.request.post(base + "/api/director", {
		headers: { "X-Presentation-Command": "1" },
		data: { op: "seek", step: 0, revision },
	});
	assert.equal(conflict.status(), 409);
	const official = async () => {
		const response = await fetch(site + "/api/contests/1");
		assert.equal(response.status, 200);
		const page = (await response.json()) as { data: { standings: StandingRow[] } };
		return page.data.standings;
	};
	assert.equal((await official())[0].name, "Alpha");
	const rate = desk.getByRole("combobox", { name: "播放速度" });
	await rate.selectOption("0.5");
	await desk.getByRole("button", { name: "自动播放" }).click();
	await desk.getByRole("button", { name: "暂停播放" }).waitFor();
	const down = once(upstream, "close");
	upstream.close();
	upstream.closeAllConnections();
	await down;
	await main.getByRole("alert").filter({ hasText: "连接中断" }).waitFor();
	assert.equal((await desk.request.get(base + "/api/director")).status(), 503);
	upstream.listen(tlsAddress.port, "127.0.0.1");
	await once(upstream, "listening");
	await main.getByRole("alert").waitFor({ state: "hidden" });
	const restored = await control();
	assert.equal(restored.step, 1);
	assert.equal(restored.playing, false);
	await desk.getByRole("button", { name: "自动播放" }).click();
	await desk.getByRole("button", { name: "暂停播放" }).waitFor();
	const port = new URL(base).port;
	await stop();
	await start(port);
	await main.reload();
	await main.getByText(/已揭晓 1 \/ 2.*Beta/).waitFor();
	await desk.getByRole("button", { name: "上一步" }).click();
	await main.getByText("已揭晓 0 / 2", { exact: true }).waitFor();
	await assign("side", "赛后滚榜");
	await side.getByText("已揭晓 0 / 2", { exact: true }).waitFor();
	const faster = desk.waitForResponse(
		(r) => r.url() === base + "/api/director" && r.request().method() === "POST",
	);
	await desk.keyboard.press("=");
	assert.equal((await (await faster).json()).speed, 2);
	await desk.getByRole("button", { name: "自动播放" }).click();
	await desk.getByRole("button", { name: "暂停播放" }).click();
	await delay(1650);
	assert.equal((await getScreen()).step, 0);
	const before = await control();
	const invalid = await desk.request.post(base + "/api/director", {
		headers: { "X-Presentation-Command": "1" },
		data: { op: "speed", speed: 8, revision: before.revision },
	});
	assert.equal(invalid.status(), 400);
	assert.equal((await control()).speed, 2);
	await rate.selectOption("0.5");
	await desk.getByRole("button", { name: "自动播放" }).click();
	await desk.getByRole("button", { name: "暂停播放" }).waitFor();
	const speedChanged = desk.waitForResponse(
		(r) => r.url() === base + "/api/director" && r.request().method() === "POST",
	);
	await rate.selectOption("4");
	assert.equal((await (await speedChanged).json()).speed, 4);
	await desk.getByRole("button", { name: "暂停播放" }).waitFor({ state: "visible" });
	await desk.goto("about:blank");
	await Promise.all(
		[main, side].map((page) =>
			page.getByText(/已揭晓 1 \/ 2.*Beta.*通过.*第 1 名/).waitFor({ timeout: 4000 }),
		),
	);
	await Promise.all(
		[main, side].map((page) => page.getByText(/已揭晓 2 \/ 2.*Alpha.*未通过/).waitFor({ timeout: 5000 })),
	);
	assert.equal((await official())[0].name, "Alpha");
	await side.reload();
	await side.getByText(/已揭晓 2 \/ 2.*Alpha.*未通过/).waitFor();
	await desk.goto(base + "/director");
	await desk.getByText("已揭晓 2 / 2", { exact: true }).waitFor();
	assert.equal((await control()).playing, false);
	run("UPDATE contest_settings SET unfreeze_at=unixepoch() WHERE contest=1");
	const score = ({ entry, name, place, solved, penalty, cells }: Omit<StandingRow, "last">) => ({
		entry: String(entry),
		name,
		place,
		solved,
		penalty,
		cells,
	});
	assert.deepEqual((await getScreen()).rows.map(score), (await official()).map(score));
	run("UPDATE jobs SET result=? WHERE id=?", JSON.stringify({ verdict: "CE" }), lateJudge);
	await main.getByText("已揭晓 0 / 2", { exact: true }).waitFor();
	assert(!existsSync(path.join(displayHome, "oj.sqlite")));
	assert(existsSync(path.join(displayHome, "presentation.sqlite")));
	console.log("PASS 独立 Contest API、双屏自动揭晓、调速暂停、封榜、断线和重启恢复、重判与最终榜一致");
} finally {
	await browser.close();
	await stop();
	upstream.closeAllConnections();
	await new Promise<void>((resolve) => upstream.close(() => resolve()));
	oj.closeAllConnections();
	await new Promise<void>((r) => oj.close(() => r()));
	db.close();
	rmSync(displayHome, { recursive: true, force: true });
	rmSync(home, { recursive: true, force: true });
}
