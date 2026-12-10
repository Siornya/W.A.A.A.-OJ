import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { chromium, type Page } from "playwright";
import { onTestFinished, vi } from "vite-plus/test";

export async function testSite() {
	const home = mkdtempSync(path.join(tmpdir(), "waaa-test-"));
	onTestFinished(() => rmSync(home, { recursive: true, force: true }));
	vi.stubEnv("OJ_HOME", home);
	const store = await import("../../server/store.ts");
	onTestFinished(() => store.db.close());
	const { app } = await import("../../server/web.ts");
	const server = app.listen(0, "127.0.0.1");
	await once(server, "listening");
	onTestFinished(async () => {
		if (!server.listening) return;
		server.closeAllConnections();
		await new Promise<void>((resolve) => server.close(() => resolve()));
	});
	const address = server.address();
	assert(address && typeof address === "object");
	return { home, baseURL: "http://127.0.0.1:" + address.port, store, app, server };
}

export async function testBrowser() {
	const browser = await chromium.launch();
	onTestFinished(() => browser.close());
	return browser;
}

export async function submitLogin(page: Page, name: string, password: string) {
	await page.getByLabel("账号", { exact: true }).fill(name);
	await page.getByLabel("密码", { exact: true }).fill(password);
	await page.getByRole("button", { name: "确认" }).click();
}
