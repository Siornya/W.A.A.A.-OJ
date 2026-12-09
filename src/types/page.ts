import type { StandingCell } from "../../shared/standings.ts";
import type { PublicSample } from "../../shared/sample.ts";
import type { Draft, StudioDraft, SubmissionLanguage } from "../../shared/problem.ts";

export type User = { id: number; name: string; admin: number; author: number; external: number };
type Problem = {
	number?: number | null;
	id: number;
	published: number | null;
	contest?: number;
	canSubmit?: boolean;
	archive?: boolean;
};
export type ProblemChoice = { id: number; number: number | null; title: string | null };
type Team = { id: number; name: string };
type TeamInfo = Team & { captain: number; joined: number; rating: number; members: Team[] };
type Event = { id: number; name: string; start: number; end: number };
type Job = {
	submissionNumber: number | null;
	revision?: number;
	number?: number | null;
	contest?: number;
	judgement?: number;
	canRejudge?: boolean;
	id: number;
	problem: number;
	rev: number;
	state: string;
	version: number;
	kind: string;
	caseCount?: number;
};
export type ValidatorInsights = {
	reported: number;
	expected: number;
	partial: boolean;
	bounds: { name: string; low: string; high: string; lowHit: string; highHit: string }[];
	features: { name: string; hit: string }[];
	variables?: string[];
	markup: { point: string; groups: number; ids?: number[] }[];
};
export type CaseExecution = {
	pass?: number;
	role?: number;
	verdict?: string;
	status?: string;
	cpuSeconds?: number;
	wallSeconds?: number;
	memoryKiB?: number;
};
export type CaseResult = {
	id: string;
	verdict: string;
	group?: string;
	points?: number;
	executions?: CaseExecution[];
};
export type CaseGroup = { id: string; score: number; maximum: number; eligible: boolean };
type Result = {
	insights?: ValidatorInsights;
	verdict?: string;
	failedCase?: string;
	detail?: string;
	passed?: boolean;
	scoring?: { score: number; maximum: number };
	output?: string;
	truncated?: boolean;
	cases?: CaseResult[];
	groups?: CaseGroup[];
	rows?: {
		program: string;
		point: string;
		expected: string;
		actual: string;
		detail: string;
		toolTest?: boolean;
		group?: string;
	}[];
};
export type Pages = {
	announcement: { id: number; title: string; body: string; published: number };
	home: {
		announcements: {
			items: Omit<Pages["announcement"], "body">[];
			page: number;
			pages: number;
		};
		now: number;
		contests: Event[];
		problems: { id: number; title: string | null; difficulty: string | null }[];
		jobs: Pages["history"]["jobs"];
	};
	contests: {
		now: number;
		admin: boolean;
		problemChoices: ProblemChoice[];
		items: (Event & { entries: number; externalOpen: number; rated: number })[];
	};
	registrations: {
		event: Event;
		closed: boolean;
		entries: { id: number; name: string; roster: string; status: "pending" | "cancelled" | null }[];
	};
	contest: {
		admin: boolean;
		ownStanding: {
			solved: number;
			penalty: number;
			cells: Record<number, StandingCell>;
			place: number | null;
		} | null;
		event: Event & {
			freeze: number;
			unfreezeAt: number | null;
			externalOpen: boolean;
			rated: boolean;
			moderated: boolean;
		};
		phase: "before" | "live" | "after";
		notices: { id: number; position: number | null; title: string; body: string; created: number }[];
		questions: {
			id: number;
			team: string;
			position: number | null;
			body: string;
			created: number;
			answer: string | null;
			answered: number | null;
			publicNotice: number | null;
		}[];
		frozen: boolean;
		awaitingResults: boolean;
		ratingPending: boolean;
		problemCount: number;
		mine: (Team & { status: "pending" | "cancelled" | null }) | null;
		teams: (Team & { members: Team[] })[];
		members: { name: string }[];
		problems: { id: number; title: string; position: number }[];
		standings: {
			entry: number;
			name: string;
			place: number;
			rating: number | null;
			delta: number | null;
			solved: number;
			penalty: number;
			cells: Record<number, StandingCell>;
		}[];
		jobs: {
			submissionNumber: number;
			id: number;
			elapsedSeconds: number | null;
			problem: number;
			name: string;
			state: string;
			verdict: string | null;
			score: number | null;
			failedCase: string | null;
		}[];
	};
	teams: {
		uid: number;
		teams: TeamInfo[];
	};
	team: {
		uid: number;
		team: TeamInfo;
		history: { id: number; name: string; ratedAt: number; rating: number }[];
	};
	lists: {
		items: {
			id: number;
			title: string;
			team: string | null;
			teamPublic: number;
			solved: number;
			total: number;
		}[];
		teams: Team[];
		canPublic: boolean;
		problemChoices: ProblemChoice[];
	};
	list: {
		list: { id: number; title: string; teamName: string | null; team_public: number; revision: number };
		canEdit: boolean;
		canChangeVisibility: boolean;
		problemChoices: ProblemChoice[];
		problems: { id: number; title: string; difficulty: string | null; solved: number }[];
	};
	profile: {
		rating: number;
		info: { motto: string; email: string };
		problems: { id: number; difficulty: string | null; solved: number }[];
		contests: {
			id: number;
			name: string;
			started: number;
			ratedAt: number;
			place: number | null;
			rating: number | null;
			delta: number | null;
		}[];
	};
	help: Record<string, never>;
	options: { info?: Pages["profile"]["info"]; invite?: string; externalInvite?: string };
	index: {
		q: string;
		tag: string;
		progress: string;
		lang: string;
		tags: string[];
		total: number;
		pageNumber: number;
		pages: number;
		items: {
			id: number;
			title: string;
			difficulty: string | null;
			tags: string[];
			solved: boolean;
			personalStatus: string | null;
			score: number | null;
			failedCase: string | null;
			accepted: number;
			submissions: number;
		}[];
	};
	account: { mode: string; loginRequired: boolean };
	admin: { users: User[] };
	author: {
		problems: {
			id: number;
			number: number | null;
			rev: number;
			title: string;
			modifiedAt: number;
			canEdit: number;
		}[];
	};
	studio: {
		canEdit: boolean;
		p: Problem & { rev: number; revision: number };
		d: StudioDraft;
		submissions: {
			submissionNumber: number;
			id: number;
			state: string;
			verdict: string | null;
			score: number | null;
			failedCase: string | null;
			material: number;
		}[];
		trialReports: { id: number; point: string | null }[];
		reports: (Pick<Job, "id" | "rev" | "state"> & {
			revision: number;
			passed: number;
			verdict: string | null;
		})[];
	};
	problem: {
		singleStatement?: boolean;
		lang: "zh" | "en";
		p: Problem;
		d: Pick<Draft, "memory" | "time"> & {
			samples: PublicSample[];
			publicFiles?: Draft["publicFiles"];
			answerCases?: string[];
		};
		t: Record<string, string>;
		preview?: boolean;
		info?: {
			difficulty: string | null;
			externalOpen?: boolean;
			accessLocked?: boolean;
			provider: string | null;
			tags: string[];
			submissions: number;
			accepted: number;
		};
		recent?: (Pick<Job, "id" | "state"> & {
			submissionNumber: number;
			created: string | null;
			verdict: string | null;
			score: number | null;
			failedCase: string | null;
		})[];
	};
	submit: {
		answerCases?: string[];
		languages: SubmissionLanguage[];
		p: Problem & { published: number };
		title: string;
		lang: string;
	};
	history: {
		jobs: (Pick<Job, "id" | "problem" | "state"> & {
			submissionNumber: number;
			version: number | null;
			contest?: number;
			created: string | null;
			title: string | null;
			verdict: string | null;
			score: number | null;
			failedCase: string | null;
		})[];
	};
	job: { j: Job; r: Result };
};
export type Page = { [K in keyof Pages]: { page: K; data: Pages[K] } }[keyof Pages] & {
	token: string;
	user: (User & { hasAvatar: number }) | null;
};
