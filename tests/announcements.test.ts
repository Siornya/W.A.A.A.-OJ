import assert from "node:assert/strict";

import { testSite, testBrowser, submitLogin } from "./fixtures/site.ts";
import { test } from "vite-plus/test";

test("公告发布、可见性与删除", { tags: ["integration"] }, async () => {
	const {
		baseURL,
		store: { run, passwordHash },
	} = await testSite();
	const browser = await testBrowser();

	run("INSERT INTO announcements(title,body) VALUES('场地通知','本次训练在机房举行。')");
	const password = "announcement-test";
	for (const [name, admin] of [
		["admin", 1],
		["reader", 0],
	] as const)
		run("INSERT INTO users(name,password,admin) VALUES(?,?,?)", name, passwordHash(password), admin);
	const admin = await browser.newPage({ baseURL });
	const reader = await browser.newPage({ baseURL });
	await admin.goto("/account/login");
	await submitLogin(admin, "admin", password);
	await admin.getByRole("link", { name: "主页", exact: true }).click();
	await admin.getByRole("button", { name: "发布公告", exact: true }).click();
	await admin.getByLabel("标题", { exact: true }).fill("周末训练安排");
	await admin.getByLabel("正文", { exact: true }).fill("   ");
	await admin.getByRole("button", { name: "发布", exact: true }).click();
	await admin.getByRole("alert").waitFor();
	await admin.getByLabel("正文", { exact: true }).fill("请在九点前完成报名。");
	await admin.getByRole("button", { name: "发布", exact: true }).click();
	await admin.getByRole("link", { name: "周末训练安排" }).click();
	await reader.goto("/");
	await reader.getByRole("link", { name: "周末训练安排" }).click();
	await reader.getByRole("heading", { name: "周末训练安排" }).waitFor();
	await reader.reload();
	await reader.getByText("请在九点前完成报名。").waitFor();
	await reader.getByRole("link", { name: "返回首页公告" }).click();
	await reader.getByRole("link", { name: "场地通知" }).waitFor();
	const api = reader.request;
	const session = async () => await (await api.get("/api/")).json();
	const id = (await session()).data.announcements.items[0].id;
	for (const name of ["", "reader"]) {
		if (name)
			await api.post("/api/account/login", {
				form: { name, password, token: (await session()).token },
			});
		const { token, user } = await session();
		assert.equal(user?.name ?? "", name);
		for (const action of ["publish", "delete"])
			assert.equal(
				(
					await api.post("/api/announcements", {
						form: { action, id, title: "未授权", body: "未授权", token },
					})
				).status(),
				403,
			);
		assert.deepEqual(
			(await session()).data.announcements.items.map((a: { title: string }) => a.title),
			["周末训练安排", "场地通知"],
		);
	}
	await admin.getByText("删除公告", { exact: true }).click();
	await admin.getByRole("button", { name: "确认删除" }).click();
	await admin.getByRole("link", { name: "场地通知" }).waitFor();
	assert.equal(await admin.getByRole("link", { name: "周末训练安排" }).count(), 0);
	assert.equal((await api.get("/api/announcements/" + id)).status(), 404);
	await reader.goto("/");
	await reader.getByRole("link", { name: "场地通知" }).click();
	await reader.getByText("本次训练在机房举行。").waitFor();
});
