import { personalRating, settleRatings } from "./rating.ts";
import { open } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { pipeline } from "node:stream/promises";
import express, { type Request, type Response, type NextFunction } from "express";
import multer from "multer";
import sharp from "sharp";
import cookieSession from "cookie-session";
import { randomBytes } from "node:crypto";
import {
	contests,
	contestAccess,
	releaseContestProblems,
	reserved,
	finishedContests,
	problemAccessLocked,
	accessValue,
} from "./contests.ts";
import { teamsLists, versionTitle } from "./teams-lists.ts";
import { dist, logged, page, externalViewer } from "./pages.ts";
import { linkSync, mkdirSync, mkdtempSync, rmSync, unlinkSync } from "node:fs";
import path from "node:path";
import {
	difficulties,
	submissionLanguages,
	allowedSubmissionLanguages,
	type Draft,
} from "../shared/problem.ts";
import {
	all,
	blank,
	home,
	localized,
	statementLanguage,
	matches,
	one,
	passwordHash,
	ProblemError,
	reject,
	run,
	secret,
	tx,
	verifiedVersion,
} from "./store.ts";
import { archive, bounded, decode, edit, key, namedSources, pointNumber, zipSizeLimit } from "./data.ts";

import { loginRequiredPath } from "../shared/account.ts";
import { stagedDraft, stageEdit, commitDraft, studioDraft } from "./studio.ts";
import { receiveAnswers } from "./answers.ts";

export const app = express();
app.disable("x-powered-by");

app.use(express.static(dist, { index: false, redirect: false, dotfiles: "deny" }));
const routes = express.Router();
app.use(cookieSession({ name: "oj", keys: [secret], sameSite: "lax", httpOnly: true, maxAge: 7 * 86400000 }));
app.use(express.urlencoded({ extended: false, limit: "2mb", parameterLimit: 64 }));
function studioFields(fileSize: number) {
	return multer({
		defParamCharset: "utf8",
		storage: multer.memoryStorage(),
		limits: { files: 2, fileSize, fieldSize: 256 * 1024, parts: 64 },
	}).fields(["archive", "attachment", "cpp"].map((name) => ({ name, maxCount: 1 })));
}
const smallMultipart = studioFields(4 * 1024 ** 2);
const studioMultipart = studioFields(zipSizeLimit + 1);
const avatarMultipart = multer({
	storage: multer.memoryStorage(),
	limits: { files: 1, fileSize: 4 * 1024 ** 2, fields: 1, fieldSize: 256, parts: 3 },
}).single("avatar");
const codeMultipart = multer({
	defParamCharset: "utf8",
	preservePath: true,
	storage: multer.memoryStorage(),
	limits: { files: 10, fileSize: 256 * 1024 + 1, fieldSize: 256 * 1024, fields: 8, parts: 20 },
}).fields([
	{ name: "sources", maxCount: 10 },
	{ name: "cpp", maxCount: 1 },
]);
const streamsPoint = (req: Request) =>
	/^\/(?:api\/)?(?:studio\/\d+\/points|p\/\d+\/answers\/\d+)\/?$/.test(req.path);
app.use((req, res, next) => {
	if (/^\/(?:api\/)?studio\/\d+\/?$/.test(req.path)) return studioMultipart(req, res, next);
	if (/^\/(?:api\/)?options\/avatar\/?$/.test(req.path)) return avatarMultipart(req, res, next);
	return streamsPoint(req)
		? next()
		: /^\/(?:api\/)?(?:p\/\d+|studio\/\d+\/program)\/?$/.test(req.path)
			? codeMultipart(req, res, next)
			: smallMultipart(req, res, next);
});
app.use((req, res, next) => {
	// Each password hash has a fresh random salt. Its salt identifies the login
	// generation without putting a password verifier in the signed cookie.
	const user = req.session!.uid
		? one(
				"SELECT id,name,admin,author,external,EXISTS(SELECT 1 FROM user_avatars WHERE user=users.id) AS hasAvatar FROM users WHERE id=? AND substr(password,1,instr(password,':')-1)=?",
				req.session!.uid,
				req.session!.passwordSalt ?? "",
			)
		: null;
	if (req.session!.uid && !user) req.session = {};
	req.session!.token ??= randomBytes(24).toString("hex");
	if (
		req.method === "POST" &&
		(streamsPoint(req) ? req.get("X-CSRF-Token") : req.body?.token) !== req.session!.token
	)
		reject("表单令牌无效", 403);
	res.locals.session = req.session;
	res.locals.g = { user: user ?? null };
	res.set({
		"Cache-Control": "no-store",
		"X-Content-Type-Options": "nosniff",
		"Content-Security-Policy":
			"default-src 'self'; img-src 'self' data:; frame-ancestors 'none'; form-action 'self'",
	});
	next();
});
routes.use((req, res, next) => {
	if (!res.locals.g.user || !externalViewer(res)) return next();
	const path = req.path.replace(/\/$/, "");
	if (path === "" && (req.method === "GET" || req.method === "HEAD"))
		return res.redirect(302, req.baseUrl + "/contests");
	if (
		(path === "/problems" && (req.method === "GET" || req.method === "HEAD")) ||
		/^\/contests(?:\/|$)/.test(path) ||
		/^\/(?:teams|lists)(?:\/\d+)?$/.test(path) ||
		[
			"/help",
			"/profile",
			"/options",
			"/options/username",
			"/options/password",
			"/options/avatar",
			"/options/profile",
		].includes(path) ||
		/^\/account\/(login|register|logout)$/.test(path)
	)
		return next();
	// Problem handlers validate the contest, its snapshot, the roster and the submission window.
	if (
		/^\/p\/\d+(?:\/submit|\/attachments\/\d+\/[a-f0-9]+|\/inputs\/\d+\/[^/]+|\/answers\/\d+)?$/.test(path)
	)
		return next();
	const submission = /^\/submit\/(\d+)$/.exec(path);
	const job = /^\/jobs\/(\d+)(?:\/(?:state|events))?$/.exec(path);
	const jobId = submission ? submissionJobId(submission[1]) : job?.[1];
	if (
		jobId &&
		one(
			`SELECT 1 FROM jobs j JOIN problems p ON p.id=j.problem LEFT JOIN contest_jobs cj ON cj.job=j.id LEFT JOIN contest_entries e ON e.id=cj.entry LEFT JOIN contest_settings s ON s.contest=e.contest WHERE j.id=? AND j.kind='submit' AND (s.external_open=1 OR (cj.job IS NULL AND p.external_open=1))`,
			jobId,
		)
	)
		return next();
	reject("外部成员可访问对外开放的比赛和题目", 403);
});
routes.use((_req, _res, next) => {
	releaseContestProblems();
	settleRatings();
	next();
});
function problem(pid: number, res: Response, privateView = false) {
	const p = one("SELECT * FROM problems WHERE id=? AND deleted=0", pid) ?? reject("没有这道题", 404);
	if (privateView) {
		const uid = logged(res),
			u = res.locals.g.user;
		if (!u.admin && !(u.author && uid === p.owner)) reject("无权维护此题", 403);
	}
	return p;
}
function editableProblem(pid: number, res: Response) {
	const p = problem(pid, res, true);
	if (p.owner !== logged(res)) reject("只有题目创建人可以编辑", 403);
	return p;
}
function file(req: Request, name: string) {
	return (req.files as Record<string, Express.Multer.File[]> | undefined)?.[name]?.[0]?.buffer;
}
function draftOf(raw: unknown): Draft {
	return JSON.parse(String(raw));
}
function problemTags(tags: unknown) {
	if (typeof tags !== "string") return [];
	return [
		...new Set(
			tags
				.split(/[,，;；、\n]+/)
				.map((label) => label.trim())
				.filter(Boolean),
		),
	];
}
const publicJob =
	"id NOT IN (SELECT cj.job FROM contest_jobs cj JOIN contest_entries e ON e.id=cj.entry JOIN contest_settings s ON s.contest=e.contest WHERE s.ends_at>unixepoch())";
