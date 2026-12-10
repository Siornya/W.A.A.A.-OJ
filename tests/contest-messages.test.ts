// Run against the built frontend with an isolated database.
import assert from "node:assert/strict";
import { type Page } from "playwright";
import type { Pages } from "../src/types/page.ts";

import { testSite, testBrowser } from "./fixtures/site.ts";
import { test } from "vite-plus/test";

test("比赛公告、提问与答复权限", { tags: ["integration"] }, async () => {
	const {
		baseURL,
		store: { run, passwordHash },
	} = await testSite();
	const browser = await testBrowser();

	const pw = "contest-messages-test";
	const hash = passwordHash(pw);
	for (const name of ["admin", "captain", "mate", "solo"])
		run("INSERT INTO users(name,password,admin) VALUES(?,?,?)", name, hash, Number(name === "admin"));
	for (const cid of [1, 2]) {
		run("INSERT INTO contests(id,name,starts_at) VALUES(?,'测试赛',unixepoch()-60)", cid);
		run(
			"INSERT INTO contest_settings(contest,ends_at,freeze_minutes,external_open) VALUES(?,unixepoch()+3600,0,1)",
			cid,
		);
	}
	const { addContestProblems } = await import("./fixtures/contest-history.ts");
	addContestProblems(1, [1]);
	run("INSERT INTO contest_entries(contest,name) VALUES(1,'队甲'),(1,'队乙')");
	run("INSERT INTO contest_roster VALUES(1,1,2),(1,1,3),(1,2,4)");
	async function client(name?: string, timezoneId?: string) {
		const page = await browser.newPage({ baseURL, timezoneId });
		if (name) {
			const token = (await (await page.request.get("/api/account/login")).json()).token;
			assert.equal(
				(
					await page.request.post("/api/account/login", {
						form: { name, password: pw, token },
						maxRedirects: 0,
					})
				).status(),
				303,
			);
		}
		return page;
	}
	async function board(p: Page, cid = 1): Promise<Pages["contest"]> {
		return (await (await p.request.get("/api/contests/" + cid)).json()).data;
	}
	async function send(p: Page, form: Record<string, string>, cid = 1) {
		const token = (await (await p.request.get("/api/contests/" + cid)).json()).token;
		return (
			await p.request.post("/api/contests/" + cid + "/messages", {
				form: { ...form, token },
				maxRedirects: 0,
			})
		).status();
	}
	const [admin, cap, mate, solo, guest] = await Promise.all([
		client("admin", "America/New_York"),
		client("captain"),
		client("mate", "Asia/Shanghai"),
		client("solo"),
		client(),
	]);
	await admin.goto("/contests/1");
	await admin.getByText("发布公告", { exact: true }).click();
	await admin.getByLabel("公告标题").fill("开赛提醒");
	await admin.getByLabel("公告正文").fill("本场比赛允许携带纸质资料。");
	await admin.getByRole("button", { name: "发布到本场比赛" }).click();
	await admin.getByText("本场比赛允许携带纸质资料。", { exact: true }).waitFor();
	await cap.clock.install();
	run("UPDATE contests SET starts_at=unixepoch()+3600 WHERE id=1");
	await cap.goto("/contests/1");
	await cap.getByRole("heading", { name: "我的报名" }).waitFor();
	await guest.goto("/contests/1");
	await guest.getByRole("link", { name: "登录后报名" }).waitFor();
	run("UPDATE contests SET starts_at=unixepoch()-60 WHERE id=1");
	await cap.clock.fastForward(16000);
	await cap.getByRole("heading", { name: "我的报名" }).waitFor({ state: "hidden" });
	await guest.reload();
	await guest.getByRole("heading", { name: "测试赛", exact: true }).waitFor();
	assert.equal(await guest.getByRole("link", { name: "登录后报名" }).count(), 0);
	const messages = cap.getByRole("region", { name: "提问与公告" });
	await messages.getByRole("button", { name: "提问", exact: true }).click();
	await cap.getByRole("combobox", { name: "相关赛题" }).click();
	await cap.getByRole("option", { name: /^A · / }).click();
	await cap.getByLabel("问题内容").fill("队内疑问：距离包含端点吗？");
	assert.equal(await send(admin, { action: "announce", title: "计时提醒", body: "请留意截止时间。" }), 303);
	await cap.clock.fastForward(16000);
	await cap.keyboard.press("Escape");
	await cap.getByRole("status").filter({ hasText: "新公告 · 计时提醒" }).waitFor();
	await cap.getByRole("button", { name: "关闭", exact: true }).click();
	await messages.getByRole("button", { name: "提问", exact: true }).click();
	await cap.getByRole("dialog").getByRole("button", { name: "提交提问" }).click();
	await messages
		.getByRole("row")
		.filter({ hasText: "队内疑问：距离包含端点吗？" })
		.getByRole("cell", { name: "A", exact: true })
		.waitFor();
	const [q] = (await board(mate)).questions;
	assert.equal(q.position, 0);
	assert.equal((await board(solo)).questions.length, 0);
	assert.equal((await board(guest)).notices.length, 0);
	const privateReply = { action: "reply", scope: "team", question: String(q.id), answer: "两端均包含。" };
	assert.equal(await send(solo, privateReply), 403);
	assert.equal(await send(admin, privateReply, 2), 404);
	await admin.reload();
	const row = admin.getByRole("row").filter({ hasText: q.body });
	await row.getByText("答复", { exact: true }).click();
	await row.getByLabel("答复内容").fill(privateReply.answer);
	await row.getByRole("button", { name: "发送答复" }).click();
	await admin.getByText(privateReply.answer, { exact: true }).waitFor();
	run(
		"UPDATE contest_questions SET created=unixepoch('2026-04-30 16:04:05'), answered=unixepoch('2026-04-30 16:06:07') WHERE id=?",
		q.id,
	);
	await admin.reload();
	await row
		.filter({ hasText: /2026-04-30\s+12:04:05/ })
		.filter({ hasText: /2026-04-30\s+12:06:07/ })
		.waitFor();
	await mate.goto("/contests/1");
	await mate
		.getByRole("row")
		.filter({ hasText: q.body })
		.filter({ hasText: /2026-05-01\s+00:04:05/ })
		.filter({ hasText: /2026-05-01\s+00:06:07/ })
		.waitFor();
	assert.equal((await board(mate)).questions[0].answer, privateReply.answer);
	assert(!JSON.stringify(await board(solo)).includes(privateReply.answer));
	assert.equal(await send(cap, { action: "ask", body: "   " }), 400);
	assert.equal(await send(cap, { action: "ask", position: "1", body: "无效题号" }), 400);
	assert.equal(await send(cap, { action: "ask", body: "队内原文：请核实时间。" }), 303);
	const question = String((await board(admin)).questions[0].id);
	const clarify = { action: "reply", question, scope: "contest", answer: "结束时间以服务器为准。" };
	assert.equal(await send(admin, clarify), 303);
	assert.equal(await send(admin, clarify), 409);
	await cap.reload();
	await messages.getByText(clarify.answer, { exact: true }).waitFor();
	await solo.goto("/contests/1");
	const publicMessages = solo.getByRole("region", { name: "提问与公告" });
	await publicMessages.getByText(clarify.answer, { exact: true }).waitFor();
	assert.equal(await publicMessages.getByText("队内原文：请核实时间。", { exact: true }).count(), 0);
	const longNotice = "更正后的样例输出如下。\n" + "0123456789".repeat(80);
	assert.equal(await send(admin, { action: "announce", title: "样例更正", body: longNotice }), 303);
	await solo.reload();
	await publicMessages.getByText(longNotice, { exact: true }).waitFor();
	const other = await board(solo);
	assert.equal(other.notices.filter((n) => n.body === clarify.answer).length, 1);
	assert(!JSON.stringify(other).includes("队内原文"));
	assert.equal((await board(admin, 2)).notices.length, 0);
	const [problem] = (await board(cap)).problems;
	const submissionIds: number[] = [];
	for (const participant of [cap, solo]) {
		const token = (await (await participant.request.get("/api/contests/1")).json()).token;
		const endpoint = "/api/p/" + problem.id + "?contest=1";
		const response = await participant.request.post(endpoint, {
			form: { token, version: "1", language: "c", code: "int main(void) { return 0; }" },
			maxRedirects: 0,
		});
		assert.equal(response.status(), 303);
		submissionIds.push(Number(response.headers().location.split("/").at(-1)));
	}
	await admin.goto("/contests/1");
	await admin
		.getByRole("navigation", { name: "比赛详情" })
		.getByRole("link", { name: "提交", exact: true })
		.click();
	for (const id of submissionIds) {
		await admin.getByRole("link", { name: "#" + id, exact: true }).click();
		await admin.waitForURL(baseURL + "/submit/" + id);
		await admin.getByRole("heading", { name: "提交结果 #" + id, exact: true }).waitFor();
		await admin.goBack();
	}
	assert.deepEqual(submissionIds, [1, 2]);
	const [first] = (await board(mate)).jobs;
	await admin.goto("/jobs/" + first.id);
	await admin.waitForURL(baseURL + "/submit/" + submissionIds[0]);
	await admin.getByRole("heading", { name: "提交结果 #" + submissionIds[0], exact: true }).waitFor();
	await admin.goto("/jobs/1");
	await admin.getByRole("heading", { name: "验题报告 r1", exact: true }).waitFor();
	assert.deepEqual((await board(admin, 2)).jobs, []);
	assert.deepEqual((await board(guest)).jobs, []);
	assert.deepEqual(
		(await board(mate)).jobs.map((job) => job.submissionNumber),
		[submissionIds[0]],
	);
	assert.equal((await mate.request.get("/api/submit/" + submissionIds[1])).status(), 403);
	for (const status of ["pending", "cancelled"]) {
		run("INSERT OR REPLACE INTO registration_status VALUES(1,?)", status);
		assert.equal((await board(mate)).questions.length, 0);
		assert.equal((await board(mate)).notices.length, 0);
		assert.equal(await send(mate, { action: "ask", body: "继续提问" }), 403);
	}
	run("UPDATE contest_settings SET ends_at=unixepoch()-1 WHERE contest=1");
	assert.equal(await send(solo, { action: "ask", body: "赛后问题" }), 409);
});
