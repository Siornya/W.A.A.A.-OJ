<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, shallowRef, watch } from "vue";
import { problemLetter, type StandingRow } from "../../shared/standings.ts";
import StandingsCell from "../components/StandingsCell.vue";

type Mode = "board" | "clock" | "queue" | "resolve";
type Phase = "before" | "live" | "frozen" | "judging" | "finished";
type Display = {
	title: string;
	mode: Mode;
	phase: Phase;
	now: number;
	start: number;
	end: number;
	problemCount: number;
	rows?: (Omit<StandingRow, "entry"> & { entry: string })[];
	total?: number;
	step?: number;
	focus?: { team: string; problem: number; solved: boolean } | null;
	queue?: { id: string; team: string; problem: number; minute: number; result: string }[];
};
type Director = {
	title: string;
	phase: Phase;
	revision: number;
	playing: boolean;
	speed: number;
	total: number;
	step: number;
	screens: { name: string; mode: Mode; online: boolean }[];
};
const speeds = [0.5, 1, 2, 4];
const modes: Record<Mode, string> = {
	board: "实时榜单",
	clock: "比赛时钟",
	queue: "评测队列",
	resolve: "赛后滚榜",
};
const phases: Record<Phase, string> = {
	before: "等待开赛",
	live: "比赛中",
	frozen: "已封榜",
	judging: "等待评测",
	finished: "比赛结束",
};
const director = location.pathname === "/director";
const endpoint = "/api" + location.pathname;
const display = shallowRef<Display>();
const panel = shallowRef<Director>();
const selected = ref("");
const target = computed(() => panel.value?.screens.find((s) => s.name === selected.value));
const busy = ref(false);
const error = ref("");
const commandError = ref("");
const viewport = ref<HTMLElement>();
const connected = new AbortController();
const title = computed(() => display.value?.title ?? panel.value?.title ?? "比赛现场");
const phaseLabel = computed(() => {
	const s = display.value;
	if (s?.mode === "resolve" && s.total) {
		if (s.step === s.total) return "最终排名";
		return s.step ? "滚榜中" : "等待揭榜";
	}
	const phase = s?.phase ?? panel.value?.phase;
	return phase ? phases[phase] : "";
});
const clockValue = computed(() => {
	const s = display.value;
	if (!s) return "";
	const seconds = Math.max(0, (s.now < s.start ? s.start : s.end) - s.now);
	return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
		.map((value) => String(value).padStart(2, "0"))
		.join(":");
});
const focused = computed(() => display.value?.rows?.find((r) => r.entry === display.value?.focus?.team));
let timer: ReturnType<typeof setTimeout>;
let rotation: ReturnType<typeof setInterval>;
const rotate = ref(true);
let etag = "";
function accept(state: Director) {
	if (panel.value && state.revision < panel.value.revision) return;
	panel.value = state;
	if (!selected.value && state.screens.length) selected.value = state.screens[0].name;
}
async function request(init?: RequestInit) {
	const res = await fetch(endpoint, { ...init, signal: connected.signal, cache: "no-store" });
	if (!res.ok) throw Error((await res.text()) || "请求失败 " + res.status);
	return res.json();
}
async function poll() {
	try {
		if (director) accept((await request()) as Director);
		else {
			const response = await fetch(endpoint, {
				headers: etag ? { "If-None-Match": etag } : {},
				signal: connected.signal,
				cache: "no-store",
			});
			if (response.status !== 304) {
				if (!response.ok) throw Error(String(response.status));
				display.value = (await response.json()) as Display;
				etag = response.headers.get("etag") ?? "";
			}
		}
		error.value = "";
	} catch {
		if (!connected.signal.aborted) error.value = "连接中断，正在重连";
	} finally {
		if (!connected.signal.aborted) {
			const resolving = director ? panel.value?.playing : display.value?.mode === "resolve";
			timer = setTimeout(poll, resolving && !error.value ? 250 : 1000);
		}
	}
}
async function command(body: object) {
	if (!panel.value || busy.value) return;
	busy.value = true;
	try {
		accept(
			(await request({
				method: "POST",
				headers: { "Content-Type": "application/json", "X-Presentation-Command": "1" },
				body: JSON.stringify({ ...body, revision: panel.value.revision }),
			})) as Director,
		);
		commandError.value = "";
	} catch (e) {
		commandError.value = e instanceof Error ? e.message : "操作失败";
	} finally {
		busy.value = false;
	}
}
function seek(step: number) {
	if (panel.value && step >= 0 && step <= panel.value.total && step !== panel.value.step)
		void command({ op: "seek", step });
}
function changeSpeed(speed: number) {
	if (panel.value && speed !== panel.value.speed) void command({ op: "speed", speed });
}
function keys(event: KeyboardEvent) {
	if (
		!director ||
		!panel.value ||
		event.altKey ||
		event.ctrlKey ||
		event.metaKey ||
		event.repeat ||
		(event.target instanceof Element &&
			(event.target.closest("input,select,textarea") ||
				(event.key === " " && event.target.closest("button"))))
	)
		return;
	const key = event.key.toLowerCase();
	if (["-", "+", "="].includes(key)) {
		event.preventDefault();
		const offset = event.key === "-" ? -1 : 1;
		const index = Math.max(0, Math.min(speeds.length - 1, speeds.indexOf(panel.value.speed) + offset));
		changeSpeed(speeds[index]);
	} else if (["arrowright", " ", "arrowleft", "b"].includes(key)) {
		event.preventDefault();
		seek(panel.value.step + (key === "arrowleft" || key === "b" ? -1 : 1));
	}
}
function rotatePage() {
	const el = viewport.value;
	if (!el || !rotate.value || display.value?.mode !== "board" || el.scrollHeight <= el.clientHeight) return;
	const bottom = el.scrollTop + el.clientHeight >= el.scrollHeight - 2;
	el.scrollTo({
		top: bottom ? 0 : el.scrollTop + el.clientHeight - (el.querySelector("thead")?.offsetHeight ?? 0),
		behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth",
	});
}
async function fullscreen() {
	try {
		if (document.fullscreenElement) await document.exitFullscreen();
		else await document.documentElement.requestFullscreen();
		commandError.value = "";
	} catch {
		commandError.value = "请使用浏览器全屏命令";
	}
}
watch(title, (t) => {
	document.title = t + (director ? " · 导播" : " · 大屏");
});
watch(
	() => [display.value?.mode, display.value?.step].join("/"),
	async () => {
		await nextTick();
		if (display.value?.focus)
			viewport.value?.querySelector("[data-focused=true]")?.scrollIntoView({ block: "center" });
		else viewport.value?.scrollTo({ top: 0 });
	},
);
onMounted(() => {
	void poll();
	rotation = setInterval(rotatePage, 6500);
	document.addEventListener("keydown", keys);
});
onUnmounted(() => {
	connected.abort();
	clearTimeout(timer);
	clearInterval(rotation);
	document.removeEventListener("keydown", keys);
});
</script>
<template>
	<main>
		<header>
			<div>
				<p>{{ director ? "现场导播" : display ? modes[display.mode] : "现场大屏" }}</p>
				<h1>{{ title }}</h1>
			</div>
			<strong v-if="phaseLabel" class="status">{{ phaseLabel }}</strong>
		</header>
		<p v-if="error || commandError" role="alert">{{ error || commandError }}</p>
		<section v-if="director && panel" class="console">
			<div>
				<h2>现场屏幕</h2>
				<p v-if="!panel.screens.length">在投屏电脑打开 /screen/main，连接后即可分配画面。</p>
				<button
					v-for="s in panel.screens"
					:key="s.name"
					:aria-pressed="selected === s.name"
					@click="selected = s.name"
				>
					<b>{{ s.name }}</b> · {{ s.online ? modes[s.mode] : "离线" }}
				</button>
			</div>
			<div v-if="target">
				<h2>{{ target.name }} 的画面</h2>
				<button
					v-for="(label, mode) in modes"
					:key="mode"
					:disabled="busy || !target.online"
					:aria-pressed="target.mode === mode"
					@click="command({ op: 'assign', screen: target.name, mode })"
				>
					{{ label }}
				</button>
			</div>
			<div>
				<h2>滚榜进度</h2>
				<p v-if="!panel.total">比赛结束且评测完成后，可在这里揭晓封榜期间的提交。</p>
				<p v-else role="status">已揭晓 {{ panel.step }} / {{ panel.total }}</p>
				<label>
					播放速度
					<select
						:value="panel.speed"
						:disabled="busy"
						@change="changeSpeed(Number(($event.target as HTMLSelectElement).value))"
					>
						<option v-for="rate in speeds" :key="rate" :value="rate">{{ rate }}×</option>
					</select>
				</label>
				<button
					:disabled="busy || (!panel.playing && panel.step >= panel.total)"
					@click="command({ op: panel.playing ? 'pause' : 'play' })"
				>
					{{ panel.playing ? "暂停播放" : "自动播放" }}
				</button>
				<button :disabled="busy || !panel.step" @click="seek(panel.step - 1)">上一步</button>
				<button :disabled="busy || panel.step >= panel.total" @click="seek(panel.step + 1)">
					揭晓下一题
				</button>
				<button :disabled="busy || !panel.step" @click="seek(0)">回到封榜</button>
			</div>
		</section>
		<template v-else-if="display">
			<section v-if="display.mode === 'clock'" class="clock">
				<p>
					{{
						display.now < display.start
							? "距开赛"
							: display.now < display.end
								? "距结束"
								: "比赛已结束"
					}}
				</p>
				<strong>{{ clockValue }}</strong>
			</section>
			<section v-else ref="viewport" class="board" aria-label="现场榜单" tabindex="0">
				<table v-if="display.mode === 'queue'">
					<thead>
						<tr>
							<th>提交</th>
							<th>队伍</th>
							<th>题目</th>
							<th>比赛分钟</th>
							<th>判定</th>
						</tr>
					</thead>
					<tbody>
						<tr v-for="j in display.queue" :key="j.id">
							<td>{{ j.id }}</td>
							<th scope="row">{{ j.team }}</th>
							<td>{{ problemLetter(j.problem) }}</td>
							<td>{{ j.minute }}</td>
							<td>{{ j.result }}</td>
						</tr>
					</tbody>
				</table>
				<table v-else-if="display.rows?.length">
					<thead>
						<tr>
							<th>排名</th>
							<th>队伍</th>
							<th>通过</th>
							<th>罚时</th>
							<th v-for="p in display.problemCount" :key="p">{{ problemLetter(p - 1) }}</th>
						</tr>
					</thead>
					<TransitionGroup tag="tbody" name="rank"
						><tr
							v-for="r in display.rows"
							:key="r.entry"
							:class="{ active: r.entry === display.focus?.team }"
						>
							<td>{{ r.place }}</td>
							<th scope="row">{{ r.name }}</th>
							<td>{{ r.solved }}</td>
							<td>{{ r.penalty }}</td>
							<StandingsCell
								v-for="p in display.problemCount"
								:key="p"
								pending-only
								:cell="r.cells[p - 1]"
								:data-focused="
									display.focus?.team === r.entry && display.focus?.problem === p - 1
								"
							/></tr
					></TransitionGroup>
				</table>
				<p v-else>{{ display.phase === "before" ? "比赛开始后公布榜单" : "暂无参赛队伍" }}</p>
			</section>
			<footer>
				<span role="status" v-if="display.total"
					>已揭晓 {{ display.step }} / {{ display.total }}
					<template v-if="focused && display.focus">
						· {{ focused.name }} · {{ problemLetter(display.focus.problem) }}
						{{ display.focus.solved ? "通过" : "未通过" }} · 第 {{ focused.place }} 名</template
					></span
				>
				<div>
					<button v-if="display.mode === 'board'" @click="rotate = !rotate">
						{{ rotate ? "暂停轮播" : "继续轮播" }}
					</button>
					<button @click="fullscreen">全屏</button>
				</div>
			</footer>
		</template>
	</main>
