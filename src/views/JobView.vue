<script setup lang="ts">
import { onMounted, onUnmounted } from "vue";
import { verdictClass, verdictLabel } from "../verdict.ts";
import ValidatorReport from "../components/ValidatorReport.vue";
import ResultCases from "../components/ResultCases.vue";
import Form from "../components/ActionForm.vue";
import type { Pages } from "../types/page.ts";
const props = defineProps<Pages["job"]>();
// The page subscribes to a server-sent state stream, so it switches to the result the
// moment the worker finishes. Polling stays as a fallback when EventSource is unavailable.
const POLL_DELAYS = [1200, 2500, 4000, 6000, 9000, 12000];
const POLL_DEADLINE = 10 * 60 * 1000;
let source: EventSource | undefined;
let poll: ReturnType<typeof setTimeout> | undefined;
let attempts = 0;
let deadline = 0;
let polling = false;
function finish() {
	source?.close();
	source = undefined;
	clearTimeout(poll);
	location.reload();
}
async function check() {
	if (props.j.state === "done") return;
	if (document.hidden) {
		poll = setTimeout(check, 5000);
		return;
	}
	try {
		const response = await fetch("/api/jobs/" + props.j.id + "/state", { cache: "no-store" });
		if (response.ok) {
			const { state } = (await response.json()) as { state: string };
			if (state === "done") {
				finish();
				return;
			}
		}
	} catch {
		// Ignore transient network errors; the next attempt retries.
	}
	if (Date.now() >= deadline) return;
	const base = POLL_DELAYS[Math.min(attempts, POLL_DELAYS.length - 1)];
	attempts++;
	poll = setTimeout(check, Math.round(base * (0.85 + Math.random() * 0.3)));
}
function startPolling() {
	if (polling || props.j.state === "done") return;
	polling = true;
	deadline = Date.now() + POLL_DEADLINE;
	void check();
}
function startPush() {
	if (typeof EventSource === "undefined") {
		startPolling();
		return;
	}
	source = new EventSource("/api/jobs/" + props.j.id + "/events");
	source.addEventListener("state", (event) => {
		const { state } = JSON.parse((event as MessageEvent<string>).data) as { state: string };
		if (state === "done") finish();
	});
	source.onerror = () => {
		source?.close();
		source = undefined;
		startPolling();
	};
}
function onVisible() {
	if (!document.hidden && polling) {
		clearTimeout(poll);
		void check();
	}
}
onMounted(() => {
	// Only the pending grid refreshes itself; verify/trial and hidden cases keep their page.
	if (props.j.state === "done" || !props.j.caseCount) return;
	startPush();
	document.addEventListener("visibilitychange", onVisible);
});
onUnmounted(() => {
	source?.close();
	clearTimeout(poll);
	document.removeEventListener("visibilitychange", onVisible);
});
</script>
<template>
	<p class="meta">{{ j.number ? "P" + j.number : "未发布草稿" }}</p>
	<h1 class="section-bar">
		<template v-if="j.kind === 'verify'">验题报告 r{{ j.revision }}</template>
		<template v-else-if="j.kind === 'submit'">提交结果 #{{ j.submissionNumber }}</template>
		<template v-else>测试报告 #{{ j.id }}</template>
	</h1>
	<template v-if="j.state !== 'done'">
		<p role="status">
			{{ j.state === "queued" ? "排队中，等待 worker" : "评测中" }}
		</p>
		<ResultCases v-if="j.caseCount" pending :count="j.caseCount" :state="j.state" />
	</template>
	<template v-else-if="j.kind === 'verify' || j.kind === 'trial'"
		><h2 class="result" :class="r.verdict ? verdictClass(r.verdict) : r.passed ? 'good' : 'bad'">
			{{
				r.verdict ||
				(j.kind === "trial"
					? r.passed
						? "试跑完成"
						: "试跑异常"
					: r.passed
						? "验题通过"
						: "验题未通过")
			}}
		</h2>
		<p>{{ r.detail }}</p>
		<p v-if="r.passed && j.kind === 'verify'">
			<a :href="'/api/jobs/' + j.id + '/data'">查看验过的输入与标准输出</a>
		</p>
		<ValidatorReport v-if="r.insights" :key="j.id" :report="r.insights" :job="j.id" />
		<ul v-if="r.rows?.length" class="sheet report-results" aria-label="报告明细">
			<li v-for="(row, index) in r.rows" :key="index">
				<div class="result-line">
					<strong>{{ row.program }}</strong>
					<span v-if="row.toolTest">用例 {{ row.point }}</span>
					<span v-else-if="row.point !== '—'">{{
						/^\d+$/.test(row.point) ? "测试点 " + row.point : row.point
					}}</span>
					<span v-if="row.toolTest && row.program === 'validator'">{{
						row.group ? "分组 " + row.group : "无分组"
					}}</span>
					<span>预期 {{ row.expected }}</span>
					<span>实际 <b>{{ row.actual }}</b></span>
					<strong v-if="row.toolTest" :class="row.expected === row.actual ? 'good' : 'bad'">{{
						row.expected === row.actual ? "符合预期" : "与预期不符"
					}}</strong>
				</div>
				<p v-if="row.detail?.trimEnd()" class="diagnostic">{{ row.detail.trimEnd() }}</p>
			</li>
		</ul> </template
	><template v-else
		><h2 class="result" :class="verdictClass(r.verdict, r.scoring?.score)">
			{{ verdictLabel(r.verdict, r.failedCase) }}
		</h2>
		<p v-if="j.judgement">评测 #{{ j.judgement }}</p>
		<p v-if="r.scoring">得分 {{ r.scoring.score }} / {{ r.scoring.maximum }}</p>
		<p v-if="r.run">CPU {{ Math.round(r.run.cpuSeconds * 1000) }} ms · 内存 {{ r.run.memoryKiB }} KiB</p>
		<ResultCases v-if="r.cases?.length" :cases="r.cases" :groups="r.groups" />
		<pre v-if="r.detail">{{ r.detail }}</pre>
	</template>
	<Form inline-feedback v-if="j.canRejudge" :target="'/submit/' + j.submissionNumber + '/rejudge'"
		><button>重新评测</button></Form
	>
	<a
		:href="
			j.kind === 'trial'
				? '/studio/' + j.problem + '#cases'
				: j.kind === 'verify'
					? '/studio/' + j.problem + '#verify'
					: '/p/' + j.number + (j.contest ? '?contest=' + j.contest : '')
		"
		>{{ ["verify", "trial"].includes(j.kind) ? "返回工作台" : "查看题目" }}</a
	>
</template>

<style scoped>
.report-results {
	list-style: none;
}
.report-results li {
	padding-block: 10px;
	border-bottom: 1px solid var(--line);
}
.report-results li:last-child {
	border-bottom: 0;
}
.result-line {
	display: flex;
	flex-wrap: wrap;
	gap: 4px 18px;
}
.result-line > :is(.good, .bad) {
	align-self: center;
	line-height: 1.35;
	padding-block: 0.25em 0;
	padding-inline: 8px;
}
.diagnostic {
	margin-block-start: 4px;
	white-space: pre-wrap;
	overflow-wrap: anywhere;
}
</style>
