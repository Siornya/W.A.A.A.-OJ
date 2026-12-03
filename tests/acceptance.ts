// Full HTTP form workflow against the real worker. Uses a disposable site database.
import { problemLanguages } from "../shared/problem.ts";
import type { Page, Pages } from "../src/types/page.ts";
import assert from "node:assert/strict";
import { assertStatus, type ExpectedStatus } from "./http-status.ts";
import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { once } from "node:events";
import { setTimeout as sleep } from "node:timers/promises";

process.env.OJ_HOME = mkdtempSync(path.join(os.tmpdir(), "waaa-accept-"));
const { app } = await import("../server/web.ts");
const { passwordHash, run, one } = await import("../server/store.ts");
run("INSERT INTO users(name,password,admin) VALUES('admin',?,1)", passwordHash("test-admin"));
const server = app.listen(0, "127.0.0.1");
await once(server, "listening");
const address = server.address();
assert(address && typeof address === "object");
const base = "http://127.0.0.1:" + address.port;
const worker = spawn(process.execPath, ["server/launch-worker.ts"], {
	stdio: "inherit",
	env: process.env,
});
const example = (file: string) => readFileSync(path.join("example", file), "utf8");
class Browser {
	cookies = new Map<string, string>();
	token = "";
	async request(url: string, form?: FormData | URLSearchParams) {
		if (form && !url.includes("/answers/") && !url.includes("/points?")) form.set("token", this.token);
		const r = await fetch(base + "/api" + url, {
			method: form ? "POST" : "GET",
			body: form,
			redirect: "manual",
			headers: {
				"X-CSRF-Token": this.token,
				cookie: [...this.cookies].map(([k, v]) => k + "=" + v).join("; "),
			},
		});
		for (const line of r.headers.getSetCookie()) {
			const v = line.split(";")[0],
				split = v.indexOf("=");
			this.cookies.set(v.slice(0, split), v.slice(split + 1));
		}
		const html = await r.text();
		if (
			!form &&
			r.ok &&
			r.headers.get("content-type")?.includes("application/json") &&
			!url.endsWith("/data")
		)
			this.token = JSON.parse(html).token;
		return { status: r.status, html, location: r.headers.get("location") ?? "" };
	}
	async get(url: string, status: ExpectedStatus = 200) {
		const r = await this.request(url);
		assertStatus(r.status, status, url + " " + r.html.slice(0, 200));
		return r.html;
	}
	async view<K extends keyof Pages>(url: string, page: K): Promise<Pages[K]> {
		const payload: Page = JSON.parse(await this.get(url));
		assert.equal(payload.page, page);
		return payload.data as Pages[K];
	}
	async post(
		url: string,
		values: Record<string, string>,
		status: ExpectedStatus = 303,
		files: Record<string, string> = {},
	) {
		let form: FormData | URLSearchParams;
		if (Object.keys(files).length) {
			form = new FormData();
			for (const [field, name] of Object.entries(files))
				form.set(field, new Blob([readFileSync("example/" + name)]), name);
			for (const [k, v] of Object.entries(values)) form.set(k, v);
		} else form = new URLSearchParams(values);
		const r = await this.request(url, form);
		assertStatus(r.status, status, url + " " + r.html.slice(0, 240));
		return status === 200 ? String(JSON.parse(r.html).stage) : r.location;
	}
}
const admin = new Browser(),
	author = new Browser(),
	player = new Browser();
