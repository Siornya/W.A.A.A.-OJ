import { setTimeout as delay } from "node:timers/promises";
import assert from "node:assert/strict";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:https";
import { tmpdir } from "node:os";
import path from "node:path";
import { parseEnv } from "node:util";
import type { StandingRow } from "../shared/standings.ts";
import { testSite, testBrowser } from "./fixtures/site.ts";
import { test } from "vite-plus/test";

test("双屏滚榜、恢复与最终对榜", { tags: ["integration"] }, async ({ onTestFinished }) => {
	const {
		app,
		home,
		baseURL: site,
		store: { run },
	} = await testSite();
	const { addContestProblems, submitAt } = await import("./fixtures/contest-history.ts");

	const displayHome = mkdtempSync(path.join(tmpdir(), "oj-detached-display-"));
	onTestFinished(() => rmSync(displayHome, { recursive: true, force: true }));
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
	onTestFinished(async () => {
		upstream.closeAllConnections();
		await new Promise<void>((resolve) => upstream.close(() => resolve()));
	});
	const tlsAddress = upstream.address();
	assert(tlsAddress && typeof tlsAddress === "object");
	const tlsOrigin = "https://127.0.0.1:" + tlsAddress.port;
	let apiEnv: NodeJS.ProcessEnv = {};
	const browser = await testBrowser();
	let service: ChildProcess | undefined;
	let base = "";
	async function start(port = "0") {
		assert(apiEnv.OJ_CONTEST_URL);
		const child = spawn(
			path.resolve("presentation/build/oj-presentation"),
			[apiEnv.OJ_CONTEST_URL, displayHome, path.resolve("dist"), port],
			{
				env: {
					...process.env,
					...apiEnv,
					OJ_HOME: undefined,
					OJ_API_CA_FILE: cert,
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
	onTestFinished(stop);
	const now = Math.floor(Date.now() / 1000);
	const startTime = now - 120 * 60;
	run("INSERT INTO contests VALUES(1,'城市程序设计赛',?)", startTime);
	run(
		"INSERT INTO contest_settings(contest,ends_at,freeze_minutes,external_open) VALUES(1,?,30,1)",
		now + 3600,
	);
	run("INSERT INTO contest_entries(contest,name) VALUES(1,'Alpha'),(1,'Beta'),(1,'张三'),(1,'李四')");
	addContestProblems(1, [1, 2]);
	submitAt(1, 1, startTime + 20 * 60, "AC");
	submitAt(2, 1, startTime + 30 * 60, "AC");
	run("UPDATE contests SET starts_at=? WHERE id=1", now + 120);
	const config = path.join(home, "operator-config");
	execFileSync(process.execPath, ["server/setup-presentations.ts", "--native", "1", tlsOrigin, config]);
	apiEnv = parseEnv(readFileSync(path.join(config, "presentation.env"), "utf8"));
	assert(apiEnv.OJ_SCREEN_PASSWORD && apiEnv.OJ_DIRECTOR_PASSWORD);
	await start();
	const viewer = await browser.newContext({
		httpCredentials: { username: "screen", password: apiEnv.OJ_SCREEN_PASSWORD },
	});
	const director = await browser.newContext({
		httpCredentials: { username: "director", password: apiEnv.OJ_DIRECTOR_PASSWORD },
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
					Authorization:
						"Basic " + Buffer.from("screen:" + apiEnv.OJ_SCREEN_PASSWORD).toString("base64"),
					"X-Presentation-Command": "1",
				},
				data: { op: "seek", step: 1, revision: 0 },
			})
		).status(),
		403,
	);

	run("UPDATE contest_settings SET ends_at=? WHERE contest=1", now + 60);
	const lateJudge = submitAt(2, 2, startTime + 40 * 60);
	submitAt(2, 2, startTime + 115 * 60, "AC");
	submitAt(1, 2, startTime + 118 * 60, "WA");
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
});
