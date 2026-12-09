import { setTimeout as delay } from "node:timers/promises";
import { once } from "node:events";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import assert from "node:assert/strict";
import { strToU8, zipSync } from "fflate";
import type { Pages } from "../src/types/page.ts";
import os from "node:os";
import path from "node:path";

async function site() {
	process.env.OJ_HOME = mkdtempSync(path.join(os.tmpdir(), "waaa-browser-test-"));
	const { app } = await import("../server/web.ts");
	const { passwordHash, run } = await import("../server/store.ts");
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
			server.close();
			rmSync(process.env.OJ_HOME!, { recursive: true, force: true });
		},
	};
}
const fixture = process.env.OJ_TEST_URL ? undefined : await site();
const base = process.env.OJ_TEST_URL ?? fixture!.base;
if (process.argv.includes("--serve")) {
	console.log(base);
	await Promise.race([once(process, "SIGTERM"), once(process, "SIGINT")]);
	await fixture!.close();
} else {
	const { chromium } = await import("playwright");
	const browser = await chromium.launch();
	try {
		const page = await browser.newPage();
		await page.goto(base + "/account/login");
		await page.getByLabel("账号", { exact: true }).fill("author");
		await page.getByLabel("密码").fill("test-1234");
		await page.getByRole("button", { name: "确认" }).click();
		await page.getByRole("link", { name: "队伍", exact: true }).click();
		await page.getByText("创建队伍", { exact: true }).filter({ visible: true }).click();
		await page.getByLabel("队名", { exact: true }).fill("浏览器验收队");
		await page.getByRole("button", { name: "创建队伍", exact: true }).click();
		await page.getByRole("button", { name: "更改队名" }).click();
		await page.getByLabel("新队名").fill("   ");
		await page.getByRole("button", { name: "保存队名" }).click();
		await page.getByRole("dialog").getByRole("alert").waitFor();
		await page.getByLabel("新队名").fill("训练一队");
		await page.getByRole("button", { name: "保存队名" }).click();
		await page.getByRole("heading", { name: "训练一队" }).waitFor();
		await page.getByRole("link", { name: "我的队伍" }).click();
		await page.getByRole("link", { name: "训练一队" }).click();
		await page.getByRole("button", { name: "邀请", exact: true }).click();
		const teammate = page.getByLabel("队友账号");
		async function inviteTeammate(name: string) {
			await teammate.fill(name);
			const [response] = await Promise.all([
				page.waitForResponse(
					(r) =>
						r.request().method() === "POST" &&
						new URL(r.url()).pathname.startsWith("/api/teams/"),
				),
				page.getByRole("button", { name: "发送邀请" }).click(),
			]);
			return response.status();
		}
		const invalidInvite = await inviteTeammate("不存在的验收账号");
		assert.ok(invalidInvite >= 400 && invalidInvite < 500);
		await inviteTeammate("inviter");

		await page.getByRole("link", { name: "出题", exact: true }).click();
		await page.getByRole("button", { name: "新建题目" }).click();
		await page.waitForURL(/\/studio\/\d+$/);
		const studio = page.url();
		const form = (action: string) =>
			page
				.locator("form")
				.filter({ has: page.locator('input[name="action"][value="' + action + '"]') });
		const section = (name: string) =>
			page
				.getByRole("navigation", { name: "工作台章节" })
				.getByRole("link", { name, exact: true })
				.click();
		const openCases = async () => {
			await section("测试数据");
			await page.getByRole("link", { name: "评测测试点", exact: true }).click();
		};
		await section("题面");
		await form("statement").locator('[name="zh_title"]').fill("整数平方");
		await form("statement").locator('[name="zh_body"]').fill("输出 n 的平方。");
		await form("statement").locator('[name="zh_explanation"]').fill("七的平方是四十九。");
		await page.getByRole("button", { name: "English", exact: true }).click();
		await form("statement").locator('[name="en_explanation"]').fill("Seven squared equals forty-nine.");
		await form("statement").locator('[name="en_title"]').fill("Integer square");
		await section("测试数据");
		for (const [input, output] of [
			["7", "49"],
			["3", "9"],
		]) {
			await page.getByLabel("公共样例输入").fill(input);
			await page.getByLabel("公共样例输出").fill(output);
			await page.getByRole("button", { name: "添加样例" }).click();
		}
		await section("出题程序");
		for (const [role, file] of [
			["主标程", "main.cpp"],
			["输入校验器", "validator.cpp"],
			["预期错误解", "misses-zero.cpp"],
		]) {
			await form("program").getByRole("combobox", { name: "用途" }).click();
			await page.getByRole("option", { name: role, exact: true }).click();
			await form("program")
				.locator("[name=cpp]")
				.setInputFiles("tests/fixtures/integer-square/" + file);
			await Promise.all([
				page.waitForResponse((r) => r.request().method() === "POST" && r.url().includes("/program")),
				form("program").getByRole("button", { name: "加入程序列表" }).click(),
			]);
		}
		await form("program").getByRole("combobox", { name: "用途" }).click();
		await page.getByRole("option", { name: "其他正确解", exact: true }).click();
		await page.getByLabel("按文件名上传参考解").check();
		await form("program")
			.locator("input[name=sources]")
			.setInputFiles([
				{
					name: "solve.py",
					mimeType: "text/plain",
					buffer: Buffer.from("from helper import square\nprint(square(int(input())))"),
				},
				{
					name: "helper.py",
					mimeType: "text/plain",
					buffer: Buffer.from("def square(x): return x*x"),
				},
			]);
		await form("program").getByRole("button", { name: "加入程序列表" }).click();
		await openCases();
		await page.getByRole("group", { name: "添加方式" }).getByRole("button", { name: "导入 ZIP" }).click();
		await form("zip")
			.locator("[name=archive]")
			.setInputFiles({
				name: "cases.zip",
				mimeType: "application/zip",
				buffer: Buffer.from(zipSync({ "1.in": strToU8("17\n"), "2.in": strToU8("0\n") })),
			});
		await form("zip").locator("button").click();
		async function verify() {
			await section("验题与发布");
			await form("verify").locator("button").click();
			await page.waitForURL(/\/jobs\/\d+$/);
			const endpoint = base + "/api" + new URL(page.url()).pathname;
			const deadline = Date.now() + 120000;
			while (true) {
				const response = await page.request.get(endpoint);
				const { data }: { data: Pages["job"] } = await response.json();
				if (data.j.state === "done") {
					assert.equal(data.r.passed, true, JSON.stringify(data.r));
					break;
				}
				assert.ok(Date.now() < deadline, "验题任务超时");
				await delay(400);
			}
			await page.getByRole("link", { name: "返回工作台" }).click();
		}
		await verify();
		await form("publish").locator("button").click();
		await page.waitForURL(/\/p\/\d+$/);
		const published = page.url();
		const player = await browser.newPage();
		await player.goto(base + "/account/login");
		await player.getByLabel("账号", { exact: true }).fill("inviter");
		await player.getByLabel("密码").fill("test-1234");
		await player.getByRole("button", { name: "确认" }).click();
		const membership: Pages["teams"] = (await (await player.request.get(base + "/api/teams")).json())
			.data;
		assert.equal(membership.teams.find((team) => team.name === "训练一队")?.joined, 0);
		await player.getByRole("link", { name: "选项", exact: true }).click();
		const invite = await player.getByLabel("内部邀请码").inputValue();
		await player.getByRole("button", { name: "退出登录" }).click();
		await player.goto(base + "/account/register");
		await player.getByLabel("账号", { exact: true }).fill("player");
		await player.getByLabel("密码").fill("test-5678");
		await player.getByLabel("邀请码").fill(invite);
		await player.getByRole("button", { name: "确认" }).click();
		await player.getByRole("link", { name: "整数平方" }).click();
		await player.getByText("七的平方是四十九。", { exact: true }).waitFor();
		await player.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin: base });
		async function checkSample(index: number, kind: string, expected: string) {
			await player
				.getByRole("button", { name: "复制样例" + kind })
				.nth(index)
				.click();
			const copied = await player.evaluate<string>("navigator.clipboard.readText()");
			assert.equal(copied, expected);
		}
		await checkSample(0, "输入", "7");
		await checkSample(0, "输出", "49");
		await player.getByText("English", { exact: true }).click();
		await player.getByText("Integer square", { exact: true }).first().waitFor();
		await player.getByText("Seven squared equals forty-nine.", { exact: true }).waitFor();
		await checkSample(1, "输入", "3");
		await checkSample(1, "输出", "9");
		await player.getByText("输出 n 的平方。", { exact: true }).waitFor();
		await player.getByRole("link", { name: "提交代码" }).click();
		await player.locator("input[type=file]").setInputFiles("tests/fixtures/integer-square/main.cpp");
		const formUrl = player.url();
		await player.getByText("自测", { exact: true }).click();
		await player.getByLabel("标准输入").fill("7");
		await player.getByRole("button", { name: "运行自测" }).click();
		await player.getByText("49", { exact: true }).waitFor({ timeout: 120000 });
		assert.equal(player.url(), formUrl);
		await player.reload();
		assert.equal(await player.getByText("49", { exact: true }).count(), 0);
		await player.locator("input[type=file]").setInputFiles("tests/fixtures/integer-square/main.cpp");
		await player.getByRole("button", { name: "提交评测" }).click();
		await player.waitForURL(/\/submit\/\d+$/);
		await player.getByText("AC", { exact: true }).first().waitFor({ timeout: 120000 });
		await player.goto(published);
		await player.getByRole("link", { name: "提交代码" }).click();
		await player.getByRole("combobox", { name: "提交方式" }).click();
		await player.getByRole("option", { name: "按文件名上传", exact: false }).click();
		await player.locator("input[name=sources]").setInputFiles([
			{
				name: "main.cpp",
				mimeType: "text/plain",
				buffer: Buffer.from(
					'#include "square.h"\n#include <iostream>\nint main(){long long x;std::cin>>x;std::cout<<square(x);}',
				),
			},
			{
				name: "square.h",
				mimeType: "text/plain",
				buffer: Buffer.from("long long square(long long x){return x*x;}"),
			},
		]);
		await player.getByRole("button", { name: "提交评测" }).click();
		await player.waitForURL(/\/submit\/\d+$/);
		await player.getByText("AC", { exact: true }).first().waitFor({ timeout: 120000 });
		await page.goto(studio);
		await section("评测配置");
		const answers = page.getByRole("checkbox", { name: "提交答案题" });
		await answers.check();
		await verify();
		await form("publish").locator("button").click();
		await page.waitForURL(/\/p\/\d+$/);
		await player.goto(page.url());
		await player.getByRole("link", { name: "提交答案" }).click();
		await player.locator("input[name=answers]").setInputFiles([
			{ name: "1.out", mimeType: "application/octet-stream", buffer: Buffer.from("289\n") },
			{ name: "2.out", mimeType: "application/octet-stream", buffer: Buffer.from("0\n") },
		]);
		await player.getByRole("button", { name: "提交答案" }).click();
		await player.waitForURL(/\/submit\/\d+$/);
		await player.getByText("AC", { exact: true }).first().waitFor({ timeout: 120000 });
		console.log(
			"PASS Chromium 网页建题、双语预览、上传、自助发布、多文件参考解、多文件选手提交和答案文件提交 AC",
		);
	} finally {
		await browser.close();
		await fixture?.close();
	}
}
