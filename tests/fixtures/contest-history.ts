import { run } from "../../server/store.ts";

export function addContestProblems(contest: number, problems: number[]) {
	for (const [position, problem] of problems.entries()) {
		run("INSERT INTO problems(id,rev,draft) VALUES(?,1,'{}')", problem);
		const report = run(
			"INSERT INTO jobs(kind,problem,rev,payload,state) VALUES('verify',?,1,'{}','done')",
			problem,
		);
		run("INSERT INTO versions VALUES(?,?,1,'{}',?)", problem, problem, report.lastInsertRowid);
		run("INSERT INTO contest_problems VALUES(?,?,?,?)", contest, problem, problem, position);
	}
}

// Historical submissions for scoreboard tests. Timestamps are Unix seconds.
export function submitAt(
	entry: number,
	problem: number,
	time: number,
	verdict?: string,
	user: number | null = null,
) {
	const job = run(
		"INSERT INTO jobs(kind,problem,user,rev,payload,state,result,created) VALUES('submit',?,?,1,'{}',?,?,datetime(?,'unixepoch'))",
		problem,
		user,
		verdict ? "done" : "queued",
		verdict ? JSON.stringify({ verdict }) : null,
		time,
	).lastInsertRowid;
	run("INSERT INTO contest_jobs VALUES(?,?)", job, entry);
	return job;
}
