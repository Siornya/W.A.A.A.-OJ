import { isPointNumber, type Draft } from "../shared/problem.ts";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { mkdirSync, readFileSync } from "node:fs";
import path from "node:path";

export const home = path.resolve(process.env.OJ_HOME || "instance");
mkdirSync(home, { recursive: true, mode: 0o700 });
export const db = new DatabaseSync(path.join(home, "oj.sqlite"));
db.exec("PRAGMA busy_timeout=15000; PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL;");
export function tx<T>(work: () => T, mode: "read" | "write" = "write"): T {
	db.exec(mode === "read" ? "BEGIN" : "BEGIN IMMEDIATE");
	try {
		const value = work();
		db.exec("COMMIT");
		return value;
	} catch (e) {
		db.exec("ROLLBACK");
		throw e;
	}
}
export const one = (sql: string, ...args: SQLInputValue[]) => db.prepare(sql).get(...args);
export const all = (sql: string, ...args: SQLInputValue[]) => db.prepare(sql).all(...args);
export const run = (sql: string, ...args: SQLInputValue[]) => db.prepare(sql).run(...args);
export const secret = tx(() => {
	const version = one("PRAGMA user_version")!.user_version;
	if (version === 0 && !one("SELECT 1 FROM sqlite_schema WHERE name NOT GLOB 'sqlite_*'"))
		db.exec(readFileSync(new URL("schema.sql", import.meta.url), "utf8"));
	else if (version !== 1) throw Error("数据库格式不匹配，请将 OJ_HOME 指向本站数据库或空目录");

	// DB MIGRATION：删除旧版个人资料表中的博客地址列 user_profiles.blog。
	if (one("SELECT 1 FROM pragma_table_info('user_profiles') WHERE name='blog'"))
		db.exec("ALTER TABLE user_profiles DROP COLUMN blog");

	// DB MIGRATION：为已有账号添加头像存储。
	db.exec(`CREATE TABLE IF NOT EXISTS user_avatars(
		user INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE, image BLOB NOT NULL)`);

	// DB MIGRATION：为缺少首页公告表的数据库创建 announcements 表。
	db.exec(`CREATE TABLE IF NOT EXISTS announcements(
		id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, body TEXT NOT NULL,
		published INTEGER NOT NULL DEFAULT (unixepoch()))`);

	// DB MIGRATION：保留已发布题目和已锁定赛题的旧题号。其余草稿在首次发布时编号。
	if (!one("SELECT 1 FROM pragma_table_info('problems') WHERE name='number'")) {
		db.exec(`ALTER TABLE problems ADD COLUMN number INTEGER;
			ALTER TABLE problems ADD COLUMN deleted INTEGER NOT NULL DEFAULT 0;
			UPDATE problems SET number=id WHERE published IS NOT NULL OR id IN (SELECT problem FROM contest_problems)`);
	}
	// DB MIGRATION：从已发布版本或未发布草稿继承难度和标签。
	if (!one("SELECT 1 FROM pragma_table_info('problems') WHERE name='difficulty'"))
		db.exec(`ALTER TABLE problems ADD COLUMN difficulty TEXT;
			ALTER TABLE problems ADD COLUMN tags TEXT NOT NULL DEFAULT '';
			UPDATE problems SET (difficulty,tags)=(
				SELECT json_extract(source,'$.difficulty'),coalesce(json_extract(source,'$.tags'),'')
				FROM (SELECT coalesce((SELECT data FROM versions WHERE id=problems.published),problems.draft) AS source)
			)`);
	// DB MIGRATION：删除题单后保留编号，旧链接始终指向已删除的题单。
	if (!one("SELECT 1 FROM pragma_table_info('problem_lists') WHERE name='deleted'"))
		db.exec(
			"ALTER TABLE problem_lists ADD COLUMN deleted INTEGER NOT NULL DEFAULT 0 CHECK(deleted IN (0,1))",
		);
	if (!one("SELECT 1 FROM pragma_table_info('contest_settings') WHERE name='show_details'"))
		db.exec(
			"ALTER TABLE contest_settings ADD COLUMN show_details TEXT CHECK(show_details IN ('none','first-failure','all'))",
		);
	// 已按旧规则公布的比赛保留历史成绩。
	if (!one("SELECT 1 FROM pragma_table_info('contest_settings') WHERE name='unfreeze_at'"))
		db.exec(`ALTER TABLE contest_settings ADD COLUMN unfreeze_at INTEGER;
			UPDATE contest_settings SET unfreeze_at=ends_at WHERE ends_at<=unixepoch() AND freeze_minutes>0`);
	db.exec(readFileSync(new URL("submission-feedback.sql", import.meta.url), "utf8"));
	db.exec(readFileSync(new URL("contest-messages.sql", import.meta.url), "utf8"));
	db.exec(`CREATE TABLE IF NOT EXISTS presentation_events(
		contest INTEGER NOT NULL REFERENCES contests(id) ON DELETE CASCADE,
		seq INTEGER NOT NULL, event TEXT NOT NULL, PRIMARY KEY(contest,seq)) WITHOUT ROWID`);
	db.exec(readFileSync(new URL("problem-numbering.sql", import.meta.url), "utf8"));
	// DB MIGRATION：自测仅在当前请求等待 worker 期间占用临时队列。
	db.exec(`CREATE TABLE IF NOT EXISTS selftests(
		token TEXT PRIMARY KEY, limits TEXT NOT NULL, payload TEXT NOT NULL,
		result TEXT, expires INTEGER NOT NULL)`);
	run("DELETE FROM selftests WHERE expires<=unixepoch()");
	// DB MIGRATION：已公开的提交保留原编号，后续仅正式提交分配新编号。
	if (!one("SELECT 1 FROM pragma_table_info('jobs') WHERE name='submission_number'")) {
		db.exec("ALTER TABLE jobs ADD COLUMN submission_number INTEGER");
		db.exec("UPDATE jobs SET submission_number=id WHERE kind='submit'");
	}
	db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS jobs_submission_number ON jobs(submission_number)
		WHERE submission_number IS NOT NULL;
		CREATE TRIGGER IF NOT EXISTS number_submission AFTER INSERT ON jobs WHEN NEW.kind='submit'
		BEGIN
			UPDATE jobs SET submission_number=(
				SELECT coalesce(max(submission_number),0)+1 FROM jobs WHERE submission_number IS NOT NULL
			) WHERE id=NEW.id;
		END;`);

	if (!one("SELECT 1 FROM settings"))
		run("INSERT INTO settings VALUES(?)", randomBytes(48).toString("hex"));
	return String(one("SELECT secret FROM settings")!.secret);
});
export function verifiedVersion(pid: number, rev: number, reportId: number | null) {
	const report = one(
		`SELECT j.id,j.state,j.verified FROM jobs j JOIN problems p ON p.id=j.problem
		WHERE j.problem=? AND p.rev=? AND j.rev=p.rev AND j.kind='verify' ORDER BY j.id DESC LIMIT 1`,
		pid,
		rev,
	);
	if (
		!report ||
		report.state !== "done" ||
		!report.verified ||
		(reportId !== null && report.id !== reportId)
	)
		reject("只能发布当前草稿最新且已通过的验题报告", 409);
	const verified = String(report.verified);
	if (!Object.keys((JSON.parse(verified) as Draft).cases).every(isPointNumber))
		reject("测试点编号须为正整数");
	const existing = one("SELECT id FROM versions WHERE report=?", report.id);
	if (existing) return Number(existing.id);
	return Number(
		run("INSERT INTO versions(problem,rev,data,report) VALUES(?,?,?,?)", pid, rev, verified, report.id)
			.lastInsertRowid,
	);
}
export function passwordHash(password: string, salt = randomBytes(16).toString("hex")) {
	return salt + ":" + scryptSync(password, salt, 64).toString("hex");
}
export function matches(password: string, hash: string) {
	return timingSafeEqual(Buffer.from(hash), Buffer.from(passwordHash(password, hash.split(":")[0])));
}
const icpcPolicy = readFileSync(new URL("../judge/presets/icpc.yaml", import.meta.url), "utf8");
export const blank = (): Draft => ({
	policy: icpcPolicy,
	default: "zh",
	zh: {},
	en: {},
	samples: [],
	time: 2,
	memory: 128,
	programs: {},
	cases: {},
});
export const fields = ["title", "background", "body", "input", "output", "explanation", "attachments"];
export function statementLanguage(d: Draft, requested: unknown) {
	return !d.singleStatement && (requested === "en" || requested === "zh") ? requested : d.default;
}
export function localized(d: Draft, lang: Draft["default"]) {
	const first = d[lang];
	return Object.fromEntries(fields.map((k) => [k, first[k] || d[d.default][k] || ""]));
}
export class ProblemError extends Error {
	status: number;
	constructor(status: number, message: string) {
		super(message);
		this.status = status;
	}
}
export function reject(message: string, status = 400): never {
	throw new ProblemError(status, message);
}
