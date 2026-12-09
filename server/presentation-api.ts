import { createHash, createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { Router, type Response } from "express";
import { readContestFeed, type FeedObject } from "./contest-feed.ts";
import { contestEvent } from "./contests.ts";
import { all, db, one, secret, tx } from "./store.ts";

export function cdsPassword(contest: number, role: "cds" | "studio" = "cds") {
	return createHmac("sha256", secret)
		.update((role === "cds" ? "icpc-presentation:" : "icpc-studio:") + contest)
		.digest("base64url");
}

type Change = { token: string; type: string; id?: string; data: FeedObject["data"] | null };
class ContestStream {
	readonly journal: Change[] = [];
	private objects = new Map<string, FeedObject>();
	private revision = "";
	refresh(id: number) {
		const e = contestEvent(id);
		const now = Math.floor(Date.now() / 1000);
		const phase = [e.start, e.end - e.freeze * 60, e.end, e.unfreezeAt].map(
			(t) => t !== null && t <= now,
		);
		// data_version includes worker commits. total_changes includes writes by this web process.
		const rev = JSON.stringify([
			one("SELECT total_changes() AS local,data_version FROM pragma_data_version"),
			phase,
		]);
		if (rev === this.revision) return;
		const changes = tx(() => {
			// Restore persisted cursors after an idle period, restart, or a write by another web process.
			for (const row of all(
				"SELECT event FROM presentation_events WHERE contest=? AND seq>? ORDER BY seq",
				id,
				this.journal.length,
			)) {
				const change: Change = JSON.parse(String(row.event));
				const key = change.type + "/" + (change.id ?? "");
				if (change.data === null) this.objects.delete(key);
				else this.objects.set(key, { type: change.type, id: change.id, data: change.data });
				this.journal.push(change);
			}
			const objects = new Map<string, FeedObject>();
			for (const object of readContestFeed(contestEvent(id), "display"))
				objects.set(object.type + "/" + (object.id ?? ""), object);
			const pending: Change[] = [];
			const insert = db.prepare("INSERT INTO presentation_events(contest,seq,event) VALUES(?,?,?)");
			const append = (o: FeedObject, deleted = false) => {
				const seq = this.journal.length + pending.length + 1;
				const change = { ...o, data: deleted ? null : o.data, token: seq + "." + randomUUID() };
				insert.run(id, seq, JSON.stringify(change));
				pending.push(change);
			};
			for (const [key, o] of this.objects) if (!objects.has(key)) append(o, true);
			for (const [key, o] of objects)
				if (JSON.stringify(this.objects.get(key)?.data) !== JSON.stringify(o.data)) append(o);
			return { objects, pending };
		});
		for (const change of changes.pending) this.journal.push(change);
		this.objects = changes.objects;
		this.revision = rev;
	}
}

const streams = new Map<number, { stream: ContestStream; clients: number; idle?: NodeJS.Timeout }>();
function subscribe(id: number, since: unknown, res: Response) {
	let cached = streams.get(id);
	if (!cached) cached = { stream: new ContestStream(), clients: 0 };
	const { stream } = cached;
	stream.refresh(id);
	let cursor = 0;
	if (since !== undefined) {
		if (typeof since !== "string") return res.status(400).json({ message: "Invalid event token" });
		const [position] = since.split(".");
		cursor = Number(position);
		if (!Number.isSafeInteger(cursor) || cursor < 1 || stream.journal[cursor - 1]?.token !== since)
			return res.status(400).json({ message: "Unknown event token" });
	}
	streams.set(id, cached);
	clearTimeout(cached.idle);
	cached.clients++;
	res.set({ "Content-Type": "application/x-ndjson", "X-Accel-Buffering": "no" }).flushHeaders();
	let heartbeat = Date.now();
	function send() {
		try {
			if (res.writableNeedDrain || res.destroyed) return;
			stream.refresh(id);
			while (cursor < stream.journal.length)
				if (!res.write(JSON.stringify(stream.journal[cursor++]) + "\n")) return;
			if (Date.now() - heartbeat >= 10000) {
				res.write("\n");
				heartbeat = Date.now();
			}
		} catch {
			res.destroy();
		}
	}
	const timer = setInterval(send, 2000);
	res.on("drain", send);
	res.once("close", () => {
		clearInterval(timer);
		res.off("drain", send);
		if (--cached.clients === 0) cached.idle = setTimeout(() => streams.delete(id), 60000).unref();
	});
	send();
}

export const presentationApi = Router();
presentationApi.use((req, res, next) => {
	res.set("Cache-Control", "private, no-store");
	const basic = /^Basic ([a-z\d+/]+=*)$/i.exec(req.get("authorization") ?? "");
	const credentials = Buffer.from(basic?.[1] ?? "", "base64").toString();
	const match = /^(cds|studio)-([1-9]\d*):([\w-]{43})$/.exec(credentials);
	const cid = Number(match?.[2]);
	if (
		!match ||
		!Number.isSafeInteger(cid) ||
		!timingSafeEqual(
			Buffer.from(match[3]),
			Buffer.from(cdsPassword(cid, match[1] === "studio" ? "studio" : "cds")),
		)
	)
		return res.status(401).set("WWW-Authenticate", 'Basic realm="OJ presentation feed"').end();
	res.locals.cdsContest = cid;
	res.locals.studio = match[1] === "studio";
	next();
});
presentationApi.get("/", (_req, res) =>
	res.json({
		version: "2023-06",
		version_url: "https://ccs-specs.icpc.io/2023-06/contest_api",
		name: "W.A.A.A. OJ",
	}),
);
presentationApi.get("/contests/:cid/event-feed", (req, res) => {
	if (String(res.locals.cdsContest) !== req.params.cid) return res.sendStatus(404);
	subscribe(res.locals.cdsContest, req.query.since_token, res);
});
// One consistent view across the REST collections. The revision is optional for other Contest API clients.
type Snapshot = { dbVersion: string; revision: string; objects: FeedObject[] };
const snapshots = new Map<string, Snapshot>();
function restSnapshot(id: number, studio: boolean) {
	const key = (studio ? "studio:" : "display:") + id;
	const old = snapshots.get(key);
	const e = contestEvent(id);
	const now = Math.floor(Date.now() / 1000);
	const milestones = [e.start, e.end - e.freeze * 60, e.end, e.unfreezeAt];
	const dbVersion = JSON.stringify([
		one("SELECT total_changes() AS local,data_version FROM pragma_data_version"),
		milestones.map((t) => t !== null && now >= t),
	]);
	if (old?.dbVersion === dbVersion) return old;
	const objects = tx(() => readContestFeed(contestEvent(id), studio ? "studio" : "display"), "read");
	const revision = createHash("sha256").update(JSON.stringify(objects)).digest("base64url");
	const snap = { dbVersion, revision, objects };
	snapshots.delete(key);
	if (snapshots.size >= 16) snapshots.delete(snapshots.keys().next().value!);
	snapshots.set(key, snap);
	return snap;
}
presentationApi.get(
	["/contests", "/contests/:cid", "/contests/:cid/:collection", "/contests/:cid/:collection/:object"],
	(req, res) => {
		const id = res.locals.cdsContest;
		if (req.params.cid && req.params.cid !== String(id)) return res.sendStatus(404);
		const { objects, revision } = restSnapshot(id, !!res.locals.studio);
		res.set("X-Contest-Revision", revision);
		if (req.params.cid && !req.params.collection) res.set("ETag", '"' + revision + '"');
		if (!req.params.cid) return res.json([objects[0].data]);
		const type = String(req.params.collection ?? "contest");
		const found = objects.filter((o) => o.type === type);
		if (req.params.object || type === "contest" || type === "state") {
			const o = found.find((o) => !req.params.object || o.id === req.params.object);
			return o ? res.json(o.data) : res.sendStatus(404);
		}
		if (
			![
				"problems",
				"teams",
				"submissions",
				"judgements",
				"languages",
				"judgement-types",
				"groups",
				"organizations",
			].includes(type)
		)
			return res.sendStatus(404);
		res.json(found.map((o) => o.data));
	},
);
presentationApi.use((_req, res) => res.sendStatus(404));
