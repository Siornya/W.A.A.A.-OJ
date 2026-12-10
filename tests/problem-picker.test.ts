import assert from "node:assert/strict";
import { testSite, testBrowser, submitLogin } from "./fixtures/site.ts";
import { test } from "vite-plus/test";

test("比赛与题单选题、访客可见范围和题单删除", { tags: ["integration"] }, async () => {
	const {
		baseURL,
		store: { run, all, blank, passwordHash },
	} = await testSite();
	const browser = await testBrowser();
	run("INSERT INTO users(id,name,password,admin) VALUES(1,'admin',?,1)", passwordHash("picker-pass"));
	for (const [index, title] of ["潮汐", "折线", "距离"].entries()) {
		const data = JSON.stringify({ ...blank(), zh: { title } });
		const id = index + 1;
		run("INSERT INTO problems(id,owner,rev,draft) VALUES(?,1,1,?)", id, data);
		const report = run(
			"INSERT INTO jobs(kind,problem,user,rev,payload,state,verified) VALUES('verify',?,1,1,?,'done',?)",
			id,
			data,
			data,
		).lastInsertRowid;
		const version = run(
			"INSERT INTO versions(problem,rev,data,report) VALUES(?,1,?,?)",
			id,
			data,
			report,
		);
		run("UPDATE problems SET published=? WHERE id=?", version.lastInsertRowid, id);
	}
	const page = await browser.newPage({ baseURL });
	await page.goto("/account/login");
	await submitLogin(page, "admin", "picker-pass");
	await page.waitForURL((url) => !url.pathname.startsWith("/account/login"));

	await page.goto("/p/1001");
	const difficulty = page.getByRole("combobox", { name: "难度" });
	const access = page.getByRole("combobox", { name: "开放范围" });
	const tags = page.getByRole("textbox", { name: "标签" });
	for (const [scope, level, labels] of [
		["对外开放", "简单", "模拟, 数学，模拟"],
		["仅内部成员", "未分级", ""],
	]) {
		await difficulty.click();
		await page.getByRole("option", { name: level }).click();
		await tags.fill(labels);
		await access.click();
		await page.getByRole("option", { name: scope }).click();
		await page.getByRole("button", { name: "保存设置" }).click();
		await page.getByRole("alert").filter({ hasText: "题目设置已保存" }).waitFor();
		await page.reload();
		assert.equal((await access.innerText()).trim(), scope);
		assert.equal((await difficulty.innerText()).trim(), level);
		assert.equal(await tags.inputValue(), labels ? "模拟，数学" : "");
		const filtered = await page.request.get("/api/problems", { params: { tag: "数学" } });
		assert.equal((await filtered.json()).data.total, labels ? 1 : 0);
	}

	for (const kind of ["比赛", "题单"]) {
		const contest = kind === "比赛";
		const route = contest ? "/contests" : "/lists";
		await page.goto(route);
		await page
			.locator("summary")
			.filter({ hasText: "创建" + kind })
			.click();
		await page.getByLabel(kind + "名称").fill("选题验收");
		if (contest) {
			const year = new Date().getFullYear() + 1;
			await page.getByLabel("开始时间").fill(year + "-06-01T10:00");
			await page.getByLabel("结束时间").fill(year + "-06-01T12:00");
		}
		const search = page.getByRole("combobox", { name: contest ? "搜索赛题" : "搜索题目" });
		for (const title of ["距离", "潮汐"]) {
			await search.fill(title[0]);
			await page.getByRole("option").filter({ hasText: title }).click();
		}
		await page.getByRole("button", { name: "创建" + kind, exact: true }).click();
		await page.waitForURL("**" + route + "/1");
		const table = contest ? "contest_problems" : "list_problems";
		assert.deepEqual(
			all("SELECT problem FROM " + table + " ORDER BY position").map((row) => row.problem),
			[3, 1],
		);
	}
	const token = (await (await page.request.get("/api/lists")).json()).token;
	const start = Math.floor(Date.now() / 1000) + 3600;
	const created = await page.request.post("/api/contests", {
		form: {
			token,
			name: "公开训练",
			starts: start,
			ends: start + 3600,
			problems: "1000",
			externalOpen: "1",
		},
		maxRedirects: 0,
	});
	assert.equal(created.status(), 303);
	await page.goto("/p/1000");
	await difficulty.click();
	await page.getByRole("option", { name: "中等" }).click();
	await tags.fill("几何");
	await page.getByRole("button", { name: "保存设置" }).click();
	await page.getByRole("alert").filter({ hasText: "题目设置已保存" }).waitFor();
	const invalid = await page.request.post("/api/p/1000/access", {
		form: { token, externalOpen: "1", difficulty: "挑战", tags: "模拟" },
	});
	assert.equal(invalid.status(), 409);
	const settings = (await (await page.request.get("/api/p/1000")).json()).data.info;
	assert.equal(settings.difficulty, "中等");
	assert.deepEqual(settings.tags, ["几何"]);
	assert.equal(settings.externalOpen, false);
	run("UPDATE problems SET external_open=1 WHERE number=1000");
	const guest = await browser.newPage({ baseURL });
	await guest.goto("/contests");
	await guest.getByRole("link", { name: "公开训练" }).waitFor();
	assert.equal(await guest.getByRole("link", { name: "选题验收" }).count(), 0);
	await guest.getByRole("link", { name: "公开训练" }).click();
	await guest.getByRole("heading", { name: "公开训练" }).waitFor();
	assert.equal((await guest.request.get("/api/contests/1")).status(), 404);
	await guest.getByRole("link", { name: "题库", exact: true }).click();
	await guest.getByRole("link", { name: "潮汐", exact: true }).waitFor();
	assert.equal(await guest.getByRole("link", { name: "折线", exact: true }).count(), 0);
	assert.equal((await guest.request.get("/api/p/1001")).status(), 404);
	for (const path of ["/lists", "/lists/1", "/history"]) {
		assert.equal((await guest.request.get("/api" + path)).status(), 401);
		await guest.goto(path);
		await guest.waitForURL("**/account/login?reason=required");
	}
	run("INSERT INTO users(name,password,external) VALUES('reader',?,1)", passwordHash("reader-pass"));
	await submitLogin(guest, "reader", "reader-pass");
	await guest.waitForURL("**/contests");
	await guest.getByRole("link", { name: "题单", exact: true }).click();
	await guest.getByRole("cell", { name: "公开", exact: true }).waitFor();
	await guest.getByRole("link", { name: "选题验收" }).click();
	await guest.getByRole("link", { name: "潮汐" }).waitFor();
	assert.equal(await guest.getByRole("link", { name: "距离" }).count(), 0);
	const readerToken = (await (await guest.request.get("/api/lists/1")).json()).token;
	const denied = await guest.request.post("/api/lists/1", {
		form: { token: readerToken, action: "delete", rev: 1 },
	});
	assert.equal(denied.status(), 403);
	await guest.close();

	await page.goto("/lists/1");
	const editList = page.getByText("编辑题单", { exact: true });
	await editList.click();
	const selected = page.locator("ol").getByRole("listitem");
	await selected.filter({ hasText: "潮汐" }).getByRole("button", { name: "删除" }).click();
	const search = page.getByRole("combobox", { name: "搜索题目" });
	await search.fill("P1001");
	await search.press("Escape");
	await search.press("ArrowDown");
	await search.press("Enter");
	await selected.filter({ hasText: "折线" }).getByRole("button", { name: "上移" }).click();
	await page.getByRole("button", { name: "保存题单" }).click();
	await page.getByRole("link", { name: "折线" }).waitFor();
	assert.deepEqual(await page.getByRole("table").getByRole("link").allTextContents(), ["折线", "距离"]);
	await editList.click();
	page.once("dialog", (dialog) => dialog.dismiss());
	await page.getByRole("button", { name: "删除题单" }).click();
	const stale = await page.request.post("/api/lists/1", { form: { token, action: "delete", rev: 0 } });
	assert.equal(stale.status(), 409);
	assert.equal((await (await page.request.get("/api/lists/1")).json()).data.problems.length, 2);
	page.once("dialog", (dialog) => dialog.accept());
	await page.getByRole("button", { name: "删除题单" }).click();
	await page.waitForURL("**/lists");
	await page.getByText("暂无可查看的题单").waitFor();
	assert.equal((await page.request.get("/api/lists/1")).status(), 404);
	assert.equal((await page.request.get("/api/p/1000")).status(), 200);
	const replacement = await page.request.post("/api/lists", {
		form: { token, title: "新题单", problems: "1000" },
		maxRedirects: 0,
	});
	assert.equal(replacement.status(), 303);
	assert.equal((await page.request.get("/api/lists/1")).status(), 404);
});
