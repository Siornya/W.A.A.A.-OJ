import { problemLetter } from "../shared/standings.ts";
import { submissionLanguages } from "../shared/problem.ts";
import { all, reject, tx } from "./store.ts";
import { awaitingResults, penalizedVerdict, scoreboardFrozen, type ContestTiming } from "./standings.ts";
import { versionTitle } from "./teams-lists.ts";

function relative(seconds: number) {
	return (
		[Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
			.map((n, i) => String(n).padStart(i ? 2 : 1, "0"))
			.join(":") + ".000"
	);
}
const timestamp = (seconds: number) => new Date(seconds * 1000).toISOString();

export type FeedAudience = "display" | "jury" | "studio";
type FeedContest = ContestTiming & { id: number; name: string };
export type FeedObject = { type: string; id?: string; data: Record<string, unknown> };

export function contestFeedObjects(e: FeedContest, audience: FeedAudience) {
	return tx(() => readContestFeed(e, audience), "read");
}
// The caller holds a SQLite snapshot for all the objects in one update.
export function readContestFeed(e: FeedContest, audience: FeedAudience) {
	const now = Math.floor(Date.now() / 1000);
	const jury = audience === "jury";
	if (jury && (now < e.end || awaitingResults(e.id))) reject("比赛结束且全部提交完成评测后可导出", 409);
	const objects: FeedObject[] = [];
	function emit(type: string, data: Record<string, unknown>, id?: string) {
		objects.push({ type, id, data });
	}
	emit("contest", {
		id: String(e.id),
		name: e.name,
		formal_name: e.name,
		start_time: timestamp(e.start),
		duration: relative(e.end - e.start),
		scoreboard_type: "pass-fail",
		penalty_time: 20,
		scoreboard_freeze_duration: relative(e.freeze * 60),
	});
	const frozenAt = e.end - e.freeze * 60;
	const state = {
		started: now >= e.start ? timestamp(e.start) : null,
		frozen: e.freeze && now >= frozenAt ? timestamp(frozenAt) : null,
		ended: now >= e.end ? timestamp(e.end) : null,
		thawed: e.unfreezeAt !== null && e.unfreezeAt <= now ? timestamp(e.unfreezeAt) : null,
	};
	if (!jury) emit("state", state);
	if (now < e.start) return objects;
	const releaseToStudio = audience === "studio" && now >= e.end && !awaitingResults(e.id);
	const mask = !jury && !releaseToStudio && scoreboardFrozen(e, now);
	for (const p of all(
		`SELECT cp.problem, cp.position, ${versionTitle} AS title,
			(SELECT count(*) FROM json_each(v.data,'$.cases')) AS cases FROM contest_problems cp
			JOIN versions v ON v.id=cp.version WHERE cp.contest=? ORDER BY cp.position`,
		e.id,
	)) {
		const id = String(p.problem),
			label = problemLetter(Number(p.position));
		emit(
			"problems",
			{
				id,
				label,
				ordinal: Number(p.position),
				test_data_count: Number(p.cases),
				name: p.title || label,
			},
			id,
		);
	}
	for (const team of all(
		"SELECT id,name FROM contest_entries WHERE contest=? AND id NOT IN (SELECT entry FROM registration_status) ORDER BY id",
		e.id,
	)) {
		const id = String(team.id);
		emit("teams", { id, name: team.name, group_ids: [] }, id);
	}
	const jobs = all(
		`SELECT j.id, cj.entry, j.problem, j.state, unixepoch(j.created) AS time, h.id AS judgement,
			unixepoch(h.created) AS began, unixepoch(h.finished) AS finished, json_extract(j.result,'$.verdict') AS verdict,
			coalesce(json_extract(j.payload,'$.language'), CASE WHEN json_type(j.payload,'$.answers') IS NOT NULL THEN 'Answers' ELSE 'Unknown' END) AS language
			FROM contest_jobs cj JOIN jobs j ON j.id=cj.job JOIN contest_entries t ON t.id=cj.entry
			JOIN contest_problems cp ON cp.contest=t.contest AND cp.problem=j.problem
			LEFT JOIN judgements h ON h.submission_id=j.id AND h.current=1
			WHERE t.contest=? AND t.id NOT IN (SELECT entry FROM registration_status)
			AND j.kind='submit' AND unixepoch(j.created)<? ORDER BY j.created,j.id`,
		e.id,
		e.end,
	);
	const languages = new Map<string, string>();
	const types = new Set<string>();
	if (jury) emit("state", { started: state.started });
	for (const j of jobs) {
		const language = String(j.language);
		if (!languages.has(language)) {
			const id = Buffer.from(language).toString("base64url");
			languages.set(language, id);
			const name = submissionLanguages[language as keyof typeof submissionLanguages]?.label ?? language;
			emit("languages", { id, name }, id);
		}
		const id = String(j.id),
			submitted = Number(j.time);
		emit(
			"submissions",
			{
				id,
				team_id: String(j.entry),
				problem_id: String(j.problem),
				language_id: languages.get(language),
				time: timestamp(submitted),
				contest_time: relative(submitted - e.start),
			},
			id,
		);
		if (j.state !== "done" || (mask && submitted >= frozenAt)) continue;
		const raw = String(j.verdict);
		const verdict =
			raw === "RE" ? "RTE" : /^[A-Z]{2,3}$/.test(raw) ? raw : penalizedVerdict(raw) ? "WA" : "JE";
		if (!types.has(verdict)) {
			types.add(verdict);
			emit(
				"judgement-types",
				{ id: verdict, name: verdict, solved: verdict === "AC", penalty: penalizedVerdict(raw) },
				verdict,
			);
		}
		const began = Math.max(submitted, Number(j.began)),
			finished = Math.max(began, Number(j.finished));
		const judgementId = j.judgement == null ? "s" + id : "j" + j.judgement;
		emit(
			"judgements",
			{
				id: judgementId,
				submission_id: id,
				judgement_type_id: verdict,
				start_time: timestamp(began),
				start_contest_time: relative(began - e.start),
				end_time: timestamp(finished),
				end_contest_time: relative(finished - e.start),
			},
			judgementId,
		);
	}
	if (jury) emit("state", { ...state, finalized: timestamp(now), end_of_updates: timestamp(now) });
	return objects;
}

export function resolverFeed(e: FeedContest) {
	return (
		contestFeedObjects(e, "jury")
			.map((obj, i) => JSON.stringify({ token: String(i + 1), ...obj }))
			.join("\n") + "\n"
	);
}
