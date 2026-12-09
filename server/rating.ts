import { all, one, run, tx } from "./store.ts";
import { standings, awaitingResults, awaitingUnfreeze } from "./standings.ts";

export function personalRating(
	user: number,
	time = Math.floor(Date.now() / 1000),
	lastId = Number.MAX_SAFE_INTEGER,
) {
	const row = one(
		`SELECT rating_after FROM rating_history WHERE user=? AND (effective_at,contest)<=(?,?)
		ORDER BY effective_at DESC,contest DESC LIMIT 1`,
		user,
		time,
		lastId,
	);
	return Number(row?.rating_after ?? 1500);
}

export function memberAverage(values: number[]) {
	return values.reduce((sum, value) => sum + value, 0) / values.length;
}

type RatedEvent = { id: number; start: number; end: number };

function settle(e: RatedEvent) {
	run("DELETE FROM rating_changes WHERE contest=?", e.id);
	const ranking = standings(e).filter((r) => r.participated);
	if (ranking.length < 2 || !ranking.some((r) => r.solved)) return;
	const units = ranking.map((r) => {
		const users = all("SELECT user FROM contest_roster WHERE entry=? ORDER BY user", r.entry).map((m) =>
			Number(m.user),
		);
		return { ...r, users, rating: memberAverage(users.map((u) => personalRating(u, e.start))) };
	});
	for (const unit of units) {
		let difference = 0;
		for (const opponent of units) {
			if (unit === opponent) continue;
			const actual = unit.place === opponent.place ? 0.5 : Number(unit.place < opponent.place);
			const expected = 1 / (1 + 10 ** ((opponent.rating - unit.rating) / 400));
			difference += actual - expected;
		}
		const unitDelta = (32 * difference) / (units.length - 1);
		for (const user of unit.users) {
			const credit = unit.firstACs.get(user) ?? 0;
			const delta =
				unitDelta > 0 && unit.solved
					? unitDelta * (0.75 + (0.25 * unit.users.length * credit) / unit.solved)
					: unitDelta;
			// Concurrent contests share a starting baseline but their earned changes accumulate at finish.
			const previous = personalRating(user, e.end, e.id - 1);
			run(
				"INSERT INTO rating_changes(contest,user,rating_after,delta,unit_delta) VALUES(?,?,?,?,?)",
				e.id,
				user,
				previous + delta,
				delta,
				unitDelta,
			);
		}
	}
}

const eventTimes = `FROM rated_contests r JOIN contest_settings s ON s.contest=r.contest JOIN contests c ON c.id=r.contest`;
function firstDirty() {
	return one(`SELECT c.id,s.ends_at AS end,${awaitingUnfreeze} AS held ${eventTimes} WHERE r.dirty=1 AND s.ends_at<=unixepoch()
		ORDER BY s.ends_at,c.id LIMIT 1`);
}

export function settleRatings() {
	const dirty = firstDirty();
	if (!dirty || dirty.held || awaitingResults(Number(dirty.id))) return;
	tx(() => {
		const first = firstDirty();
		if (!first) return;
		const events = all(
			`SELECT c.id,c.starts_at AS start,s.ends_at AS end,${awaitingUnfreeze} AS held ${eventTimes}
			WHERE (s.ends_at,c.id)>=(?,?) AND s.ends_at<=unixepoch() ORDER BY s.ends_at,c.id`,
			first.end,
			first.id,
		);
		for (const row of events) {
			const e = { id: Number(row.id), start: Number(row.start), end: Number(row.end) };
			if (row.held || awaitingResults(e.id)) {
				run("UPDATE rated_contests SET dirty=1 WHERE contest=?", e.id);
				break;
			}
			settle(e);
			run("UPDATE rated_contests SET dirty=0 WHERE contest=?", e.id);
		}
	});
}