async function report(browser: Browser, url: string) {
	for (let i = 0; i < 600; i++) {
		const data = await browser.view(url, "job");
		if (data.j.state === "done") return data.r;
		assert.equal(worker.exitCode, null, "worker exited");
		await sleep(250);
	}
	throw Error("评测未完成 " + url);
}
try {
	await admin.get("/account/login");
	await admin.post("/account/login", { name: "admin", password: "test-admin" });
	await admin.get("/admin");
	const invite = (await admin.view("/options", "options")).invite ?? "";
	async function register(b: Browser, name: string) {
		await b.get("/account/register");
		await b.post("/account/register", { name, password: "test-user", invite });
		await b.get("/");
	}
	await register(author, "author");
	await register(player, "player");
	assert.equal((await player.view("/options", "options")).invite, undefined);
	assert.equal((await admin.view("/options", "options")).invite, invite);
	await author.post("/problems", {}, "denied");
	const uid = String(one("SELECT id FROM users WHERE name='author'")!.id);
	await admin.post("/admin", { action: "grant", uid });
	await author.post("/problems", {});
	const studio = "/studio/1";
	const draft = async (
		action: string,
		values: Record<string, string> = {},
		files: Record<string, string> = {},
		status: ExpectedStatus = 303,
	) => {
		const rev = String((await author.view(studio, "studio")).p.rev);
		if (["trial", "verify", "publish"].includes(action))
			return author.post(studio, { action, rev, request: crypto.randomUUID(), ...values }, status);
		const target =
			action === "point" ? studio + "/points" : action === "program" ? studio + "/program" : studio;
		const stage = await author.post(
			target + "?edit=stage",
			{ action, rev, ...values },
			status === 303 ? 200 : status,
			files,
		);
		if (status !== 303) return "";
		return author.post(studio + "?stage=" + stage, {
			action: "commit",
			rev,
			request: crypto.randomUUID(),
		});
	};
	const statement = {
		default: "zh",
		zh_title: "整数平方",
		zh_body: "给定整数 n，输出 n 的平方。",
		zh_input: "0 ≤ n ≤ 100000",
		en_title: "Integer square",
		time: "2",
		memory: "128",
	};
	await draft("statement", statement);
	await draft("sample", { sample_in: "2", sample_out: "4" });
	const preview = await author.view(studio + "/preview?lang=en", "problem");
	assert.equal(preview.t.title, statement.en_title);
	assert.equal(preview.t.body, statement.zh_body);
	for (const [role, key, filename] of [
		["main", "main", "main.cpp"],
		["validator", "validator", "validator.cpp"],
		["AC", "alternative", "alternative.cpp"],
		["WA", "misses-zero", "misses-zero.cpp"],
		["generator", "gen", "generator.cpp"],
	])
		await draft("program", { role, key }, { cpp: filename });
	await draft("attachment", {}, { attachment: "positive.in" });
	const attachment = (await author.view(studio, "studio")).d.publicFiles![0];
	const suffix = attachment.digest + "?name=" + encodeURIComponent(attachment.name);
	assert.equal(await author.get(studio + "/attachments/" + suffix), example("positive.in"));
	await player.get(studio + "/attachments/" + suffix, "denied");
	await player.get("/p/1000/attachments/1/" + suffix, "denied");
	await draft("zip", {}, { archive: "ordinary.zip" });
	await draft("zip", {}, { archive: "ordinary.zip" }, 400);
	await draft("point", { key: "3" }, { input_file: "invalid.in" });
	await player.get("/p/1000", "denied");
	await player.get(studio, "denied");
	const pointRev = (await author.view(studio, "studio")).p.rev;
	const previewPath = studio + "/points/1/out?preview=1&rev=" + pointRev;
	assert.equal(JSON.parse((await author.request(previewPath)).html).text.trim(), "289");
	await player.get(previewPath, "denied");
	await draft("generate", { key: "named", generator: "gen", seed: "42" }, {}, 400);
	const trial = await draft("trial", { point: "1" });
	const trialResult = await report(author, trial);
	assert.equal(trialResult.passed, true);
	assert.equal(await author.get(trial + "/markup/1/1"), example("positive.in"));
	await player.get(trial + "/markup/1/1", "denied");
	await author.get(trial + "/markup/1/2", 404);
	assert.deepEqual(trialResult.rows?.map((row) => [row.point, row.program, row.actual]).sort(), [
		["1", "alternative", "AC"],
		["1", "main", "AC"],
		["1", "misses-zero", "AC"],
	]);
	assert.equal((await author.view(studio, "studio")).p.rev, pointRev);
	await player.get(trial, "denied");
	await author.get(trial + "/data", "denied");
	await draft("publish", { report: trial.split("/").pop()! }, {}, 409);
	await draft("program", {
		role: "validator",
		source_name: "validator.cpp",
		code: `#include "csitest.hpp"
int main(int argc, char** argv) {
	return csitest::validate([&](auto& in) {
		auto group = csitest::group();
		in.require(argc == 3 && std::string_view(argv[1]) == "--group" && argv[2] == group, "group argument");
		in.require(group == "small" || group == "large", "missing group");
		in.test_case([&](auto& row) {
			row.integer("n", group == "small" ? 0 : 17, group == "small" ? 10 : 20);
			row.newline();
		});
	});
}`,
	});
	const original = (await author.view(studio, "studio")).d;
	const languages = Object.fromEntries(
		(original.languages ?? Object.keys(problemLanguages)).map((id) => ["allow_" + id, "on"]),
	);
	async function setGroup(group: string) {
		await draft("evaluation", {
			...languages,
			policy: `evaluation: {stop: first-failure, groups: {${group}: [1]}}`,
		});
	}
	await setGroup("small");
	const small = await report(author, await draft("trial", { point: "1" }));
	assert(
		small.rows?.some(
			(row) => row.program === "validator" && row.point === "1" && row.actual === "输入非法",
		),
	);
	await setGroup("large");
	const groupTrial = await draft("trial", { point: "1" });
	const groupedTrialResult = await report(author, groupTrial);
	assert.equal(groupedTrialResult.passed, true, JSON.stringify(groupedTrialResult));
	assert.deepEqual(groupedTrialResult.insights?.bounds, [
		{ name: "n", low: "17", high: "20", lowHit: "1", highHit: "" },
	]);
	assert.equal(await author.get(groupTrial + "/markup/1/1"), example("positive.in"));
	await author.get(groupTrial + "/markup/1/2", 404);
	await player.get(groupTrial + "/markup/1/1", "denied");
	const groupPolicy = (second: string) =>
		`evaluation: {stop: first-failure, groups: {large: [1], ${second}: [3]}}`;
	await draft("evaluation", { ...languages, policy: groupPolicy("small") });
	for (const [group, expected] of [
		["small", "INVALID"],
		["large", "VALID"],
	]) {
		await draft("tool_test", { key: group + "-17", tool: "validator", group, input: "17\n", expected });
	}
	const grouped = await report(author, await draft("verify"));
	assert.deepEqual(
		grouped.rows
			?.filter((row) => row.toolTest)
			.map((row) => [row.group, row.actual])
			.sort(),
		[
			["large", "VALID"],
			["small", "INVALID"],
		],
	);
	await draft("evaluation", { ...languages, policy: groupPolicy("tiny") });
	const stale = await report(author, await draft("verify"));
	assert.equal(stale.passed, false);
	assert(stale.rows?.some((row) => row.point === "small-17" && row.actual === "配置错误"));
	for (const key of ["small-17", "large-17"]) await draft("delete_tool_test", { key });
	await draft("program", { role: "validator", key: "validator" }, { cpp: "validator.cpp" });
	await draft("evaluation", { ...languages, policy: original.policy! });
	console.log("PASS 同一输入按 YAML 子任务约束校验、csitest 覆盖概览与 Markup 下载权限");
	const invalid = await draft("verify");
	const rejected = await report(author, invalid);
	assert(
		rejected.rows?.some(
			(row) => row.program === "validator" && row.point === "3" && row.actual === "输入非法",
		),
	);
	assert.equal(rejected.insights?.reported, 1);
	assert.equal(rejected.insights?.expected, 2);
	assert.equal(await author.get(invalid + "/markup/1/1"), example("positive.in"));
	await author.get(invalid + "/markup/3/1", 404);
	await draft("publish", { report: invalid.split("/").pop()! }, {}, 409);
	console.log("PASS 非法点 3 被 validator 拒绝");
	await draft("delete_case", { key: "3" });
	const weak = await draft("verify"),
		weakReport = await report(author, weak);
	assert(
		weakReport.rows?.some(
			(row) =>
				row.program === "misses-zero" &&
				row.point === "整题" &&
				row.expected === "WA" &&
				row.actual === "AC",
		),
	);
	await draft("publish", { report: weak.split("/").pop()! }, {}, 409);
	console.log("PASS 缺边界时错解 AC，发布被拒绝");
	await draft("generate_script", { script: "gen 0 42 > $\ngen 19 43 > 1" }, {}, 400);
	assert.deepEqual(Object.keys((await author.view(studio, "studio")).d.cases), ["1"]);
	await draft("generate_script", { script: "gen 0 42 > $\ngen 19 43 > 10" });
	await draft("move_case", { key: "10", target: "2" });
	assert.deepEqual((await author.view(studio, "studio")).d.cases["10"].args, ["0"]);
	await draft("move_case", { key: "2", target: "10" });
	await draft("delete_case", { key: "10" });
	await draft("program", {
		role: "generator",
		key: "paired",
		filename: "paired.cpp",
		code: `#include "csitest.hpp"
int main(int argc, char** argv) {
	if (argc != 3 || std::string_view(argv[2]) != "9223372036854775807") return 1;
	return csitest::generate(argc, argv, [](auto&, auto args, auto&) {
		int count = std::stoi(std::string(args[0]));
		for (int i = 1; i <= count; ++i)
			csitest::write_test(i, [i](auto& out) { out << 20 + i << std::endl; });
	});
}`,
	});
	await draft("generate_script", { script: "paired 1 9223372036854775807 > [6, 4]" });
	const incompleteBatch = await draft("verify");
	const batchError = await report(author, incompleteBatch);
	assert.equal(batchError.passed, false);
	assert.ok(
		batchError.rows?.some(
			(r) => r.program === "paired" && r.point === "4" && r.actual === "缺少生成文件",
		),
	);
	await draft("publish", { report: incompleteBatch.split("/").pop()! }, {}, 409);
	await draft("generate_script", { script: "paired 2 9223372036854775807 > [6, 4]", replace: "on" });

	const pass = await draft("verify"),
		verified = await report(author, pass);
	assert.equal(verified.passed, true);
	assert.deepEqual(weakReport.insights?.features, [{ name: "zero", hit: "" }]);
	assert.deepEqual(verified.insights?.features, [{ name: "zero", hit: "2" }]);
	assert.deepEqual(verified.insights?.bounds, [
		{ name: "n", low: "0", high: "100000", lowHit: "2", highHit: "" },
	]);
	assert.equal(await author.get(pass + "/markup/2/1"), "0\n");
	await player.get(pass + "/markup/2/1", "denied");
	assert(
		verified.rows?.some(
			(row) =>
				row.program === "misses-zero" &&
				row.point === "2" &&
				row.expected === "WA" &&
				row.actual === "WA",
		),
	);
	for (const name of ["main", "alternative"])
		assert(
			verified.rows?.some(
				(row) =>
					row.program === name &&
					row.point === "整题" &&
					row.expected === "AC" &&
					row.actual === "AC",
			),
		);
	await draft("publish", { report: pass.split("/").pop()! });
	console.log("PASS 生成 2 号点 后主标程、独立 AC 解通过，错解 WA，自助发布");
	const publicPage = await player.get("/p/1000?lang=en");
	assert.equal(JSON.parse(publicPage).data.t.title, statement.en_title);
	const publicData = JSON.stringify(JSON.parse(publicPage).data);
	for (const hidden of ["misses-zero", "validator.cpp", "std::", '"cases":', '"programs":', '"verified":'])
		assert(!publicData.includes(hidden), "公开题面泄露了出题材料：" + hidden);
	await player.get(pass, "denied");
	await player.get(pass + "/data", "denied");
	const frozen = JSON.parse(await author.get(pass + "/data"));
	assert.equal(frozen["2"].in.trim(), "0");
	assert.equal(frozen["2"].out.trim(), "0");
	await player.get(studio + "/preview", "denied");
	await admin.post("/admin", {
		action: "grant",
		uid: String(one("SELECT id FROM users WHERE name='player'")!.id),
	});
	await player.get(studio, "denied");
	const version = String(JSON.parse(publicPage).data.p.published);
	assert.equal(await player.get("/p/1000/attachments/" + version + "/" + suffix), example("positive.in"));
	await draft("delete_attachment", { name: attachment.name });
	assert.equal(await player.get("/p/1000/attachments/" + version + "/" + suffix), example("positive.in"));
	const pairedSubmission = await player.post("/p/1000", {
		version,
		code: "#include <iostream>\nint main(){long long n;std::cin>>n;std::cout<<(n==21?0:n*n);}",
	});
	const submission = await player.post("/p/1000", { version }, 303, { cpp: "main.cpp" });
	const wa = await player.post("/p/1000", { version, code: example("misses-zero.cpp") });
	await draft("statement", { ...statement, zh_title: "草稿新标题", time: "3" });
	await draft("delete_case", { key: "2" });
	await draft("delete_case", { key: "4" });
	await draft("delete_case", { key: "6" });
	await draft("delete_program", { key: "paired" });
	const pairedVerdict = await report(player, pairedSubmission);
	assert.equal(pairedVerdict.verdict, "WA");
	const pairedRows = JSON.parse(
		String(
			one(
				"SELECT result FROM jobs WHERE submission_number=?",
				Number(pairedSubmission.split("/").pop()),
			)!.result,
		),
	).cases;
	assert.deepEqual(
		pairedRows
			.filter((row: { verdict: string }) => row.verdict === "WA")
			.map((row: { id: string }) => row.id),
		["6"],
	);
	assert.equal(await author.get(pass + "/markup/4/1"), "22\n");
	console.log("PASS csitest 单次生成多个文件、拒发缺失文件、修正后发布，正式提交命中冻结的第 6 点");
	await draft("publish", { report: pass.split("/").pop()! }, {}, 409);
	assert.equal((await player.view("/p/1000", "problem")).t.title, statement.zh_title);
	assert.equal(await author.get(pass + "/markup/2/1"), "0\n");
	run(
		"UPDATE judge_materials SET expires=datetime('now','-1 second') WHERE job=?",
		Number(trial.split("/").pop()),
	);
	await author.get(trial + "/markup/1/1", 410);
	const measured = await report(player, submission);
	assert.equal(measured.verdict, "AC");
	assert.ok(measured.run && measured.run.memoryKiB >= 0 && measured.run.cpuSeconds >= 0);
	assert.equal((await report(player, wa)).verdict, "WA");
	// Publish v2 without the zero case. Old records must still describe v1.
	await draft("program", {
		role: "WA",
		source_name: "solution.cpp",
		key: "misses-zero",
		code: "#include <iostream>\nint main(){std::cout << 0;}",
	});
	await draft("checker", {
		checker: "custom",
		code: `#include "csitest.hpp"
int main(int argc, char** argv) {
	return csitest::check(argc, argv, [](auto&, auto& output, auto& answer) {
		auto word = output.token("value");
		if (word == "square") {
			output.skip_whitespace();
			word = output.token("value");
		}
		return word == answer.token("answer") ? csitest::decision::ac() : csitest::decision::wa("square checker");
	});
}`,
	});
	const second = await draft("verify");
	assert.equal((await report(author, second)).passed, true);
	await draft("publish", { report: second.split("/").pop()! });
	const v2page = await player.get("/p/1000");
	const v2 = String(JSON.parse(v2page).data.p.published);
	assert.notEqual(v2, version);
	await player.get("/p/1000/attachments/" + v2 + "/" + suffix, "denied");
	await player.get("/p/1000/attachments/" + version + "/" + suffix, "denied");
	await player.post("/p/1000", { version, code: example("main.cpp") }, 409);
	assert.equal((await player.view(wa, "job")).j.version, Number(version));
	const hiddenFailure = (await player.view(wa, "job")).r;
	assert.equal(hiddenFailure.verdict, "WA");
	assert.equal(hiddenFailure.failedCase, undefined);
	const newSubmission = await player.post("/p/1000", { version: v2, code: example("misses-zero.cpp") });
	assert.equal((await report(player, newSubmission)).verdict, "AC");
	await author.get(submission, "denied");
	const tagged = await player.post("/p/1000", {
		version: v2,
		language: "cpp23@waaa-author-1",
		code: '#include <iostream>\nint main(){long long n; std::cin >> n; std::cout << "square " << n*n;}',
	});
	assert.equal((await report(player, tagged)).verdict, "AC");
	assert.equal((await author.view("/history", "history")).jobs.length, 0);
	assert.deepEqual(
		new Set((await player.view("/history", "history")).jobs.map((job) => job.submissionNumber)),
		new Set(
			[pairedSubmission, submission, wa, newSubmission, tagged].map((url) =>
				Number(url.split("/").pop()),
			),
		),
	);
	await admin.post("/admin", { action: "remove", uid });
	await author.get(studio, "denied");
	await author.get(pass, "denied");
	console.log("PASS 选手真实 AC/WA，版本固定、旧报告拒发、隐藏数据与报告隔离、撤权与记录隔离");
	const first = await player.view(submission, "job");
	const created = one("SELECT created FROM jobs WHERE id=?", first.j.id)!.created;
	await player.post(submission + "/rejudge", {}, "denied");
	await admin.post(submission + "/rejudge", {});
	assert.equal((await report(player, submission)).verdict, "AC");
	assert.notEqual((await player.view(submission, "job")).j.judgement, first.j.judgement);
	assert.equal(one("SELECT created FROM jobs WHERE id=?", first.j.id)!.created, created);
	async function selftest(values: Record<string, string>) {
		const res = await player.request(
			"/p/1000",
			new URLSearchParams({ ...values, operation: "selftest" }),
		);
		assert.equal(res.status, 200, res.html);
		return JSON.parse(res.html) as Pages["job"]["r"];
	}
	const self = await selftest({
		version: v2,
		language: "python3",
		input: "9",
		code: "print(int(input())+2)",
	});
	assert.equal(self.output, "11\n");
	assert.equal(one("SELECT count(*) AS n FROM selftests")!.n, 0);
	assert.equal(one("SELECT count(*) AS n FROM jobs WHERE kind='selftest'")!.n, 0);
	console.log("PASS 重评保留提交时间并建立新评测，自测返回实际输出");
	const cppVersion = '#include <cstdio>\nint main(){printf("%s %ld",__VERSION__,(long)__cplusplus);}';
	const javaVersion =
		'public class Main {public static void main(String[] a){System.out.print(System.getProperty("java.version"));}}';
	for (const [language, code, expected] of [
		["", cppVersion, "13.2.0 202002"],
		[
			"cpp23@waaa-author-1",
			'#include <cstdio>\n#include <utility>\nenum class Answer { value = 42 };\nint main(){printf("%s %d", __VERSION__, std::to_underlying(Answer::value));}',
			"13.2.0 42",
		],
		["cpp17@waaa-author-1", cppVersion, "13.2.0 201703"],
		["cpp14@waaa-author-1", cppVersion, "13.2.0 201402"],
		["java", javaVersion, "21.0.4"],
		["java17@waaa-author-1", javaVersion, "17.0.17"],
		[
			"c",
			'#include <stdio.h>\nint main(){printf("%s %ld",__VERSION__,(long)__STDC_VERSION__);}',
			"13.2.0 201112",
		],
		["kotlin", "fun main(){print(KotlinVersion.CURRENT)}", "1.9.24"],
		[
			"python3",
			"import platform; print(platform.python_version(),platform.python_implementation())",
			"3.9.18 PyPy",
		],
	]) {
		const result = await selftest({
			version: v2,
			code,
			...(language ? { language } : {}),
		});
		assert.equal(result.output?.trim(), expected, JSON.stringify(result));
	}
	console.log("PASS 默认环境、五种主版本及四种可选版本实际编译运行");
	await admin.post("/admin", { action: "grant", uid });
	await draft("evaluation", {
		allow_python3: "on",
		policy: readFileSync("judge/presets/oi.yaml", "utf8")
			.replace("stop: never", "stop: never\n    testset: qualifier")
			.replace(/showDetails: \w+/, "showDetails: first-failure"),
	});
	await draft("program", {
		role: "interactor",
		source_name: "solution.cpp",
		code: `#include "csitest.hpp"
int main(int argc, char** argv) {
	return csitest::interact(argc, argv, [](auto& in, auto& reply, auto& send, auto&, auto& record) {
		if (csitest::testset() != "qualifier") return csitest::decision::fail("unexpected testset");
		send << in.token("input") << std::endl;
		record << reply.token("reply") << std::endl;
		return csitest::decision::ac();
	});
}`,
	});
	await draft("checker", {
		checker: "custom",
		code: `#include "csitest.hpp"
int main(int argc, char** argv) {
	return csitest::check(argc, argv, [](auto&, auto& output, auto& answer) {
		auto x = output.integer_token("value", INT64_MIN, INT64_MAX);
		if (x == -1) return csitest::decision::points(0.5);
		return x == answer.integer_token("answer", INT64_MIN, INT64_MAX)
			? csitest::decision::ac() : csitest::decision::wa("square");
	});
}`,
	});
	await draft("tool_test", {
		tool: "validator",
		key: "negative",
		input: "-1",
		answer: "",
		output: "",
		expected: "INVALID",
	});
	await draft("tool_test", {
		tool: "checker",
		key: "partial",
		input: "3",
		answer: "9",
		output: "-1",
		expected: "POINTS",
		points: "0.5",
	});
	const inter = await draft("verify");
	const report3 = await report(author, inter);
	assert.equal(report3.passed, true, JSON.stringify(report3));
	await draft("publish", { report: inter.split("/").pop()! });
	const v3 = String((await player.view("/p/1000", "problem")).p.published);
	await player.post("/p/1000", { version: v3, language: "cpp", code: example("main.cpp") }, 400);
	const scored = await player.post("/p/1000", {
		version: v3,
		language: "python3",
		code: "input(); print(-1,flush=True)",
	});
	assert.equal((await report(player, scored)).scoring?.score, 50);
	const wrong = await player.post("/p/1000", {
		version: v3,
		language: "python3",
		code: "input(); print(0,flush=True)",
	});
	const failure = await report(player, wrong);
	assert.equal(failure.verdict, "WA");
	assert.equal(failure.failedCase, "1");
	assert.equal((await player.view("/history", "history")).jobs[0].failedCase, "1");
	assert.equal((await player.view("/p/1000", "problem")).recent?.[0].failedCase, "1");
	const status = (await player.view("/problems", "index")).items.find((p) => p.id === 1000)!;
	assert.equal(status.personalStatus, "AC");
	assert.equal(status.failedCase, null);
	console.log("PASS 交互题独立验题、按题限制语言、Python 提交和 OI 部分分");
	const named = new FormData();
	named.set("version", v3);
	named.set("language", "python3");
	named.set("operation", "selftest");
	named.set("input", "3");
	named.set("entry", "solution.py");
	named.append("sources", new Blob(["value=4"]), "helper.py");
	named.append("sources", new Blob(["from helper import value\nprint(value+int(input()))"]), "solution.py");
	for (let i = 2; i < 10; ++i) named.append("sources", new Blob([""]), "module" + i + ".py");
	const ten = await player.request("/p/1000", named);
	assert.equal(ten.status, 200, ten.html);
	assert.equal(JSON.parse(ten.html).output, "7\n");
	named.append("sources", new Blob([""]), "eleven.py");
	assert.equal((await player.request("/p/1000", named)).status, 400);
	console.log("PASS 10 个文件保留文件名和入口，11 个文件被拒绝");

	await draft("evaluation", {
		submission_type: "answers",
		policy: readFileSync("judge/presets/oi.yaml", "utf8"),
	});
	for (const key of ["interactor", "alternative", "main", "misses-zero", "gen"])
		await draft("delete_program", { key });
	await draft("point", { key: "2" }, { input_file: "positive.in", output_file: "positive.out" });
	const outputOnly = await draft("verify");
	const validation = await report(author, outputOnly);
	assert.equal(validation.passed, true, JSON.stringify(validation));
	await draft("publish", { report: outputOnly.split("/").pop()! });
	const v4 = String((await player.view("/p/1000", "problem")).p.published);
	const submitPage = await player.view("/p/1000/submit", "submit");
	assert.deepEqual(submitPage.answerCases, ["1", "2"]);
	await admin.post("/p/1000/access", { externalOpen: "1", tags: "基础" });
	const publicInput = await fetch(base + "/api/p/1000/inputs/" + v4 + "/1");
	assert.equal(await publicInput.text(), example("positive.in"));
	await player.post("/p/1000", { version: v4, code: "ignored" }, 400);
	async function answers(files: [string, Blob][], expected = 201) {
		const form = new FormData();
		for (const [name, data] of files) form.append("answers", data, name);
		const r = await player.request("/p/1000/answers/" + v4, form);
		assert.equal(r.status, expected, r.html);
		return expected === 201 ? "/submit/" + JSON.parse(r.html).submissionNumber : "";
	}
	const correct = new Blob([example("positive.out")]);
	const partial = await answers([["1.out", correct]]);
	assert.equal((await report(player, partial)).scoring?.score, 50);
	const both = await answers([
		["2.out", correct],
		["1.out", correct],
	]);
	assert.equal((await report(player, both)).verdict, "AC");
	await admin.post(both + "/rejudge", {});
	assert.equal((await report(player, both)).verdict, "AC");
	const archive = execFileSync(
		"python3",
		[
			"-c",
			"import io,sys,zipfile; b=io.BytesIO(); z=zipfile.ZipFile(b,'w',zipfile.ZIP_DEFLATED); data=sys.stdin.buffer.read(); z.writestr('2.out',data); z.writestr('1.out',data); z.close(); sys.stdout.buffer.write(b.getvalue())",
		],
		{ input: example("positive.out") },
	);
	const zipped = await answers([["submission.zip", new Blob([new Uint8Array(archive)])]]);
	assert.equal((await report(player, zipped)).verdict, "AC");
	await answers([["other.out", correct]], 400);
	await answers(
		[
			["1.out", correct],
			["1.out", correct],
		],
		400,
	);
	await answers([["submission.zip", new Blob(["invalid"])]], 400);
	const omitted = await answers([["2.out", new Blob(["-1"])]]);
	assert.equal((await report(player, omitted)).scoring?.score, 25);
	const rows = JSON.parse(
		String(
			one("SELECT result FROM jobs WHERE submission_number=?", Number(omitted.split("/").pop()))!
				.result,
		),
	).cases;
	assert.equal(rows[0].missingOutput, true);
	console.log("PASS 工作台发布答案题，公开输入、散文件与 ZIP 满分、缺交部分分和重评");
} finally {
	worker.kill();
	if (worker.exitCode === null && worker.signalCode === null) await once(worker, "exit");
	server.closeAllConnections();
	server.close();
	rmSync(process.env.OJ_HOME!, { recursive: true, force: true });
}