const countedSubmissions = `kind='submit' AND state='done' AND json_extract(result,'$.verdict') NOT IN ('JE','SE') AND ${publicJob}`;
function profileInfo(uid: number) {
	return one("SELECT motto,email FROM user_profiles WHERE user=?", uid) ?? { motto: "", email: "" };
}
routes.get("/profile", (_req, res) => {
	const uid = logged(res);
	page(res, "profile", {
		rating: personalRating(uid),
		info: profileInfo(uid),
		problems: all(
			`SELECT p.number AS id, p.difficulty,
				max(CASE WHEN j.state='done' AND json_extract(j.result,'$.verdict')='AC' THEN 1 ELSE 0 END) AS solved
			FROM jobs j JOIN problems p ON p.id=j.problem
			WHERE p.published IS NOT NULL AND j.user=? AND j.kind='submit' AND (?=0 OR p.external_open=1) GROUP BY p.id ORDER BY p.number`,
			uid,
			Number(externalViewer(res)),
		),
		contests: finishedContests(uid),
	});
});
routes.post(["/profile", "/options/profile"], (req, res) => {
	const uid = logged(res);
	const motto = bounded(req.body.motto).trim();
	const email = bounded(req.body.email).trim();
	if (motto.length > 120 || email.length > 254) reject("资料内容过长");
	if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) reject("邮箱格式无效");
	run(
		`INSERT INTO user_profiles(user,motto,email) VALUES(?,?,?)
		ON CONFLICT(user) DO UPDATE SET motto=excluded.motto,email=excluded.email`,
		uid,
		motto,
		email,
	);
	res.redirect(303, req.path.startsWith("/options/") ? "/options" : "/profile");
});
function accountName(value: unknown) {
	const name = bounded(value).trim();
	if (!name || name.length > 48) reject("用户名须为 1 至 48 个字符");
	return name;
}
routes.get("/options/avatar", (_req, res) => {
	const row = one("SELECT image FROM user_avatars WHERE user=?", logged(res));
	if (!row) reject("尚未设置头像", 404);
	res.type("image/webp").send(Buffer.from(row.image as Uint8Array));
});
routes.post("/options/avatar", async (req, res) => {
	const uid = logged(res);
	if (!req.file?.size) reject("请选择头像图片");
	let avatar: Buffer;
	try {
		const image = sharp(req.file.buffer, { limitInputPixels: 32_000_000, failOn: "warning" });
		const { format } = await image.metadata();
		if (!["jpeg", "png", "webp"].includes(format)) reject("请选择 JPG、PNG 或 WebP 图片");
		avatar = await image.rotate().resize(192, 192, { fit: "cover" }).webp().toBuffer();
	} catch (error) {
		if (error instanceof ProblemError) throw error;
		reject("无法读取图片，请选择有效且不超过 3200 万像素的图片");
	}
	run(
		"INSERT INTO user_avatars(user,image) VALUES(?,?) ON CONFLICT(user) DO UPDATE SET image=excluded.image",
		uid,
		avatar,
	);
	res.redirect(303, "/options");
});
routes.post("/options/username", (req, res) => {
	const uid = logged(res);
	const name = accountName(req.body.name);
	if (!run("UPDATE OR IGNORE users SET name=? WHERE id=?", name, uid).changes)
		reject("用户名已被使用", 409);
	res.json({ name });
});
routes.post("/options/password", (req, res) => {
	const uid = logged(res);
	const current = bounded(req.body.currentPassword);
	const next = bounded(req.body.newPassword);
	if (next.length < 8 || next.length > 256) reject("新密码须为 8 至 256 个字符");
	if (next !== req.body.confirmPassword) reject("两次输入的新密码不一致");
	const user = one("SELECT password FROM users WHERE id=?", uid);
	if (!user || current.length > 256 || !matches(current, String(user.password)))
		reject("当前密码不正确", 403);
	if (
		!run("UPDATE users SET password=? WHERE id=? AND password=?", passwordHash(next), uid, user.password)
			.changes
	)
		reject("密码已更改，请重新登录", 409);
	req.session = null;
	res.redirect(303, loginRequiredPath);
});
routes.post("/options/invites", (req, res) => {
	const uid = logged(res);
	if (!res.locals.g.user.admin) reject("只有管理员可以更改邀请码", 403);
	const invite = bounded(req.body.invite).trim();
	const externalInvite = bounded(req.body.externalInvite).trim();
	if (!invite || !externalInvite || invite.length > 128 || externalInvite.length > 128)
		reject("邀请码须为 1 至 128 个字符");
	if (invite === externalInvite) reject("内部和外部邀请码须不同");
	tx(() => {
		// Registration looks up both columns, so uniqueness must also hold across them.
		if (
			one(
				`SELECT 1 FROM admin_invites WHERE external_code=? OR code=?
			OR (owner<>? AND (code=? OR external_code=?))`,
				invite,
				externalInvite,
				uid,
				invite,
				externalInvite,
			)
		)
			reject("邀请码已被使用", 409);
		if (
			!run(
				"UPDATE admin_invites SET code=?,external_code=? WHERE owner=? AND code=? AND external_code=?",
				invite,
				externalInvite,
				uid,
				bounded(req.body.previousInvite),
				bounded(req.body.previousExternalInvite),
			).changes
		)
			reject("邀请码已更新，请刷新后再修改", 409);
	});
	res.redirect(303, "/options");
});
routes.get("/options", (_req, res) => {
	const user = res.locals.g.user;
	const codes = user?.admin
		? one(
				"SELECT code AS invite,external_code AS externalInvite FROM admin_invites WHERE owner=?",
				user.id,
			)
		: {};
	page(res, "options", { ...codes, info: user ? profileInfo(user.id) : undefined });
});
routes.get("/help", (_req, res) => page(res, "help", {}));
routes.use(contests, teamsLists);
function submissionJobId(number: string) {
	return one("SELECT id FROM jobs WHERE submission_number=?", number)?.id;
}
function submissionNumber(job: number | bigint) {
	return Number(one("SELECT submission_number FROM jobs WHERE id=?", job)!.submission_number);
}
function submissionHistory(uid: number, limit = -1) {
	return all(
		`SELECT j.id, j.submission_number AS submissionNumber, p.number AS problem, j.version, j.state, e.contest, strftime('%Y-%m-%dT%H:%M:%SZ', j.created) AS created,
				json_extract(j.result, '$.verdict') AS verdict, json_extract(j.result, '$.failedCase') AS failedCase, json_extract(j.result, '$.scoring.score') AS score,
				coalesce(nullif(json_extract(v.data, '$.' || json_extract(v.data, '$.default') || '.title'), ''),
					nullif(json_extract(v.data, '$.zh.title'), ''), nullif(json_extract(v.data, '$.en.title'), '')) AS title
			FROM jobs j JOIN problems p ON p.id=j.problem LEFT JOIN versions v ON v.id=j.version LEFT JOIN contest_jobs cj ON cj.job=j.id LEFT JOIN contest_entries e ON e.id=cj.entry
			WHERE j.user=? AND j.kind='submit' ORDER BY created DESC, j.id DESC LIMIT ?`,
		uid,
		limit,
	);
}
routes.get("/announcements/:id", (req, res) => {
	const announcement =
		one("SELECT id,title,body,published FROM announcements WHERE id=?", req.params.id) ??
		reject("公告不存在或已删除", 404);
	page(res, "announcement", announcement);
});
routes.post("/announcements", (req, res) => {
	if (!res.locals.g.user?.admin) reject("仅管理员可以管理公告", 403);
	const { action, id } = req.body;
	if (action === "delete") {
		if (!run("DELETE FROM announcements WHERE id=?", Number(id)).changes)
			reject("公告不存在或已删除", 404);
	} else if (action === "publish") {
		const title = bounded(req.body.title).trim();
		const body = bounded(req.body.body).trim();
		if (!title || title.length > 100 || !body || body.length > 10000)
			reject("请填写公告标题（最多 100 字）和正文（最多 10000 字）");
		run("INSERT INTO announcements(title,body) VALUES(?,?)", title, body);
	} else reject("未知公告操作");
	res.redirect(303, "/");
});
routes.get("/", (req, res) => {
	const uid = res.locals.g.user?.id;
	const external = Number(externalViewer(res));
	const now = Math.floor(Date.now() / 1000);
	const perPage = 5;
	const pages = Math.max(1, Math.ceil(Number(one("SELECT count(*) AS n FROM announcements")!.n) / perPage));
	const requested = Number(req.query.announcements);
	const current = Number.isSafeInteger(requested) ? Math.max(1, Math.min(pages, requested)) : 1;
	page(res, "home", {
		announcements: {
			items: all(
				"SELECT id,title,published FROM announcements ORDER BY published DESC,id DESC LIMIT ? OFFSET ?",
				perPage,
				(current - 1) * perPage,
			),
			page: current,
			pages,
		},
		now,
		contests: all(
			`SELECT c.id,c.name,c.starts_at AS start,s.ends_at AS end
			FROM contests c JOIN contest_settings s ON s.contest=c.id
			WHERE s.ends_at>? AND (?=0 OR s.external_open=1)
			ORDER BY c.starts_at,c.id LIMIT 3`,
			now,
			external,
		),
		problems: all(
			`SELECT p.number AS id,${versionTitle} AS title,p.difficulty
			FROM problems p JOIN versions v ON v.id=p.published
			WHERE ?=0 OR p.external_open=1 ORDER BY v.id DESC LIMIT 5`,
			external,
		),
		jobs: uid ? submissionHistory(uid, 4) : [],
	});
});
routes.get("/problems", (req, res) => {
	const value = (name: string) => (typeof req.query[name] === "string" ? req.query[name].trim() : "");
	const q = value("q"),
		keyword = q.toLowerCase(),
		tag = value("tag"),
		lang = value("lang");
	const uid = res.locals.g.user?.id ?? 0;
	const progress = uid && ["solved", "unsolved"].includes(value("progress")) ? value("progress") : "";
	const tags = new Set<string>();
	const items = [];
	const rows = all(
		`WITH submissions AS (
		SELECT problem, count(*) AS total, sum(json_extract(result,'$.verdict')='AC') AS accepted
		FROM jobs WHERE ${countedSubmissions}
		GROUP BY problem
	), mine AS (
		SELECT problem, max(id) AS latest_id,
			max(state='done' AND json_extract(result,'$.verdict')='AC') AS solved
		FROM jobs WHERE user=? AND kind='submit' GROUP BY problem
	)
	SELECT p.number AS id, json_extract(v.data,'$.zh.title') AS zh, json_extract(v.data,'$.en.title') AS en,
		json_extract(v.data,'$.default') AS defaultLang, p.tags, p.difficulty,
		s.total, s.accepted, mine.solved,
		CASE WHEN mine.solved THEN 'AC'
			WHEN latest.state='queued' THEN 'Queued'
			WHEN latest.state='running' THEN 'Running'
			ELSE json_extract(latest.result,'$.verdict') END AS personal_status,
		CASE WHEN NOT mine.solved THEN json_extract(latest.result,'$.failedCase') END AS failedCase,
		json_extract(latest.result,'$.scoring.score') AS score
	FROM problems p JOIN versions v ON v.id=p.published LEFT JOIN submissions s ON s.problem=p.id
	LEFT JOIN mine ON mine.problem=p.id LEFT JOIN jobs latest ON latest.id=mine.latest_id
	WHERE ?=0 OR p.external_open=1 ORDER BY p.number`,
		uid,
		Number(externalViewer(res)),
	);
	for (const row of rows) {
		const labels = problemTags(row.tags);
		for (const label of labels) tags.add(label);
		if (tag && !labels.includes(tag)) continue;
		if ((progress === "solved" && !row.solved) || (progress === "unsolved" && row.solved)) continue;
		const id = Number(row.id);
		if (
			/^p\d+$/i.test(q)
				? id !== Number(q.slice(1))
				: ![String(id), row.zh, row.en, ...labels].some((v) =>
						String(v ?? "")
							.toLowerCase()
							.includes(keyword),
					)
		)
			continue;
		const fallback = row.defaultLang === "en" ? row.en : row.zh;
		const title = String((lang === "en" ? row.en : lang === "zh" ? row.zh : fallback) || fallback || "");
		items.push({
			id,
			title,
			difficulty: row.difficulty,
			tags: labels,
			solved: Boolean(row.solved),
			personalStatus: row.personal_status,
			failedCase: row.failedCase,
			score: row.score,
			accepted: Number(row.accepted ?? 0),
			submissions: Number(row.total ?? 0),
		});
	}
	const size = 30,
		pages = Math.max(1, Math.ceil(items.length / size));
	const requested = Number(value("page"));
	const pageNumber = Number.isSafeInteger(requested) ? Math.min(pages, Math.max(1, requested)) : 1;
	page(res, "index", {
		q,
		tag,
		progress,
		lang,
		tags: [...tags].sort((a, b) => a.localeCompare(b, "zh")),
		total: items.length,
		pageNumber,
		pages,
		items: items.slice((pageNumber - 1) * size, pageNumber * size),
	});
});
routes.all("/account/:mode", (req, res) => {
	const mode = req.params.mode;
	if (!["login", "register", "logout"].includes(String(mode))) reject("无此操作", 404);
	if (req.method === "GET")
		return page(res, "account", {
			mode,
			loginRequired: mode === "login" && req.query.reason === "required",
		});
	if (req.method !== "POST") reject("方法无效", 405);
	if (mode === "logout") {
		req.session = null;
		return res.redirect(303, "/");
	}
	const name = accountName(req.body.name),
		password = bounded(req.body.password);
	if (password.length > 256) reject("密码长度无效");
	const destination = tx(() => {
		if (mode === "register") {
			if (password.length < 8) reject("密码至少 8 位");
			const code = bounded(req.body.invite ?? "").trim();
			const invite =
				one(
					`SELECT 0 AS external FROM admin_invites i JOIN users u ON u.id=i.owner WHERE i.code=? AND u.admin=1
				UNION ALL SELECT 1 FROM admin_invites i JOIN users u ON u.id=i.owner WHERE i.external_code=? AND u.admin=1`,
					code,
					code,
				) ?? reject("邀请码无效");
			if (one("SELECT id FROM users WHERE name=?", name)) reject("账号已存在", 409);
			run(
				"INSERT INTO users(name,password,external) VALUES(?,?,?)",
				name,
				passwordHash(password),
				invite.external,
			);
		}
		const u = one("SELECT * FROM users WHERE name=?", name);
		if (!u || !matches(password, String(u.password))) reject("账号或密码错误", 403);
		req.session = {
			uid: u.id,
			passwordSalt: String(u.password).split(":")[0],
			token: randomBytes(24).toString("hex"),
		};
		return u.external && !u.admin ? "/contests" : "/";
	});
	res.redirect(303, destination);
});
routes.all("/admin", (req, res) => {
	logged(res);
	if (!res.locals.g.user?.admin) reject("需要管理员权限", 403);
	if (req.method === "GET")
		return page(res, "admin", {
			users: all("SELECT id,name,admin,(admin OR author) AS author,external FROM users"),
		});
	if (req.method !== "POST") reject("方法无效", 405);
	const f = req.body;
	if (f.action !== "grant" && f.action !== "remove") reject("未知操作");
	if (
		!run("UPDATE users SET author=? WHERE id=? AND admin=0", Number(f.action === "grant"), f.uid).changes
	) {
		if (!one("SELECT 1 FROM users WHERE id=?", f.uid)) reject("成员不存在", 404);
		reject(f.action === "remove" ? "不能撤销管理员的出题权限" : "管理员已拥有出题权限", 409);
	}
	res.redirect(303, "/admin");
});
function authorId(res: Response) {
	const uid = logged(res);
	if (!res.locals.g.user.admin && !res.locals.g.user.author) reject("需要出题权限", 403);
	return uid;
}
routes.get("/studio", (_req, res) => {
	const uid = authorId(res);
	page(res, "author", {
		problems: all(
			`SELECT id,number,rev,owner=? AS canEdit, modified_at AS modifiedAt, coalesce(nullif(json_extract(draft, '$.' || json_extract(draft,'$.default') || '.title'), ''), nullif(json_extract(draft,'$.zh.title'), ''), nullif(json_extract(draft,'$.en.title'), ''), '未命名题目') AS title
			FROM problems WHERE deleted=0 AND (owner=? OR ?) ORDER BY id DESC`,
			uid,
			uid,
			res.locals.g.user.admin,
		),
	});
});
routes.post("/problems", (req, res) => {
	const uid = authorId(res);
	const id = run(
		"INSERT INTO problems(owner,rev,draft,modified_at) VALUES(?,1,?,unixepoch())",
		uid,
		JSON.stringify(blank()),
	).lastInsertRowid;
	res.redirect(303, "/studio/" + id);
});
routes.post("/studio/:pid/delete", (req, res) => {
	tx(() => {
		const p = problem(Number(req.params.pid), res, true);
		if (p.number || p.published) reject("已发布或已用于比赛的题目不能删除", 409);
		if (String(p.rev) !== req.body.rev) reject("草稿已更新，请刷新后再删除", 409);
		run("DELETE FROM studio_stages WHERE problem=?", p.id);
		run("DELETE FROM studio_commits WHERE problem=?", p.id);
		run("UPDATE problems SET deleted=1,draft='{}' WHERE id=?", p.id);
	});
	res.redirect(303, "/studio");
});
routes.get("/studio/:pid", (req, res) => {
	const p = problem(Number(req.params.pid), res, true);
	page(res, "studio", {
		canEdit: p.owner === logged(res),
		p: {
			id: p.id,
			number: p.number,
			rev: p.rev,
			published: p.published,
			revision: one("SELECT count(*) AS n FROM jobs WHERE problem=? AND kind='verify'", p.id)!.n,
		},
		d: studioDraft(draftOf(p.draft)),
		submissions: all(
			"SELECT id,submission_number AS submissionNumber,state,json_extract(result,'$.verdict') AS verdict, json_extract(result,'$.failedCase') AS failedCase, json_extract(result,'$.scoring.score') AS score, version IS NOT NULL AS material FROM jobs WHERE kind='submit' AND problem=? ORDER BY id DESC LIMIT 30",
			p.id,
		),
		trialReports: all(
			`SELECT id, json_extract(payload,'$.trialPoint') AS point
			FROM jobs WHERE problem=? AND kind='trial' ORDER BY id DESC LIMIT 30`,
			p.id,
		),
		reports: all(
			"SELECT id,rev,row_number() OVER (ORDER BY id) AS revision,state,json_extract(result,'$.verdict') AS verdict, verified IS NOT NULL AS passed FROM jobs WHERE problem=? AND kind='verify' ORDER BY id DESC LIMIT 30",
			p.id,
		),
	});
});
routes.get("/studio/:pid/points/:id/:part", async (req, res) => {
	const pid = Number(req.params.pid);
	const p = problem(pid, res, true);
	const stage = typeof req.query.stage === "string" ? req.query.stage : "";
	if (!stage && String(p.rev) !== req.query.rev) reject("草稿已更新，请刷新", 409);
	const part = req.params.part;
	if (part !== "in" && part !== "out") reject("文件不存在", 404);
	const id = key(req.params.id);
	const point = draftOf(
		stagedDraft({ id: pid, rev: Number(req.query.rev), draft: String(p.draft) }, logged(res), stage),
	).cases[id];
	if (!point || point.source === "generated") reject("草稿没有该测试文件", 404);
	const ref = part === "in" ? point.inFile : point.outFile;
	const filename = id + "." + part;
	const preview = req.query.preview === "1";
	const limit = 4096;
	if (ref) {
		const location = path.join(home, "points", ref);
		if (!preview) return res.download(location, filename);
		const file = await open(location, "r");
		try {
			const bytes = Buffer.alloc(limit + 1);
			const { bytesRead } = await file.read(bytes, 0, bytes.length, 0);
			return res.json({
				text: bytes.toString("utf8", 0, Math.min(limit, bytesRead)),
				truncated: bytesRead > limit,
			});
		} finally {
			await file.close();
		}
	}
	const content = point[part];
	if (content === undefined) reject("文件不存在", 404);
	const bytes = Buffer.from(content);
	if (preview) return res.json({ text: bytes.toString("utf8", 0, limit), truncated: bytes.length > limit });
	res.attachment(filename).send(bytes);
});
const pointFileLimit = 10 * 1024 ** 2;
const pointFileSizeError = "单点上传每个文件最多 10 MiB";
const pointFiles = multer({
	storage: multer.diskStorage({
		destination(req, _file, done) {
			const dir = path.join(home, "points", String(Number(req.params.pid)));
			try {
				mkdirSync(dir, { recursive: true, mode: 0o700 });
				done(null, dir);
			} catch (e) {
				done(e as Error, dir);
			}
		},
		filename(_req, _file, done) {
			done(null, randomBytes(16).toString("hex"));
		},
	}),
	limits: { files: 2, fileSize: pointFileLimit + 1, fieldSize: 1024, fields: 4, parts: 7 },
}).fields([
	{ name: "input_file", maxCount: 1 },
	{ name: "output_file", maxCount: 1 },
]);
routes.post(
	"/studio/:pid/points",
	(req, res, next) => {
		editableProblem(Number(req.params.pid), res);
		next();
	},
	(req, res, next) =>
		pointFiles(req, res, (err) =>
			next(
				err instanceof multer.MulterError && err.code === "LIMIT_FILE_SIZE"
					? new ProblemError(413, pointFileSizeError)
					: err,
			),
		),
	(req, res) => {
		const pid = Number(req.params.pid);
		const uploads = req.files as Record<string, Express.Multer.File[]>;
		try {
			const pending = tx(() => {
				res.locals.g.user = one("SELECT id,author,admin FROM users WHERE id=?", logged(res));
				const problemRow = editableProblem(pid, res);
				if (String(problemRow.rev) !== req.body.rev)
					reject("草稿已在另一个窗口更新，本页修改仍保留", 409);
				const id = pointNumber(req.body.key);
				const base = { id: pid, rev: Number(problemRow.rev), draft: String(problemRow.draft) };
				const d = draftOf(
					stagedDraft(
						base,
						logged(res),
						typeof req.query.stage === "string" ? req.query.stage : "",
					),
				);
				if (id in d.cases && req.body.replace !== "on") reject("同编号测试点需要明确替换", 409);
				const input = uploads.input_file?.[0] ?? reject("请选择输入文件");
				const output = uploads.output_file?.[0];
				if (input.size > pointFileLimit || (output && output.size > pointFileLimit))
					reject(pointFileSizeError, 413);
				d.cases[id] = {
					source: req.body.source === "manual" ? "manual" : "upload",
					inFile: pid + "/" + input.filename,
					inBytes: input.size,
					...(output && { outFile: pid + "/" + output.filename, outBytes: output.size }),
				};
				for (const f of [input, output])
					if (f) run("INSERT INTO point_files(ref) VALUES(?)", pid + "/" + f.filename);
				const cases = Object.values(d.cases);
				if (
					cases.length > 200 ||
					cases.reduce(
						(sum, p) =>
							sum +
							(p.inBytes ?? Buffer.byteLength(p.in ?? "")) +
							(p.outBytes ?? Buffer.byteLength(p.out ?? "")),
						0,
					) >
						20 * 1024 ** 3
				)
					reject("每题限 200 个点、20 GiB 数据");
				return stageEdit(base, logged(res), d);
			});
			res.json(pending);
		} catch (e) {
			for (const f of Object.values(uploads).flat()) unlinkSync(f.path);
			throw e;
		}
	},
);
routes.post(["/studio/:pid", "/studio/:pid/program"], async (req, res) => {
	const pid = Number(req.params.pid),
		f = req.body;
	editableProblem(pid, res);
	if (req.path.replace(/\/$/, "").endsWith("/program") && f.action !== "program") reject("操作无效");
	const zip = f.action === "zip" ? await archive(file(req, "archive") ?? reject("请选择 ZIP")) : undefined;
	const dest = tx(() => {
		// Re-read authorization and revision after asynchronous ZIP decompression.
		res.locals.g.user = one("SELECT id,author,admin FROM users WHERE id=?", logged(res));
		const p = editableProblem(pid, res);
		const uid = logged(res);
		const base = { id: pid, rev: Number(p.rev), draft: String(p.draft) };
		const staging = req.query.edit === "stage";
		const committing =
			!staging && (f.action === "commit" || f.action === "verify" || f.action === "trial");
		const operation = f.action === "trial" ? JSON.stringify(["trial", f.point]) : f.action;
		if (committing) {
			if (typeof f.request !== "string" || !/^[a-zA-Z0-9-]{16,64}$/.test(f.request))
				reject("请求标识无效");
			const previous = one(
				"SELECT base,action,stage,destination FROM studio_commits WHERE problem=? AND owner=? AND token=?",
				pid,
				uid,
				f.request,
			);
			if (previous) {
				if (
					String(previous.base) !== f.rev ||
					previous.action !== operation ||
					previous.stage !== (req.query.stage ?? "")
				)
					reject("请求标识已使用", 409);
				return String(previous.destination);
			}
		}
		if (String(p.rev) !== f.rev) reject("草稿已在另一个窗口更新，本页修改仍保留", 409);
		const raw = stagedDraft(base, uid, typeof req.query.stage === "string" ? req.query.stage : "");
		if (committing) {
			let dest: string;
			if (f.action === "trial") {
				const draft = draftOf(raw),
					point = pointNumber(f.point);
				if (!draft.cases[point]) reject("测试点不存在");
				const job = run(
					"INSERT INTO jobs(kind,problem,user,rev,payload) VALUES('trial',?,?,?,?)",
					pid,
					uid,
					p.rev,
					JSON.stringify({ ...draft, trialPoint: point }),
				);
				dest = "/jobs/" + job.lastInsertRowid;
			} else dest = commitDraft(base, uid, raw, f.action === "verify");
			run(
				"INSERT INTO studio_commits VALUES(?,?,?,?,?,?,?)",
				pid,
				uid,
				f.request,
				base.rev,
				typeof req.query.stage === "string" ? req.query.stage : "",
				operation,
				dest,
			);
			return dest;
		}
		const d = draftOf(raw);
		if (!staging && f.action === "publish") {
			if (!p.published && reserved(pid)) reject("赛题将在比赛结束后自动公开", 409);
			const version = verifiedVersion(pid, Number(p.rev), Number(f.report) || -1);
			run("UPDATE problems SET modified_at=unixepoch(),published=? WHERE id=?", version, pid);
			return "/p/" + one("SELECT number FROM problems WHERE id=?", pid)!.number;
		}

		const files = Object.fromEntries(Object.entries(req.files ?? {}).map(([k, v]) => [k, v[0]]));
		edit(d, f, files, zip, (req.files as Record<string, Express.Multer.File[]> | undefined)?.sources);
		return stageEdit(base, uid, d);
	});
	if (typeof dest !== "string") res.json(dest);
	else if (req.query.response === "json") res.json({ destination: dest });
	else res.redirect(303, dest);
});
routes.get("/studio/:pid/preview", (req, res) => {
	const p = problem(Number(req.params.pid), res, true),
		d = draftOf(p.draft);
	const lang = statementLanguage(d, req.query.lang);
	page(res, "problem", {
		lang,
		singleStatement: d.singleStatement,
		p: { id: p.id, number: p.number, published: p.published },
		d: {
			time: d.time,
			memory: d.memory,
			publicFiles: d.publicFiles ?? [],
			samples: d.samples,
			...(d.submissionType === "answers" && { answerCases: Object.keys(d.cases).sort() }),
		},
		t: localized(d, lang),
		preview: true,
	});
});
function publicProblemId(value: unknown) {
	return Number(
		one("SELECT id FROM problems WHERE number=?", Number(value))?.id ?? reject("没有这道题", 404),
	);
}
routes.post("/p/:pid/access", (req, res) => {
	if (!res.locals.g.user?.admin) reject("只有管理员可以管理题目设置", 403);
	const pid = publicProblemId(req.params.pid);
	tx(() => {
		const { difficulty, tags, externalOpen } = req.body;
		if (externalOpen !== undefined && problemAccessLocked(pid))
			reject("对外比赛结束前，赛题开放范围由比赛统一决定", 409);
		const p =
			one(
				"SELECT difficulty,tags,external_open FROM problems WHERE id=? AND deleted=0 AND published IS NOT NULL",
				pid,
			) ?? reject("没有这道题", 404);
		if (difficulty === undefined && tags === undefined && externalOpen === undefined)
			reject("缺少题目设置");
		if (difficulty !== undefined && difficulty !== "" && !difficulties.includes(difficulty))
			reject("难度无效");
		run(
			"UPDATE problems SET difficulty=?,tags=?,external_open=? WHERE id=?",
			difficulty === undefined ? p.difficulty : difficulty || null,
			tags === undefined ? p.tags : problemTags(bounded(tags)).join("，"),
			externalOpen === undefined ? p.external_open : accessValue(externalOpen),
			pid,
		);
	});
	res.redirect(303, "/p/" + req.params.pid);
});
routes.get(["/p/:pid", "/p/:pid/submit"], (req, res) => {
	const p = problem(publicProblemId(req.params.pid), res);
	const submitting = req.path.replace(/\/$/, "").endsWith("/submit");
	if (submitting) logged(res);
	const contest = contestAccess(req.query.contest, Number(p.id), res, submitting);
	if (contest) p.published = contest.version;
	if (!p.published) reject("题目未发布", 404);
	const d = draftOf(one("SELECT data FROM versions WHERE id=?", p.published)!.data);
	const lang = statementLanguage(d, req.query.lang);
	const t = localized(d, lang);
	const summary = {
		id: p.number,
		published: p.published,
		contest: contest?.id,
		archive: contest?.archive,
		canSubmit: contest?.canSubmit,
	};
	if (submitting) {
		if (req.query.version !== undefined && req.query.version !== String(p.published))
			reject("题目已更新，请返回题目刷新后再提交", 409);
		const languages = allowedSubmissionLanguages(d);
		return page(res, "submit", {
			p: summary,
			title: t.title,
			lang,
			languages,
			...(d.submissionType === "answers" && { answerCases: Object.keys(d.cases).sort() }),
		});
	}
	page(res, "problem", {
		lang,
		singleStatement: d.singleStatement,
		p: summary,
		info: contest
			? undefined
			: {
					provider: one("SELECT name FROM users WHERE id=?", p.owner)?.name ?? null,
					difficulty: p.difficulty,
					...(res.locals.g.user?.admin && {
						externalOpen: !!p.external_open,
						accessLocked: problemAccessLocked(Number(p.id)),
					}),
					tags: problemTags(p.tags),
					...one(
						`SELECT count(*) AS submissions, count(*) FILTER (WHERE json_extract(result,'$.verdict')='AC') AS accepted
				FROM jobs WHERE problem=? AND ${countedSubmissions}`,
						p.id,
					),
				},
		d: {
			time: d.time,
			memory: d.memory,
			publicFiles: d.publicFiles ?? [],
			samples: d.samples,
			...(d.submissionType === "answers" && { answerCases: Object.keys(d.cases).sort() }),
		},
		t,
		recent: contest
			? []
			: res.locals.g.user
				? all(
						`SELECT id, submission_number AS submissionNumber, state, strftime('%Y-%m-%dT%H:%M:%SZ', created) AS created, json_extract(result,'$.verdict') AS verdict, json_extract(result,'$.failedCase') AS failedCase, json_extract(result,'$.scoring.score') AS score FROM jobs
			WHERE user=? AND problem=? AND kind='submit' ORDER BY id DESC LIMIT 5`,
						res.locals.g.user.id,
						p.id,
					)
				: [],
	});
});
function publishedAnswers(pid: number, version: string, res: Response, req: Request) {
	const p = problem(pid, res);
	const contest = contestAccess(req.query.contest, pid, res, req.method === "POST");
	if (contest) p.published = contest.version;
	if (!p.published || String(p.published) !== version) reject("题目已更新或不存在", 409);
	const v = one("SELECT data,rev FROM versions WHERE id=?", p.published)!;
	const draft = draftOf(v.data);
	if (draft.submissionType !== "answers") reject("此题不接受答案文件", 404);
	return { draft, rev: v.rev, contest };
}
routes.get(["/p/:pid/attachments/:version/:digest", "/studio/:pid/attachments/:digest"], (req, res) => {
	const preview = req.path.startsWith("/studio/");
	const pid = preview ? Number(req.params.pid) : publicProblemId(req.params.pid);
	const p = problem(pid, res, preview);
	let raw = p.draft;
	if (!preview) {
		const version = contestAccess(req.query.contest, pid, res)?.version ?? p.published;
		if (!version || String(version) !== req.params.version) reject("附件版本不可访问", 404);
		raw =
			one("SELECT data FROM versions WHERE id=? AND problem=?", version, pid)?.data ??
			reject("附件版本不存在", 404);
	}
	const file = draftOf(raw).publicFiles?.find(
		(a) => a.digest === req.params.digest && a.name === req.query.name,
	);
	if (!file) reject("附件不存在", 404);
	const blob = one("SELECT bytes FROM attachment_blobs WHERE digest=?", file.digest);
	if (!blob) reject("附件不存在", 404);
	res.attachment(file.name)
		.type("application/octet-stream")
		.send(Buffer.from(blob.bytes as Uint8Array));
});
routes.get("/p/:pid/inputs/:version/:key", (req, res) => {
	const { draft } = publishedAnswers(publicProblemId(req.params.pid), req.params.version, res, req);
	const id = key(req.params.key);
	const point = draft.cases[id] ?? reject("测试点不存在", 404);
	if (point.inFile) return res.download(path.join(home, "points", point.inFile), id + ".in");
	res.attachment(id + ".in").send(Buffer.from(point.in ?? ""));
});
routes.post("/p/:pid/answers/:version", async (req, res) => {
	const uid = logged(res),
		pid = publicProblemId(req.params.pid),
		version = req.params.version;
	const { draft } = publishedAnswers(pid, version, res, req);
	const dir = path.join(home, "points", String(pid));
	mkdirSync(dir, { recursive: true, mode: 0o700 });
	const temp = mkdtempSync(path.join(dir, "upload-"));
	const linked: string[] = [];
	try {
		const files = await receiveAnswers(req, res, temp, Object.keys(draft.cases));
		const id = tx(() => {
			const { rev, contest } = publishedAnswers(pid, version, res, req);
			const answers: Record<string, { outFile: string }> = Object.create(null);
			for (const [name, file] of files) {
				const ref = pid + "/" + path.basename(file);
				const destination = path.join(home, "points", ref);
				linkSync(file, destination);
				linked.push(destination);
				run("INSERT INTO point_files(ref) VALUES(?)", ref);
				answers[name.slice(0, -4)] = { outFile: ref };
			}
			const job = run(
				"INSERT INTO jobs(kind,problem,user,rev,version,payload) VALUES('submit',?,?,?,?,?)",
				pid,
				uid,
				rev,
				Number(version),
				JSON.stringify({ answers }),
			).lastInsertRowid;
			if (contest) run("INSERT INTO contest_jobs VALUES(?,?)", job, contest.entry);
			return job;
		});
		linked.length = 0;
		res.status(201).json({ job: Number(id), submissionNumber: submissionNumber(id) });
	} finally {
		for (const f of linked) unlinkSync(f);
		rmSync(temp, { recursive: true, force: true });
	}
});
routes.post("/p/:pid", async (req, res) => {
	const uid = logged(res);
	const queued = tx(() => {
		const p = problem(publicProblemId(req.params.pid), res);
		const contest = contestAccess(req.query.contest, Number(p.id), res, true);
		if (contest) p.published = contest.version;
		if (!p.published) reject("题目未发布", 404);
		if (String(p.published) !== req.body.version) reject("题目已更新，请刷新", 409);
		const v = one("SELECT rev,data FROM versions WHERE id=?", p.published)!;
		const draft = draftOf(v.data);
		if (draft.submissionType === "answers") reject("此题请提交答案文件");
		const offered = allowedSubmissionLanguages(draft);
		const requested = req.body.language;
		// Resolve a family or an omitted choice to the primary runtime before persisting the job.
		const language =
			requested === undefined
				? offered[0]
				: offered.find((id) => id === requested || submissionLanguages[id].family === requested);
		if (!language) reject("本题未开放此语言");
		const selftest = req.body.operation === "selftest";
		const uploads = req.files as Record<string, Express.Multer.File[]> | undefined;
		const codeUpload = file(req, "cpp");
		let payload;
		if (uploads?.sources?.length) {
			if (req.body.code?.trim() || codeUpload) reject("请选择一种源码提交方式");
			payload = {
				language,
				files: namedSources(uploads.sources, submissionLanguages[language].family, req.body.entry),
			};
		} else {
			const source = codeUpload ? decode(codeUpload) : bounded(req.body.code);
			if (!source.trim()) reject("源码为空");
			payload = { language, source };
		}
		if (selftest) {
			const token = randomBytes(24).toString("hex");
			run(
				"INSERT INTO selftests(token,limits,payload,expires) VALUES(?,?,?,unixepoch()+300)",
				token,
				JSON.stringify({ time: draft.time, memory: draft.memory }),
				JSON.stringify({ ...payload, input: bounded(req.body.input ?? "") }),
			);
			return { token };
		}
		const job = run(
			"INSERT INTO jobs(kind,problem,user,rev,version,payload) VALUES('submit',?,?,?,?,?)",
			p.id,
			uid,
			v.rev,
			p.published,
			JSON.stringify(payload),
		).lastInsertRowid;
		if (contest) run("INSERT INTO contest_jobs VALUES(?,?)", job, contest.entry);
		return { destination: "/submit/" + submissionNumber(job) };
	});
	const token = queued.token;
	if (token === undefined) return res.redirect(303, queued.destination);
	try {
		res.type("json");
		// Whitespace keeps reverse proxies connected while the worker is busy.
		let heartbeat = Date.now() + 10000;
		while (!res.destroyed) {
			const row = one(
				"SELECT result,expires<=unixepoch() AS expired FROM selftests WHERE token=?",
				token,
			);
			if (row?.result) {
				const { verdict, output, detail, truncated, run } = JSON.parse(String(row.result));
				return res.end(
					JSON.stringify({
						verdict,
						output,
						detail,
						truncated,
						run: process.env.OJ_SELFTEST_METRICS === "1" ? run : undefined,
					}),
				);
			}
			if (!row || row.expired) return res.end(JSON.stringify({ error: "自测等待超时，请重试" }));
			if (Date.now() >= heartbeat) {
				res.write(" ");
				heartbeat = Date.now() + 10000;
			}
			await delay(350);
		}
	} finally {
		run("DELETE FROM selftests WHERE token=?", token);
	}
});
routes.post(["/submit/:submission/rejudge", "/jobs/:jid/rejudge"], (req, res) => {
	const pid = tx(() => {
		const id = req.params.submission
			? submissionJobId(String(req.params.submission))
			: Number(req.params.jid);
		if (id === undefined) reject("无此提交", 404);
		const job =
			one("SELECT problem,state,version,payload FROM jobs WHERE id=? AND kind='submit'", id) ??
			reject("无此提交", 404);
		problem(Number(job.problem), res, true);
		if (job.state !== "done") reject("此提交正在评测", 409);
		if (!job.version || job.payload === "null") reject("原始材料已到期", 410);
		run("UPDATE judgements SET current=0 WHERE submission_id=? AND current=1", id);
		run("INSERT INTO judgements(submission_id,state) VALUES(?,'queued')", id);
		run("UPDATE jobs SET result=NULL,state='queued' WHERE id=?", id);
		return job.problem;
	});
	res.redirect(303, "/studio/" + pid);
});
// Only aggregate contestant executions. Checker, compiler and hidden case details stay private.
function performanceSummary(
	cases: { run?: Metrics; roles?: Metrics[]; passes?: { run: Metrics; roles?: Metrics[] }[] }[] | undefined,
) {
	let summary: Metrics | undefined;
	for (const point of cases ?? []) {
		let cpu = 0,
			memory = 0,
			measured = false;
		for (const pass of point.passes ?? [point]) {
			if (!pass.run) continue;
			measured = true;
			cpu += pass.run.cpuSeconds;
			for (const r of pass.roles ?? [pass.run]) memory = Math.max(memory, r.memoryKiB);
		}
		if (measured)
			summary = {
				cpuSeconds: Math.max(summary?.cpuSeconds ?? 0, cpu),
				memoryKiB: Math.max(summary?.memoryKiB ?? 0, memory),
			};
	}
	return summary;
}
type Metrics = { cpuSeconds: number; memoryKiB: number };
type ReportedCase = {
	id: string;
	verdict: string;
	group?: string;
	points?: number;
	cpuSeconds?: number;
	wallSeconds?: number;
	memoryKiB?: number;
};
// Only the published feedback fields leave the server: no checker output, messages or inputs.
type Details = "none" | "first-failure" | "all";
// Read the judge's answer, falling back to results written before showDetails existed.
function reportedDetails(raw: { showDetails?: unknown; showCases?: unknown; failedCase?: unknown }): Details {
	const value = raw.showDetails;
	if (value === "none" || value === "first-failure" || value === "all") return value;
	if (raw.showCases === false) return raw.failedCase !== undefined ? "first-failure" : "none";
	return "all";
}
// Prefer the value the judge parsed at verification time; fall back for older snapshots.
function policyDetails(draft: { showDetails?: unknown; policy?: unknown } | undefined): Details {
	const parsed = draft?.showDetails;
	if (parsed === "none" || parsed === "first-failure" || parsed === "all") return parsed;
	const policy = draft?.policy;
	if (typeof policy !== "string") return "all";
	const explicit = /(?:^|[\s,{])showDetails\s*:\s*['"]?(none|first-failure|all)['"]?(?=[\s,}#]|$)/m.exec(
		policy,
	);
	if (explicit) return explicit[1] as Details;
	if (!/(?:^|[\s,{])showCases\s*:\s*(false|off)\b/i.test(policy)) return "all";
	return /(?:^|[\s,{])showFailedCase\s*:\s*(true|on)\b/i.test(policy) ? "first-failure" : "none";
}
function reportedCases(raw: { cases?: unknown }, metrics: boolean) {
	if (!Array.isArray(raw.cases)) return undefined;
	const cases: ReportedCase[] = [];
	for (const value of raw.cases) {
		if (!value || typeof value !== "object") continue;
		const row = value as Record<string, unknown>;
		const id = typeof row.id === "string" || typeof row.id === "number" ? String(row.id) : "";
		const verdict = typeof row.verdict === "string" ? row.verdict : "";
		if (!id || !verdict) continue;
		const run = row.run as
			| { cpuSeconds?: unknown; wallSeconds?: unknown; memoryKiB?: unknown }
			| undefined;
		const checker = row.checker as { points?: unknown } | undefined;
		const points = Number(checker?.points);
		cases.push({
			id,
			verdict,
			...(typeof row.group === "string" && row.group ? { group: row.group } : {}),
			...(Number.isFinite(points) ? { points } : {}),
			...(metrics && run
				? {
						cpuSeconds: Number(run.cpuSeconds ?? 0),
						wallSeconds: Number(run.wallSeconds ?? 0),
						memoryKiB: Number(run.memoryKiB ?? 0),
					}
				: {}),
		});
	}
	return cases.length ? cases : undefined;
}
routes.get(["/submit/:submission", "/jobs/:jid"], (req, res) => {
	const uid = logged(res);
	const id = req.params.submission
		? submissionJobId(String(req.params.submission))
		: Number(req.params.jid);
	if (id === undefined) reject("无此提交", 404);
	const j =
		one(
			"SELECT id,submission_number AS submissionNumber,user,problem,kind,state,rev,version,result FROM jobs WHERE id=?",
			id,
		) ?? reject("无此记录", 404);
	if (j.kind === "selftest") reject("无此记录", 404);
	const isReport = j.kind === "verify" || j.kind === "trial";
	const participation = one(
		"SELECT e.contest, EXISTS(SELECT 1 FROM contest_roster r WHERE r.entry=e.id AND r.user=?) AS member FROM contest_jobs cj JOIN contest_entries e ON e.id=cj.entry WHERE cj.job=?",
		uid,
		j.id,
	);
	if (isReport) problem(Number(j.problem), res, true);
	else if (
		j.user !== uid &&
		!(j.kind === "submit" && participation && (participation.member || res.locals.g.user.admin))
	)
		reject("只能查看自己的提交", 403);
	if (req.params.jid && !isReport) return res.redirect(302, req.baseUrl + "/submit/" + j.submissionNumber);
	const { result, ...job } = j;
	if (j.kind === "verify")
		job.revision = one(
			"SELECT count(*) AS n FROM jobs WHERE problem=? AND kind='verify' AND id<=?",
			j.problem,
			j.id,
		)!.n;
	const raw = JSON.parse(String(result ?? "{}"));
	delete raw.markupAttempt;
	const judgement = one("SELECT id FROM judgements WHERE submission_id=? AND current=1", j.id);
	// Contest submissions stay opaque while the contest runs; the grid returns after it ends.
	const contestEnd = participation
		? one("SELECT ends_at FROM contest_settings WHERE contest=?", participation.contest)?.ends_at
		: undefined;
	const inRunningContest = typeof contestEnd === "number" && Date.now() / 1000 < Number(contestEnd);
	// Pending submissions can still show how many test points the bound version has.
	const pendingCases =
		!inRunningContest && j.state !== "done" && j.version && j.kind === "submit"
			? (() => {
					const version = one("SELECT data FROM versions WHERE id=?", j.version);
					if (!version) return undefined;
					try {
						const draft = JSON.parse(String(version.data));
						// Only "all" draws the pending grid; none/first-failure stay invisible.
						if (policyDetails(draft) !== "all") return undefined;
						const cases = draft?.cases;
						return cases && typeof cases === "object" ? Object.keys(cases).length : undefined;
					} catch {
						return undefined;
					}
				})()
			: undefined;
	const metricsVisible = !participation || raw.showPerformance === true;
	// A running contest exposes neither the grid nor the first failing point.
	const details = inRunningContest ? "none" : reportedDetails(raw);
	const cases = details === "all" && !isReport ? reportedCases(raw, metricsVisible) : undefined;
	const r = isReport
		? raw
		: {
				...(j.kind === "submit" &&
					(!participation || raw.showPerformance === true) && {
						run: performanceSummary(raw.cases),
					}),
				...(cases && {
					cases,
					caseMetrics: metricsVisible,
					...(raw.scoring?.groups && { groups: raw.scoring.groups }),
				}),
				verdict: raw.verdict,
				failedCase: details === "first-failure" ? raw.failedCase : undefined,
				detail: raw.detail,
				scoring: raw.scoring && { score: raw.scoring.score, maximum: raw.scoring.maximum },
			};
	const owner = one("SELECT owner,number FROM problems WHERE id=?", j.problem);
	const maintain =
		!externalViewer(res) &&
		(res.locals.g.user.admin || (res.locals.g.user.author && owner?.owner === uid));
	page(res, "job", {
		j: {
			...job,
			problem: isReport ? j.problem : owner?.number,
			number: owner?.number,
			contest: participation?.contest,
			judgement: judgement?.id,
			caseCount: pendingCases,
			canRejudge: !!(j.kind === "submit" && j.state === "done" && j.version && maintain),
		},
		r,
	});
});
// Shared by the live status routes: one indexed lookup plus the same access rules as the page.
function jobForViewer(req: Request, res: Response) {
	const uid = logged(res);
	const j =
		one("SELECT id,user,kind,problem,state FROM jobs WHERE id=?", Number(req.params.jid)) ??
		reject("无此记录", 404);
	if (j.kind === "verify" || j.kind === "trial") problem(Number(j.problem), res, true);
	else if (j.user !== uid) {
		const participation = one(
			"SELECT e.contest, EXISTS(SELECT 1 FROM contest_roster r WHERE r.entry=e.id AND r.user=?) AS member FROM contest_jobs cj JOIN contest_entries e ON e.id=cj.entry WHERE cj.job=?",
			uid,
			j.id,
		);
		if (!(j.kind === "submit" && participation && (participation.member || res.locals.g.user.admin)))
			reject("只能查看自己的提交", 403);
	}
	return j;
}
type JobWatcher = (state: string) => void;
const jobWatchers = new Map<number, Set<JobWatcher>>();
let jobWatcherTimer: ReturnType<typeof setInterval> | undefined;
// Long-lived streams are capped so one client cannot pin sockets or the watcher forever.
const MAX_JOB_STREAMS = 500;
const MAX_STREAMS_PER_USER = 8;
const STREAM_LIFETIME = 10 * 60 * 1000;
let jobStreams = 0;
const userStreams = new Map<number, number>();
// One shared query per tick serves every open page, however many pages are waiting.
function watchJob(id: number, watcher: JobWatcher) {
	const listeners = jobWatchers.get(id) ?? new Set<JobWatcher>();
	listeners.add(watcher);
	jobWatchers.set(id, listeners);
	if (!jobWatcherTimer) {
		jobWatcherTimer = setInterval(() => {
			if (!jobWatchers.size) return;
			const ids = [...jobWatchers.keys()];
			const query = `SELECT id,state FROM jobs WHERE id IN (${ids.map(() => "?").join(",")})`;
			for (const row of all(query, ...ids)) {
				for (const listener of jobWatchers.get(Number(row.id)) ?? []) listener(String(row.state));
			}
		}, 500);
		(jobWatcherTimer as { unref?: () => void }).unref?.();
	}
	return () => {
		const listeners = jobWatchers.get(id);
		listeners?.delete(watcher);
		if (listeners && listeners.size === 0) jobWatchers.delete(id);
		if (jobWatchers.size === 0 && jobWatcherTimer) {
			clearInterval(jobWatcherTimer);
			jobWatcherTimer = undefined;
		}
	};
}
// Fallback probe for browsers or proxies without EventSource support.
routes.get("/jobs/:jid/state", (req, res) => {
	res.set("Cache-Control", "no-store");
	const j = jobForViewer(req, res);
	res.json({ state: j.state });
});
// Push state changes over one stream so the page reloads the moment the worker is done.
routes.get("/jobs/:jid/events", (req, res) => {
	const j = jobForViewer(req, res);
	const uid = Number(res.locals.g.user.id);
	if (jobStreams >= MAX_JOB_STREAMS || (userStreams.get(uid) ?? 0) >= MAX_STREAMS_PER_USER) {
		res.status(503).end();
		return;
	}
	res.set({
		"Content-Type": "text/event-stream",
		"Cache-Control": "no-store, no-transform",
		Connection: "keep-alive",
		"X-Accel-Buffering": "no",
	});
	res.flushHeaders();
	let closed = false;
	let detach = () => {};
	let heartbeat: ReturnType<typeof setInterval> | undefined;
	let lifetime: ReturnType<typeof setTimeout> | undefined;
	const cleanup = () => {
		if (closed) return;
		closed = true;
		clearInterval(heartbeat);
		clearTimeout(lifetime);
		detach();
		jobStreams--;
		const left = (userStreams.get(uid) ?? 1) - 1;
		if (left > 0) userStreams.set(uid, left);
		else userStreams.delete(uid);
	};
	const send = (state: string) => {
		if (closed || res.writableEnded || res.destroyed) return;
		try {
			res.write(`event: state\ndata: ${JSON.stringify({ state })}\n\n`);
		} catch {
			cleanup();
		}
	};
	jobStreams++;
	userStreams.set(uid, (userStreams.get(uid) ?? 0) + 1);
	res.on("close", cleanup);
	res.on("error", cleanup);
	req.on("close", cleanup);
	let last = String(j.state);
	detach = watchJob(Number(j.id), (state) => {
		if (state === last) return;
		last = state;
		send(state);
		if (state === "done") {
			cleanup();
			res.end();
		}
	});
	if (closed) {
		detach();
		detach = () => {};
		return;
	}
	send(last);
	if (closed) return;
	if (last === "done") {
		cleanup();
		res.end();
		return;
	}
	heartbeat = setInterval(() => {
		if (res.writableEnded || res.destroyed) {
			cleanup();
			return;
		}
		try {
			res.write(": keep-alive\n\n");
		} catch {
			cleanup();
		}
	}, 20000);
	(heartbeat as { unref?: () => void }).unref?.();
	lifetime = setTimeout(() => {
		cleanup();
		res.end();
	}, STREAM_LIFETIME);
	(lifetime as { unref?: () => void }).unref?.();
});
routes.get("/jobs/:jid/markup/:point/:group", async (req, res) => {
	const j =
		one(
			"SELECT id,problem,result,state FROM jobs WHERE id=? AND kind IN ('verify','trial')",
			Number(req.params.jid),
		) ?? reject("无此报告", 404);
	problem(Number(j.problem), res, true);
	if (j.state !== "done") reject("报告尚未完成", 409);
	const report = JSON.parse(String(j.result));
	const point = report.insights?.markup.find(
		(entry: { point: string }) => entry.point === req.params.point,
	);
	const group = Number(req.params.group);
	if (!point || !/^[1-9]\d{0,9}$/.test(req.params.group)) reject("无此测试组", 404);
	const position = point.ids ? point.ids.indexOf(group) : group - 1;
	if (position < 0 || position >= point.groups) reject("无此测试组", 404);
	const material = one(
		"SELECT directory FROM judge_materials WHERE job=? AND directory=? AND expires>CURRENT_TIMESTAMP",
		j.id,
		report.markupAttempt,
	);
	if (!material) reject("本次评测材料已过期", 410);
	const dir = path.join(home, "artifacts", String(material.directory), "case-" + point.slot);
	try {
		const index = await open(path.join(dir, "markup.idx"), "r");
		const span = Buffer.alloc(16);
		try {
			if ((await index.read(span, 0, 16, position * 16)).bytesRead !== 16)
				reject("测试组索引不可用", 410);
		} finally {
			await index.close();
		}
		const input = await open(path.join(dir, "input"), "r");
		try {
			const start = Number(span.readBigUInt64LE(0)),
				end = Number(span.readBigUInt64LE(8));
			if (
				!Number.isSafeInteger(start) ||
				!Number.isSafeInteger(end) ||
				end < start ||
				end > (await input.stat()).size
			)
				reject("测试组索引不可用", 410);
			res.attachment("point-" + req.params.point + "-group-" + group + ".in")
				.type("application/octet-stream")
				.set("Cache-Control", "private, no-store")
				.set("Content-Length", String(end - start));
			if (start === end) res.end();
			else await pipeline(input.createReadStream({ start, end: end - 1 }), res);
		} finally {
			await input.close();
		}
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") reject("本次评测材料已清理", 410);
		throw error;
	}
});
routes.get("/jobs/:jid/data", (req, res) => {
	const j = one("SELECT problem,kind,verified FROM jobs WHERE id=?", Number(req.params.jid));
	if (!j || j.kind !== "verify") reject("无此报告", 404);
	problem(Number(j.problem), res, true);
	if (!j.verified) reject("没有验过的数据快照", 404);
	res.json(draftOf(j.verified).cases);
});
routes.get("/history", (_req, res) => page(res, "history", { jobs: submissionHistory(logged(res)) }));
app.use("/api", routes);
app.use(routes);
app.use((err: Error, req: Request, res: Response, next: NextFunction) => {
	if (res.headersSent) return next(err);
	const status = err instanceof ProblemError ? err.status : err instanceof multer.MulterError ? 400 : 500;
	if (status === 401 && !req.path.startsWith("/api/")) return res.redirect(303, loginRequiredPath);
	if (status === 500) console.error(err);
	res.status(status)
		.type("text")
		.send(status === 500 ? "服务异常" : err.message);
});
if (import.meta.main)
	app.listen(Number(process.env.PORT ?? 8080), "127.0.0.1", () =>
		console.log("OJ http://127.0.0.1:" + (process.env.PORT ?? 8080)),
	);
