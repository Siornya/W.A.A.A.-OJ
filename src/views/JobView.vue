<script setup lang="ts">
import { onMounted, onUnmounted, ref } from "vue";
import { verdictClass, verdictLabel } from "../verdict.ts";
import ValidatorReport from "../components/ValidatorReport.vue";
import ResultCases from "../components/ResultCases.vue";
import Form from "../components/ActionForm.vue";
import type { Pages } from "../types/page.ts";
const props = defineProps<Pages["job"]>();
const emit = defineEmits<{ finished: [] }>();
const state = ref(props.j.state);
const lifetime = new AbortController();
const delays = [1200, 2500, 4000, 6000, 9000, 12000];
let attempts = 0;
let source: EventSource | undefined;
let timer: ReturnType<typeof setTimeout> | undefined;
let checking = false;

function stop() {
	lifetime.abort();
	source?.close();
	clearTimeout(timer);
	document.removeEventListener("visibilitychange", onVisible);
}
function update(next: string) {
	if (lifetime.signal.aborted) return;
	if (next === "done") {
		stop();
		emit("finished");
	} else {
		state.value = next;
	}
}
async function check() {
	if (lifetime.signal.aborted || checking || document.hidden) return;
	checking = true;
	try {
		const response = await fetch("/api/jobs/" + props.j.id + "/state", {
			cache: "no-store",
			signal: lifetime.signal,
		});
		if (response.ok) update((await response.json()).state);
	} catch {
		// Retry transient failures while this page is visible.
	} finally {
		checking = false;
	}
	if (!lifetime.signal.aborted && !document.hidden) {
		const delay = delays[Math.min(attempts++, delays.length - 1)];
		timer = setTimeout(check, Math.round(delay * (0.85 + Math.random() * 0.3)));
	}
}
function onVisible() {
	clearTimeout(timer);
	if (!document.hidden) void check();
}
function startPolling() {
	source?.close();
	source = undefined;
	if (lifetime.signal.aborted) return;
	document.addEventListener("visibilitychange", onVisible);
	void check();
}
onMounted(() => {
	if (state.value === "done") return;
	if (typeof EventSource === "undefined") return startPolling();
	source = new EventSource("/api/jobs/" + props.j.id + "/events");
	source.addEventListener("state", (event) =>
		update(JSON.parse((event as MessageEvent<string>).data).state),
	);
	source.onerror = startPolling;
});
onUnmounted(stop);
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
			{{ state === "queued" ? "排队中，等待 worker" : "评测中" }}
		</p>
		<ResultCases v-if="j.caseCount" pending :count="j.caseCount" :state="state" />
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
