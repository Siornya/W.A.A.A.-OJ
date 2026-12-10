import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, test } from "vite-plus/test";

test("创建、提升和重复授权保留账号凭据及各自的邀请码", ({ onTestFinished }) => {
	const home = mkdtempSync(path.join(tmpdir(), "waaa-admin-"));
	onTestFinished(() => rmSync(home, { recursive: true, force: true }));
	function admin(name: string, input = "", success = true) {
		const result = spawnSync(process.execPath, ["server/admin.ts", name], {
			env: { ...process.env, OJ_HOME: home },
			input,
			encoding: "utf8",
		});
		expect(result.status === 0, result.stderr).toBe(success);
	}
	admin("alice", "short", false);
	admin("alice", "first-password");
	const db = new DatabaseSync(path.join(home, "oj.sqlite"));
	onTestFinished(() => db.close());
	const original = db.prepare("SELECT password,admin FROM users WHERE name='alice'").get()!;
	expect(original.admin).toBe(1);
	const member = db.prepare("INSERT INTO users(name,password) VALUES('bob',?)").run(original.password);
	const codes = db.prepare("SELECT code,external_code FROM admin_invites ORDER BY owner");
	const assigned = codes.all();
	expect(assigned).toHaveLength(1);
	admin("bob");
	const promoted = codes.all();
	expect(promoted[0]).toEqual(assigned[0]);
	expect(new Set(promoted.flatMap((row) => [row.code, row.external_code])).size).toBe(4);
	db.exec("UPDATE users SET admin=0 WHERE name='bob'");
	admin("bob");
	admin("bob", "different-password");
	expect(codes.all()).toEqual(promoted);
	expect(db.prepare("SELECT id,password,admin FROM users WHERE name='bob'").get()).toEqual({
		id: member.lastInsertRowid,
		password: original.password,
		admin: 1,
	});
});
