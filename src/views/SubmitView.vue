<script setup lang="ts">
import AppSelect from "../components/AppSelect.vue";
import { navigate } from "../router.ts";
import type { Pages } from "../types/page.ts";
import { computed, inject, onBeforeUnmount, ref, type ComputedRef } from "vue";
import { problemLanguages, submissionLanguages } from "../../shared/problem.ts";
import SourceFiles from "../components/SourceFiles.vue";
import { loginRequiredPath } from "../../shared/account.ts";
import Form from "../components/ActionForm.vue";
const props = defineProps<Pages["submit"]>();
const contestQuery = computed(() => (props.p.contest ? "?contest=" + props.p.contest : ""));
const languageOptions = computed(() =>
	Object.keys(problemLanguages).flatMap((family) =>
		props.languages
			.filter((id) => submissionLanguages[id].family === family)
			.map((value) => ({ value, label: submissionLanguages[value].label })),
	),
);
const csrf = inject<ComputedRef<string | undefined>>("csrf");
const method = ref<"editor" | "files">("editor");
const testing = ref(false);
const selftest = ref<Pages["job"]["r"] & { run?: { cpuSeconds: number; memoryKiB: number } }>();
const selftestError = ref("");
let active: AbortController | undefined;
onBeforeUnmount(() => active?.abort());
async function runSelftest(event: MouseEvent) {
	const form = (event.currentTarget as HTMLButtonElement).form;
	if (!form || !form.reportValidity() || testing.value) return;
	const body = new FormData(form);
	body.set("operation", "selftest");
	selftest.value = undefined;
	selftestError.value = "";
	testing.value = true;
	active = new AbortController();
	try {
		const response = await fetch(form.action, { method: "POST", body, signal: active.signal });
		if (response.status === 401) return await navigate(loginRequiredPath);
		if (!response.ok) throw new Error(await response.text());
		const result = await response.json();
		if (result.error) throw new Error(result.error);
		selftest.value = result;
	} catch (e) {
		if (!active.signal.aborted) selftestError.value = e instanceof Error ? e.message : String(e);
	} finally {
		testing.value = false;
	}
}
async function submitAnswers(event: SubmitEvent) {
	const form = event.currentTarget as HTMLFormElement;
	loading.value = true;
	fileError.value = "";
	try {
		const response = await fetch(
			"/api/p/" + props.p.id + "/answers/" + props.p.published + contestQuery.value,
			{
				method: "POST",
				headers: { "X-CSRF-Token": csrf?.value ?? "" },
				body: new FormData(form),
			},
		);
		if (!response.ok) throw new Error(await response.text());
		await navigate("/submit/" + (await response.json()).submissionNumber);
	} catch (e) {
		fileError.value = e instanceof Error ? e.message : String(e);
	} finally {
		loading.value = false;
	}
}
const source = ref("");
const loading = ref(false);
const fileError = ref("");
let selection = 0;
function resetSourceSelection() {
	fileError.value = "";
	selection++;
	loading.value = false;
}
async function loadSource(event: Event) {
	const file = (event.target as HTMLInputElement).files?.[0];
	const selected = ++selection;
	fileError.value = "";
	loading.value = !!file;
	if (!file) return;
	try {
		if (file.size > 256 * 1024) throw new Error("源文件超过 256 KiB");
		const code = new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer());
		if (selected === selection) source.value = code;
	} catch (e) {
		if (selected === selection) fileError.value = e instanceof TypeError ? "源文件须为 UTF-8" : String(e);
	} finally {
		if (selected === selection) loading.value = false;
	}
}
</script>
<template>
	<p class="crumb">
		<a v-if="p.contest" :href="'/contests/' + p.contest">比赛</a><a v-else href="/problems">题库</a> /
		<a :href="'/p/' + p.id + ('?lang=' + lang + (p.contest ? '&contest=' + p.contest : ''))"
			>P{{ p.id }} · {{ title }}</a
		>
	</p>
	<h1 class="section-bar">{{ answerCases ? "提交答案" : "提交代码" }}</h1>
	<section class="sheet submission">
		<h2>P{{ p.id }} · {{ title }}</h2>
		<form v-if="answerCases" @submit.prevent="submitAnswers">
			<p>每个测试点提交同名 .out 文件，可多选或上传一个 ZIP。缺交的测试点按空文件交给 checker。</p>
			<ul>
				<li v-for="id in answerCases" :key="id">
					<a :href="'/api/p/' + p.id + '/inputs/' + p.published + '/' + id + contestQuery"
						>{{ id }}.in</a
					>
					→ {{ id }}.out
				</li>
			</ul>
			<label
				>答案文件或 ZIP<input type="file" name="answers" accept=".out,.zip" multiple required
			/></label>
			<p v-if="fileError" role="alert">{{ fileError }}</p>
			<button :disabled="loading">{{ loading ? "上传中" : "提交答案" }}</button>
		</form>
		<Form inline-feedback v-else :target="'/p/' + p.id + contestQuery" enctype="multipart/form-data">
			<input type="hidden" name="version" :value="p.published" />
			<AppSelect label="提交语言" name="language" :options="languageOptions" />
			<AppSelect
				label="提交方式"
				v-model="method"
				@update:model-value="resetSourceSelection"
				:options="[
					{ value: 'editor', label: '编辑单份源码' },
					{ value: 'files', label: '按文件名上传（1–10 个）' },
				]"
			/>
			<template v-if="method === 'editor'">
				<label
					>源代码<textarea
						v-model="source"
						@input="fileError = ''"
						:readonly="loading"
						name="code"
						rows="14"
					></textarea>
				</label>
				<label>或选择源文件<input type="file" @change="loadSource" /></label>
			</template>
			<SourceFiles v-else />
			<p v-if="fileError" role="alert">{{ fileError }}</p>
			<button :disabled="loading || !!fileError">提交评测</button>
			<details>
				<summary>自测</summary>
				<label>标准输入<textarea name="input" rows="3"></textarea></label>
				<button type="button" :disabled="loading || !!fileError || testing" @click="runSelftest">
					{{ testing ? "自测中…" : "运行自测" }}
				</button>
				<p v-if="selftestError" role="alert">{{ selftestError }}</p>
				<div v-if="selftest" aria-live="polite">
					<p v-if="selftest.verdict !== 'OK'">{{ selftest.verdict }}</p>
					<pre v-if="selftest.detail">{{ selftest.detail }}</pre>
					<template v-if="selftest.output !== undefined">
						<h3>程序输出</h3>
						<pre>{{ selftest.output || "（无输出）" }}</pre>
						<p v-if="selftest.truncated">仅显示前 64 KiB 输出。</p>
					</template>
					<p v-if="selftest.run">
						CPU {{ Math.round(selftest.run.cpuSeconds * 1000) }} ms · 内存
						{{ selftest.run.memoryKiB }} KiB
					</p>
				</div>
			</details>
		</Form>
	</section>
</template>
