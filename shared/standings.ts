export type StandingCell = { wrong: number; minute: number | null; pending: number };
export type StandingRow = {
	entry: number;
	name: string;
	place: number;
	solved: number;
	penalty: number;
	last: number;
	cells: Record<number, StandingCell>;
};

export function recordSolve(row: StandingRow, minute: number, wrong: number) {
	row.solved++;
	row.penalty += minute + wrong * 20;
	row.last = Math.max(row.last, minute);
}

export function rankRows<T extends StandingRow>(rows: T[]) {
	const compare = (a: T, b: T) => b.solved - a.solved || a.penalty - b.penalty || a.last - b.last;
	rows.sort((a, b) => compare(a, b) || a.name.localeCompare(b.name, "zh") || a.entry - b.entry);
	for (const [i, row] of rows.entries())
		row.place = i && compare(row, rows[i - 1]) === 0 ? rows[i - 1].place : i + 1;
	return rows;
}

export function problemLetter(position: number): string {
	const digit = String.fromCharCode(65 + (position % 26));
	return position < 26 ? digit : problemLetter(Math.floor(position / 26) - 1) + digit;
}