</template>
<style>
:root {
	color-scheme: dark;
	--mint: #8ddac0;
	--brick: #f5a397;
	font:
		16px system-ui,
		sans-serif;
	background: #171c1b;
	color: #eef2e9;
}
* {
	box-sizing: border-box;
}
body {
	margin: 0;
}
main {
	height: 100dvh;
	display: flex;
	flex-direction: column;
	padding: clamp(14px, 2.5vw, 48px);
	gap: 1rem;
	font-variant-numeric: tabular-nums;
}
header,
footer {
	display: flex;
	align-items: center;
	justify-content: space-between;
	gap: 1em;
}
header {
	border-bottom: 1px solid #4c5550;
	padding-bottom: 0.8em;
}
header p,
.clock p {
	color: #a5c1b4;
	margin: 0;
}
h1 {
	font-size: clamp(1.6rem, 3.3vw, 3.5rem);
	margin: 0.1em 0 0;
}
.status {
	white-space: nowrap;
}
.console,
.board {
	overflow: auto;
}
.board {
	flex: 1;
}
.board table {
	width: 100%;
	border-spacing: 0;
	font-size: clamp(1rem, 1.55vw, 2rem);
}
th,
td {
	text-align: center;
	padding: 0.55em 0.42em;
}
.board thead th {
	position: sticky;
	top: 0;
	background: #29332f;
	z-index: 1;
}
.board th[scope="row"] {
	text-align: left;
	overflow-wrap: anywhere;
}
tbody tr:nth-child(even) {
	background: #202824;
}
tbody tr.active {
	background: #304c40;
}
[data-focused="true"] {
	outline: 2px solid var(--mint);
	outline-offset: -2px;
}
button,
select {
	font: inherit;
	color: inherit;
	background: #26312d;
	border: 1px solid #607168;
	border-radius: 0.3em;
	padding: 0.5em 0.8em;
	margin: 0.2em;
	cursor: pointer;
}
button[aria-pressed="true"] {
	background: #355d4e;
	border-color: var(--mint);
}
button:disabled,
select:disabled {
	opacity: 0.45;
	cursor: default;
}
.console {
	max-width: 70em;
}
.console > div {
	padding: 0.4em 0 1em;
}
.clock {
	flex: 1;
	display: grid;
	align-content: center;
	text-align: center;
}
.clock strong {
	font-size: clamp(3rem, 15vw, 17rem);
	line-height: 1.2;
}
.clock p {
	font-size: clamp(1.2rem, 3vw, 4rem);
}
footer div {
	margin-left: auto;
}
.rank-move {
	transition: transform 0.55s ease;
}
[role="alert"] {
	color: #ffc092;
}
@media (prefers-reduced-motion: reduce) {
	.rank-move {
		transition: none;
	}
}
</style>
