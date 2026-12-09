import { rankRows, recordSolve, type StandingCell } from "../shared/standings.ts";
import { all, one } from "./store.ts";

export function penalizedVerdict(verdict: string) {
	return !["AC", "CE", "JE", "SE", "SKIPPED"].includes(verdict);
}
export function standings(e: { id: number; start: number; end: number }, until = e.end, hideFrom = Infinity) {
	const teams = all(
		"SELECT id,name FROM contest_entries WHERE contest=? AND id NOT IN (SELECT entry FROM registration_status) ORDER BY id",
		e.id,
	);
	const rows = teams.map((t) => ({
		entry: Number(t.id),
		name: String(t.name),
		place: 0,
		solved: 0,
		penalty: 0,
		last: 0,
		participated: false,
		firstACs: new Map<number, number>(),
		cells: {} as Record<number, StandingCell>,
	}));
	const byId = new Map(rows.map((row) => [row.entry, row]));
	const jobs = all(
		`SELECT cj.entry,j.user,cp.position,unixepoch(j.created) AS time,j.state,json_extract(j.result,'$.verdict') AS verdict
		FROM contest_entries e JOIN contest_jobs cj ON cj.entry=e.id JOIN jobs j ON j.id=cj.job
		JOIN contest_problems cp ON cp.contest=e.contest AND cp.problem=j.problem
		WHERE e.contest=? AND e.id NOT IN (SELECT entry FROM registration_status) AND j.kind='submit' AND unixepoch(j.created)<? ORDER BY j.created,j.id`,
		e.id,
		until,
	);
	for (const job of jobs) {
		const row = byId.get(Number(job.entry))!;
		if (job.state === "done" && job.verdict && !["JE", "SE", "SKIPPED"].includes(String(job.verdict)))
			row.participated = true;
		const cell = (row.cells[Number(job.position)] ??= { wrong: 0, minute: null, pending: 0 });
		if (cell.minute !== null) continue;
		if (Number(job.time) >= hideFrom || job.state !== "done") {
			cell.pending++;
			continue;
		}
		if (job.verdict === "AC") {
			cell.minute = Math.floor((Number(job.time) - e.start) / 60);
			recordSolve(row, cell.minute, cell.wrong);
			const uid = Number(job.user);
			row.firstACs.set(uid, (row.firstACs.get(uid) ?? 0) + 1);
		} else if (penalizedVerdict(String(job.verdict))) cell.wrong++;
	}
	return rankRows(rows);
}
export function awaitingResults(id: number) {
	return !!one(
		`SELECT 1 FROM contest_entries e JOIN contest_jobs cj ON cj.entry=e.id JOIN jobs j ON j.id=cj.job
		JOIN contest_settings s ON s.contest=e.contest
		WHERE e.contest=? AND e.id NOT IN (SELECT entry FROM registration_status) AND j.kind='submit' AND unixepoch(j.created)<s.ends_at AND j.state<>'done' LIMIT 1`,
		id,
	);
}

export type ContestTiming = { start: number; end: number; freeze: number; unfreezeAt: number | null };

export function scoreboardFrozen(e: ContestTiming, now: number) {
	return e.freeze > 0 && now >= e.end - e.freeze * 60 && (e.unfreezeAt === null || now < e.unfreezeAt);
}

// Used with contest_settings aliased as s, after the contest end.
export const awaitingUnfreeze =
	"(s.freeze_minutes>0 AND (s.unfreeze_at IS NULL OR s.unfreeze_at>unixepoch()))";
