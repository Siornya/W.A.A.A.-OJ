import { resolverFeed } from "./contest-feed.ts";
import { standings, awaitingResults, scoreboardFrozen, awaitingUnfreeze } from "./standings.ts";
import { personalRating, memberAverage } from "./rating.ts";
import { Router, type Response } from "express";
import { all, one, run, reject, tx, verifiedVersion } from "./store.ts";
import { externalViewer, logged, page } from "./pages.ts";
import { captainTeams, problemNumbers, title, versionTitle } from "./teams-lists.ts";

export const contests = Router();
const eventFrom = "FROM contests c JOIN contest_settings s ON s.contest=c.id";
export function contestEvent(id: number) {
	const row =
		one(
			`SELECT c.id,c.name,c.starts_at,s.ends_at,s.freeze_minutes,s.unfreeze_at,s.external_open,EXISTS(SELECT 1 FROM moderated_contests WHERE contest=c.id) AS moderated,EXISTS(SELECT 1 FROM rated_contests WHERE contest=c.id) AS rated ${eventFrom} WHERE c.id=?`,
			id,
		) ?? reject("比赛不存在", 404);
	return {
		id,
		name: String(row.name),
		start: Number(row.starts_at),
		end: Number(row.ends_at),
		freeze: Number(row.freeze_minutes),
		unfreezeAt: row.unfreeze_at == null ? null : Number(row.unfreeze_at),
		externalOpen: !!row.external_open,
		rated: !!row.rated,
		moderated: !!row.moderated,
	};
}
function visibleEvent(id: number, res: Response) {
	const e = contestEvent(id);
	if (externalViewer(res) && !e.externalOpen) reject("比赛不存在", 404);
	return e;
}
export function accessValue(value: unknown) {
	if (value !== "0" && value !== "1") reject("开放范围无效");
	return Number(value);
}
export function problemAccessLocked(pid: number) {
	return !!one(
		`SELECT 1 FROM contest_problems cp JOIN contest_settings s ON s.contest=cp.contest
		WHERE cp.problem=? AND s.external_open=1 AND s.ends_at>unixepoch()`,
		pid,
	);
}
const entryFor = (contest: number, user: number) =>
	one(
		"SELECT e.id,e.name,(SELECT status FROM registration_status WHERE entry=e.id) AS status FROM contest_roster r JOIN contest_entries e ON e.id=r.entry WHERE r.contest=? AND r.user=?",
		contest,
		user,
	);
