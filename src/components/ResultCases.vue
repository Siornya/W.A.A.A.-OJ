<script setup lang="ts">
import { computed, ref } from "vue";
import { verdictClass } from "../verdict.ts";
import type { CaseGroup, CaseResult } from "../types/page.ts";

const props = defineProps<{
	cases?: CaseResult[];
	groups?: CaseGroup[];
	pending?: boolean;
	count?: number;
	state?: string;
}>();
const selected = ref("");
const caseList = computed(() => props.cases ?? []);
const selectedCase = computed(() => caseList.value.find((point) => point.id === selected.value));
const passed = computed(() => caseList.value.filter((point) => point.verdict === "AC").length);
const pendingCount = computed(() => Math.max(1, props.count ?? 10));
const pendingLabel = computed(() => (props.state === "queued" ? "排队中" : "评测中"));
// Keep the judge's own ordering; group only when the policy assigned subtasks.
const sections = computed(() => {
	const buckets = new Map<string, CaseResult[]>();
	for (const point of caseList.value) {
		const key = point.group ?? "";
		const bucket = buckets.get(key);
		if (bucket) bucket.push(point);
		else buckets.set(key, [point]);
	}
	return [...buckets].map(([id, points]) => ({
		id,
		points,
		score: props.groups?.find((group) => group.id === id),
	}));
});
function verdictText(point: CaseResult) {
	return point.verdict === "SKIPPED" ? "未运行" : point.verdict;
}
function label(point: CaseResult) {
	const parts = ["测试点 " + point.id, verdictText(point)];
	if (point.cpuSeconds !== undefined) parts.push("用时 " + Math.round(point.cpuSeconds * 1000) + " ms");
	if (point.memoryKiB !== undefined) parts.push("内存 " + point.memoryKiB + " KiB");
	if (point.points !== undefined) parts.push("得分 " + point.points);
	return parts.join("，");
}
</script>

<template>
	<section class="case-details" aria-label="测试点详情" :aria-busy="pending || undefined">
		<template v-if="pending">
			<h3>
				测试点
				<span class="muted">{{ pendingLabel }} · {{ pendingCount }} 个测试点</span>
			</h3>
			<ol class="case-grid pending-grid" role="list" aria-label="测试点等待评测">
				<li v-for="index in pendingCount" :key="index">
					<span
						class="case-block pending"
						:style="{ '--case-delay': (index % 10) * 80 + 'ms' }"
						aria-hidden="true"
					></span>
				</li>
			</ol>
		</template>
		<template v-else>
			<h3>
				测试点
				<span class="muted">{{ passed }} / {{ caseList.length }} 通过</span>
			</h3>
			<div v-for="section in sections" :key="section.id" class="case-section">
				<p v-if="section.id" class="case-section-head">
					<span>子任务 {{ section.id }}</span>
					<span v-if="section.score">{{ section.score.score }} / {{ section.score.maximum }}</span>
				</p>
				<ol class="case-grid" role="list">
					<li v-for="point in section.points" :key="point.id">
						<button
							type="button"
							class="case-block"
							:class="[
								verdictClass(point.verdict, point.points),
								{ current: point.id === selected },
							]"
							:aria-label="label(point)"
							:title="label(point)"
							@click="selected = point.id"
						>
							{{ verdictText(point) }}
						</button>
					</li>
				</ol>
			</div>
			<p v-if="selectedCase" class="case-readout" role="status">
				测试点 {{ selectedCase.id }} · {{ verdictText(selectedCase) }}
				<template v-if="selectedCase.cpuSeconds !== undefined">
					· 用时 {{ Math.round(selectedCase.cpuSeconds * 1000) }} ms · 内存
					{{ selectedCase.memoryKiB }} KiB
				</template>
				<template v-if="selectedCase.points !== undefined">· 得分 {{ selectedCase.points }}</template>
			</p>
		</template>
	</section>
</template>

<style scoped>
.case-details {
	margin-block-start: 20px;
}
.case-section + .case-section {
	margin-block-start: 14px;
}
.case-section-head {
	display: flex;
	justify-content: space-between;
	gap: 12px;
	margin: 0 0 6px;
}
.case-grid {
	display: grid;
	grid-template-columns: repeat(10, minmax(0, 1fr));
	gap: 6px;
	margin: 0;
	padding: 0;
	list-style: none;
}
.case-grid > li {
	display: grid;
}
.case-block {
	display: grid;
	place-items: center;
	inline-size: 100%;
	aspect-ratio: 1;
	padding: 0 2px;
	border: 1px solid var(--line);
	border-radius: 3px;
	background: var(--surface);
	color: var(--ink);
	font: inherit;
	font-size: 0.95rem;
	font-weight: 600;
	letter-spacing: 0.02em;
	cursor: pointer;
}
.case-block.good {
	border-color: transparent;
	background: var(--mint);
	color: var(--on-accent);
}
.case-block.warning {
	border-color: transparent;
	background: var(--amber);
	color: var(--on-accent);
}
.case-block.bad {
	border-color: transparent;
	background: var(--brick);
	color: var(--ivory);
}
.case-block.pending {
	border-style: dashed;
	background: color-mix(in oklab, var(--surface) 88%, var(--ink) 4%);
	cursor: default;
}
.case-block.pending::after {
	content: "";
	inline-size: 42%;
	aspect-ratio: 1;
	border: 3px solid var(--line);
	border-block-start-color: var(--ink);
	border-radius: 50%;
	animation: case-spin 0.9s linear infinite;
	animation-delay: var(--case-delay, 0ms);
}
@keyframes case-spin {
	to {
		transform: rotate(1turn);
	}
}
.case-block.current,
.case-block:focus-visible {
	outline: 2px solid var(--ink);
	outline-offset: 2px;
}
.case-readout {
	margin-block-start: 10px;
}
@media (max-width: 720px) {
	.case-grid {
		grid-template-columns: repeat(5, minmax(0, 1fr));
	}
}
@media (prefers-reduced-motion: reduce) {
	.case-block.pending::after {
		animation: none;
	}
}
</style>