export function contestAccess(contest: unknown, pid: number, res: Response, submission = false) {
	if (contest === undefined) {
		if (
			externalViewer(res) &&
			!one("SELECT 1 FROM problems WHERE id=? AND external_open=1 AND published IS NOT NULL", pid)
		)
			reject("没有这道题", 404);
		return null;
	}
	const e = visibleEvent(Number(contest), res),
		now = Math.floor(Date.now() / 1000);
	const registration = entryFor(e.id, res.locals.g.user?.id ?? 0);
	const entry = registration?.status ? undefined : registration;
	if (submission && (!entry || now < e.start || now >= e.end)) reject("仅已报名成员可在比赛期间提交", 403);
	if (now < e.end && !res.locals.g.user?.admin && (now < e.start || !entry)) {
		logged(res);
		reject("赛题暂未开放", 403);
	}
	const cp =
		one(
			"SELECT cp.version,p.external_open FROM contest_problems cp JOIN problems p ON p.id=cp.problem WHERE contest=? AND problem=?",
			e.id,
			pid,
		) ?? reject("没有这道赛题", 404);
	if (now >= e.end && externalViewer(res) && !cp.external_open) reject("没有这道赛题", 404);
	return {
		archive: now >= e.end,
		id: e.id,
		version: Number(cp.version),
		entry: Number(entry?.id ?? 0),
		canSubmit: !!entry && now >= e.start && now < e.end,
	};
}
export function releaseContestProblems() {
	const due = "released=0 AND ends_at<=unixepoch()";
	if (!one("SELECT 1 FROM contest_settings WHERE " + due + " LIMIT 1")) return;
	tx(() => {
		for (const e of all(
			"SELECT contest,external_open FROM contest_settings WHERE " + due + " ORDER BY ends_at,contest",
		)) {
			run(
				`UPDATE problems SET published=coalesce(problems.published,cp.version),
				modified_at=CASE WHEN published IS NULL THEN unixepoch() ELSE modified_at END,
				external_open=CASE WHEN ?=1 THEN 1 ELSE problems.external_open END
				FROM contest_problems cp WHERE cp.contest=? AND cp.problem=problems.id`,
				e.external_open,
				e.contest,
			);
			run("UPDATE contest_settings SET released=1 WHERE contest=?", e.contest);
		}
	});
}
export function reserved(pid: number) {
	return one(
		`SELECT 1 FROM contest_problems cp JOIN contest_settings s ON s.contest=cp.contest WHERE cp.problem=? AND s.ends_at>unixepoch()`,
		pid,
	);
}
export function finishedContests(uid: number) {
	return all(
		`SELECT c.id,c.name,c.starts_at AS started,s.ends_at AS ratedAt,${awaitingUnfreeze} AS held,r.entry,rc.rating_after,rc.delta ${eventFrom} JOIN contest_roster r ON r.contest=c.id LEFT JOIN rating_changes rc ON rc.contest=c.id AND rc.user=r.user WHERE r.user=? AND r.entry NOT IN (SELECT entry FROM registration_status) AND s.ends_at<=unixepoch() ORDER BY c.starts_at DESC,c.id DESC`,
		uid,
	).map((c) => ({
		id: c.id,
		name: c.name,
		started: Number(c.started),
		ratedAt: Number(c.ratedAt),
		rating: c.rating_after,
		delta: c.delta,
		place:
			c.held || awaitingResults(Number(c.id))
				? null
				: (standings(contestEvent(Number(c.id))).find((row) => row.entry === c.entry)?.place ?? null),
	}));
}
contests.get("/contests", (_req, res) => {
	page(res, "contests", {
		admin: !!res.locals.g.user?.admin,
		problemChoices: res.locals.g.user?.admin
			? all(`SELECT v.id,v.number,${versionTitle} AS title FROM (
				SELECT p.id,p.number,v.data FROM problems p JOIN versions v ON v.id=p.published
				UNION ALL
				SELECT p.id,p.number,j.verified FROM problems p JOIN jobs j ON j.id=(
					SELECT id FROM jobs WHERE problem=p.id AND rev=p.rev AND kind='verify' ORDER BY id DESC LIMIT 1
				) WHERE p.deleted=0 AND p.published IS NULL AND j.state='done' AND j.verified IS NOT NULL
				AND NOT EXISTS (SELECT 1 FROM contest_problems cp JOIN contest_settings s ON s.contest=cp.contest
					WHERE cp.problem=p.id AND s.ends_at>unixepoch())
			) v ORDER BY v.id`)
			: [],
		now: Math.floor(Date.now() / 1000),
		items: all(
			`SELECT c.id,c.name,c.starts_at AS start,s.ends_at AS end,s.external_open AS externalOpen,EXISTS(SELECT 1 FROM rated_contests WHERE contest=c.id) AS rated,
		(SELECT count(*) FROM contest_entries e WHERE e.contest=c.id AND e.id NOT IN (SELECT entry FROM registration_status)) AS entries ${eventFrom} WHERE ?=0 OR s.external_open=1 ORDER BY c.starts_at DESC`,
			Number(externalViewer(res)),
		),
	});
});
contests.post("/contests", (req, res) => {
	if (!res.locals.g.user?.admin) reject("只有管理员可以办比赛", 403);
	const { name, starts, ends, freeze } = req.body;
	const start = Number(starts),
		end = Number(ends),
		minutes = Number(freeze ?? 0);
	if (
		!Number.isSafeInteger(start) ||
		!Number.isSafeInteger(end) ||
		start <= Date.now() / 1000 ||
		end <= start ||
		!Number.isSafeInteger(minutes) ||
		minutes < 0 ||
		minutes * 60 > end - start
	)
		reject("请检查比赛时间和封榜时长");
	const unfreezeAt = req.body.unfreezeAt ? Number(req.body.unfreezeAt) : null;
	if (unfreezeAt !== null && (!minutes || !Number.isSafeInteger(unfreezeAt) || unfreezeAt < end))
		reject("解封时间须在比赛结束时或之后，并已设置封榜");
	const details = req.body.showDetails ?? "";
	if (!["", "none", "first-failure", "all"].includes(details)) reject("比赛测试点反馈选项无效");
	const selected = problemNumbers(req.body.studioIds ?? req.body.problems);
	const id = tx(() => {
		// The picker uses stable studio IDs so it can select unnumbered drafts.
		// Older forms send problem numbers and may identify an unpublished draft by its studio ID.
		const ids =
			req.body.studioIds !== undefined
				? selected
				: selected.map((number) => {
						const p =
							one("SELECT id FROM problems WHERE number=?", number) ??
							one(
								"SELECT id FROM problems WHERE id=? AND number IS NULL AND deleted=0",
								number,
							);
						return Number(p?.id ?? reject("题目不存在"));
					});
		if (new Set(ids).size !== ids.length) reject("赛题重复");
		const cid = Number(
			run("INSERT INTO contests(name,starts_at) VALUES(?,?)", title(name), start).lastInsertRowid,
		);
		run(
			"INSERT INTO contest_settings(contest,ends_at,freeze_minutes,external_open,show_details,unfreeze_at) VALUES(?,?,?,?,?,?)",
			cid,
			end,
			minutes,
			accessValue(req.body.externalOpen),
			details || null,
			unfreezeAt,
		);
		if (accessValue(req.body.moderated ?? "0")) run("INSERT INTO moderated_contests VALUES(?)", cid);
		const rated = req.body.rated ?? "0";
		if (rated !== "0" && rated !== "1") reject("计分选项无效");
		if (rated === "1") run("INSERT INTO rated_contests(contest) VALUES(?)", cid);
		for (const [position, pid] of ids.entries()) {
			const p =
				one("SELECT id,rev,published FROM problems WHERE id=? AND deleted=0", pid) ??
				reject("题目不存在");
			let version = p.published;
			if (!version) {
				if (reserved(pid)) reject("未公开题目已被其他比赛使用", 409);
				version = verifiedVersion(pid, Number(p.rev), null);
			}
			run(
				"INSERT INTO contest_problems(contest,problem,version,position) VALUES(?,?,?,?)",
				cid,
				pid,
				version,
				position,
			);
		}
		return cid;
	});
	res.redirect(303, "/contests/" + id);
});
contests.post("/contests/:cid/register", (req, res) => {
	const uid = logged(res);
	tx(() => {
		const e = visibleEvent(Number(req.params.cid), res);
		if (Date.now() / 1000 >= e.start) reject("报名已截止", 409);
		let members = [uid],
			name = String(res.locals.g.user.name),
			team: number | null = null;
		if (req.body.team) {
			team = Number(req.body.team);
			const t =
				one("SELECT name FROM teams WHERE id=? AND captain=? AND disbanded=0", team, uid) ??
				reject("只有队长能代表队伍报名", 403);
			name = String(t.name);
			members = all("SELECT user FROM team_members WHERE team=? AND joined=1 ORDER BY user", team).map(
				(m) => Number(m.user),
			);
			if (members.length < 1 || members.length > 3) reject("参赛队伍须有 1 至 3 人");
			if (req.body.roster !== undefined && req.body.roster !== members.join(","))
				reject("队员名单已变动，请刷新后重新确认", 409);
		}
		if (
			!e.externalOpen &&
			members.some((id) => one("SELECT 1 FROM users WHERE id=? AND external=1 AND admin IS NOT 1", id))
		)
			reject("内部比赛仅限内部成员报名", 403);
		for (const member of members) if (entryFor(e.id, member)) reject("参赛成员已在本场比赛报名", 409);
		const entry = run(
			"INSERT INTO contest_entries(contest,team,name) VALUES(?,?,?)",
			e.id,
			team,
			name,
		).lastInsertRowid;
		if (e.moderated) run("INSERT INTO registration_status VALUES(?,'pending')", entry);
		for (const member of members) run("INSERT INTO contest_roster VALUES(?,?,?)", e.id, entry, member);
	});
	res.redirect(303, "/contests/" + req.params.cid);
});
contests.get("/contests/:cid/registrations", (req, res) => {
	logged(res);
	if (!res.locals.g.user?.admin) reject("仅管理员可管理报名", 403);
	const e = contestEvent(Number(req.params.cid));
	const entries = all(
		`SELECT e.id,e.name,s.status,(SELECT group_concat(u.name, '、') FROM contest_roster r JOIN users u ON u.id=r.user WHERE r.entry=e.id) AS roster
		FROM contest_entries e LEFT JOIN registration_status s ON s.entry=e.id WHERE e.contest=? ORDER BY e.id`,
		e.id,
	);
	page(res, "registrations", { event: e, entries, closed: Date.now() / 1000 >= e.end });
});
contests.post("/contests/:cid/registrations/:entry", (req, res) => {
	if (!res.locals.g.user?.admin) reject("仅管理员可管理报名", 403);
	tx(() => {
		const e = contestEvent(Number(req.params.cid));
		if (Date.now() / 1000 >= e.end) reject("比赛已结束", 409);
		const entry =
			one(
				"SELECT e.id,s.status FROM contest_entries e LEFT JOIN registration_status s ON s.entry=e.id WHERE e.id=? AND e.contest=?",
				Number(req.params.entry),
				e.id,
			) ?? reject("没有这份报名", 404);
		if (req.body.action === "approve" && entry.status === "pending")
			run("DELETE FROM registration_status WHERE entry=?", entry.id);
		else if (req.body.action === "cancel" && entry.status !== "cancelled")
			run(
				"INSERT INTO registration_status VALUES(?,'cancelled') ON CONFLICT(entry) DO UPDATE SET status='cancelled'",
				entry.id,
			);
		else reject("报名状态已变更，请刷新", 409);
	});
	res.redirect(303, "/contests/" + req.params.cid + "/registrations");
});
function messageText(value: unknown, limit: number, label: string) {
	if (typeof value !== "string" || !value.trim() || value.trim().length > limit)
		reject(label + "须为 1 至 " + limit + " 个字符");
	return value.trim();
}
contests.post("/contests/:cid/messages", (req, res) => {
	const uid = logged(res);
	const cid = Number(req.params.cid);
	const f = req.body;
	tx(() => {
		const e = visibleEvent(cid, res);
		if (f.action === "ask") {
			const mine = entryFor(cid, uid);
			if (!mine || mine.status) reject("仅已获准参赛的成员可提问", 403);
			const now = Date.now() / 1000;
			if (now < e.start || now >= e.end) reject("仅比赛进行中可提问", 409);
			const position = f.position === "" || f.position === undefined ? null : Number(f.position);
			if (
				position !== null &&
				(typeof f.position !== "string" ||
					!/^\d+$/.test(f.position) ||
					!Number.isSafeInteger(position) ||
					!one("SELECT 1 FROM contest_problems WHERE contest=? AND position=?", cid, position))
			)
				reject("请选择本场赛题");
			run(
				"INSERT INTO contest_questions(contest,entry,position,body) VALUES(?,?,?,?)",
				cid,
				mine.id,
				position,
				messageText(f.body, 4000, "问题"),
			);
			return;
		}
		if (!res.locals.g.user.admin) reject("仅管理员可发布公告或答复", 403);
		if (f.action === "announce") {
			run(
				"INSERT INTO contest_notices(contest,title,body) VALUES(?,?,?)",
				cid,
				messageText(f.title, 100, "标题"),
				messageText(f.body, 4000, "公告"),
			);
			return;
		}
		if (f.action !== "reply" || !["team", "contest"].includes(f.scope)) reject("答复方式无效");
		const q =
			one(
				"SELECT id,position,answer FROM contest_questions WHERE contest=? AND id=?",
				cid,
				Number(f.question),
			) ?? reject("本场比赛没有这条提问", 404);
		if (q.answer !== null) reject("该提问已答复，请刷新", 409);
		const answer = messageText(f.answer, 4000, "答复");
		const notice =
			f.scope === "contest"
				? run(
						"INSERT INTO contest_notices(contest,position,title,body) VALUES(?,?,'公开澄清',?)",
						cid,
						q.position,
						answer,
					).lastInsertRowid
				: null;
		run(
			"UPDATE contest_questions SET answer=?,answered=unixepoch(),public_notice=? WHERE id=?",
			answer,
			notice,
			q.id,
		);
	});
	res.redirect(303, "/contests/" + cid);
});
contests.post("/contests/:cid/unfreeze", (req, res) => {
	if (!res.locals.g.user?.admin) reject("只有管理员可以解封榜单", 403);
	const e = contestEvent(Number(req.params.cid));
	const now = Math.floor(Date.now() / 1000);
	if (!e.freeze || now < e.end) reject("仅可在设置了封榜的比赛结束后公布榜单", 409);
	if (scoreboardFrozen(e, now)) run("UPDATE contest_settings SET unfreeze_at=? WHERE contest=?", now, e.id);
	res.redirect(303, "/contests/" + e.id + "#standings");
});
contests.get("/contests/:cid/event-feed.ndjson", (req, res) => {
	if (!res.locals.g.user?.admin) reject("只有管理员可以导出滚榜数据", 403);
	const feed = resolverFeed(contestEvent(Number(req.params.cid)));
	res.attachment("event-feed.ndjson").type("application/x-ndjson").send(feed);
});
contests.get("/contests/:cid", (req, res) => {
	const e = visibleEvent(Number(req.params.cid), res),
		uid = res.locals.g.user?.id ?? 0;
	const admin = !!res.locals.g.user?.admin;
	const mine = entryFor(e.id, uid);
	const now = Math.floor(Date.now() / 1000);
	const phase = now < e.start ? "before" : now >= e.end ? "after" : "live";
	const visible = phase === "after" || admin || (mine && !mine.status && phase === "live");
	const frozen = scoreboardFrozen(e, now);
	const realRows = (admin || (mine && !mine.status)) && phase !== "before" ? standings(e) : null;
	const own = realRows?.find((row) => row.entry === mine?.id);
	const publicRows =
		!admin && phase === "before"
			? []
			: frozen && !admin
				? standings(e, e.end, e.end - e.freeze * 60)
				: (realRows ?? standings(e));
	const scores = e.rated
		? all(
				"SELECT r.entry,r.user,rc.unit_delta FROM contest_roster r LEFT JOIN rating_changes rc ON rc.user=r.user AND rc.contest=r.contest WHERE r.contest=?",
				e.id,
			)
		: [];
	const units = new Map<number, { members: number[]; delta: number | null }>();
	for (const r of scores) {
		const id = Number(r.entry);
		const unit = units.get(id) ?? {
			members: [],
			delta: r.unit_delta == null ? null : Number(r.unit_delta),
		};
		unit.members.push(personalRating(Number(r.user), Math.min(now, e.start)));
		units.set(id, unit);
	}
	page(res, "contest", {
		event: e,
		admin,
		phase,
		frozen,
		ownStanding: own
			? { solved: own.solved, penalty: own.penalty, cells: own.cells, place: frozen ? null : own.place }
			: null,
		awaitingResults: phase === "after" && awaitingResults(e.id),
		notices:
			admin || (mine && !mine.status)
				? all(
						"SELECT id,position,title,body,created FROM contest_notices WHERE contest=? ORDER BY id DESC",
						e.id,
					)
				: [],
		questions:
			admin || (mine && !mine.status)
				? all(
						`SELECT q.id,e.name AS team,q.position,q.body,q.created,q.answer,q.answered,q.public_notice AS publicNotice
				FROM contest_questions q JOIN contest_entries e ON e.id=q.entry
				WHERE q.contest=? AND (? OR q.entry=?) ORDER BY q.id DESC`,
						e.id,
						Number(admin),
						mine?.id ?? 0,
					)
				: [],
		problemCount:
			phase === "before" && !visible
				? 0
				: Number(one("SELECT count(*) AS n FROM contest_problems WHERE contest=?", e.id)!.n),
		mine: mine ?? null,
		teams:
			phase === "before" && !mine
				? captainTeams(uid).map((team) => ({
						...team,
						members: all(
							`SELECT u.id,u.name FROM team_members m JOIN users u ON u.id=m.user WHERE m.team=? AND m.joined=1 ORDER BY u.id`,
							team.id,
						),
					}))
				: [],
		members: mine
			? all(
					"SELECT u.name FROM contest_roster r JOIN users u ON u.id=r.user WHERE r.entry=? ORDER BY u.id",
					mine.id,
				)
			: [],
		problems: visible
			? all(
					`SELECT p.number AS id,cp.position,${versionTitle} AS title FROM contest_problems cp JOIN versions v ON v.id=cp.version JOIN problems p ON p.id=cp.problem WHERE contest=? AND (?=0 OR p.external_open=1) ORDER BY position`,
					e.id,
					Number(phase === "after" && externalViewer(res)),
				)
			: [],
		standings: publicRows.map((row) => {
			const unit = units.get(row.entry);
			return {
				entry: row.entry,
				name: row.name,
				place: row.place,
				solved: row.solved,
				penalty: row.penalty,
				cells: row.cells,
				rating: unit ? memberAverage(unit.members) : null,
				delta: unit?.delta ?? null,
			};
		}),
		ratingPending:
			phase === "after" && !!one("SELECT 1 FROM rated_contests WHERE contest=? AND dirty=1", e.id),
		jobs:
			admin || mine
				? all(
						`SELECT j.id,j.submission_number AS submissionNumber,p.number AS problem,u.name,j.state,unixepoch(j.created)-? AS elapsedSeconds,json_extract(j.result,'$.verdict') AS verdict,(SELECT failedCase FROM submission_feedback WHERE job=j.id) AS failedCase,json_extract(j.result,'$.scoring.score') AS score FROM contest_jobs cj JOIN jobs j ON j.id=cj.job JOIN problems p ON p.id=j.problem JOIN users u ON u.id=j.user
			JOIN contest_entries entry ON entry.id=cj.entry
			WHERE entry.contest=? AND (? OR cj.entry=?) AND j.kind='submit' ORDER BY j.id DESC`,
						e.start,
						e.id,
						Number(admin),
						mine?.id ?? 0,
					)
				: [],
	});
});
