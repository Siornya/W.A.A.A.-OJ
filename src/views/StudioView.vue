<script setup lang="ts">
import ToolTestEditor from "../components/ToolTestEditor.vue";
import AppSelect from "../components/AppSelect.vue";
import { useRoute } from "vue-router";
import { useStudioSession } from "../studio-session.ts";
import { verdictClass, verdictLabel } from "../verdict.ts";
import { computed, ref, watch, watchEffect } from "vue";
import type { Pages } from "../types/page.ts";
import {
	builtinCheckers,
	problemLanguages,
	acceptedSourceExtensions,
	sourceLanguage,
} from "../../shared/problem.ts";
import FloatingNotice from "../components/FloatingNotice.vue";
import CaseTable from "../components/CaseTable.vue";
import ProgramTable from "../components/ProgramTable.vue";
import SourceFiles from "../components/SourceFiles.vue";
import PointUpload from "../components/PointUpload.vue";
import icpc from "../../judge/presets/icpc.yaml?raw";
import oi from "../../judge/presets/oi.yaml?raw";
import ioi from "../../judge/presets/ioi.yaml?raw";
import Form from "../components/ActionForm.vue";
import SampleEditor from "../components/SampleEditor.vue";
const props = defineProps<Pages["studio"]>();
const sampleEditor = ref<InstanceType<typeof SampleEditor>>();
const formKeys = ref<Record<string, number>>({});
const notice = ref("");
const noticeKey = ref(0);
function showNotice(message: string) {
	notice.value = message;
	noticeKey.value++;
}
function showValidation(event: Event) {
	const field = event.target;
	if (
		!(
			field instanceof HTMLInputElement ||
			field instanceof HTMLTextAreaElement ||
			field instanceof HTMLSelectElement
		)
	)
		return;
	if (field.form?.querySelector("input:invalid, textarea:invalid, select:invalid") !== field) return;
	field.focus();
	showNotice(
		field.name === "input_file" && field.validity.valueMissing
			? "请选择输入文件"
			: field.validationMessage,
	);
}
const { root, d, stage, trialReports, busy, dirty, submit, refreshAfterRender, editInput } = useStudioSession(
	props,
	() => sampleEditor.value?.changes() ?? [],
	(kind) => {
		formKeys.value[kind] = (formKeys.value[kind] ?? 0) + 1;
		if (kind === "program") {
			programRole.value = "main";
			bundle.value = false;
			sourceFile.value = undefined;
			programFilename.value = "";
			customFilename.value = false;
			bundleEntry.value = "";
		}
	},
	showNotice,
);
const settings = ref({
	default: props.d.default,
	time: props.d.time,
	memory: props.d.memory,
	roles: props.d.roles ?? 1,
	passes: props.d.passes ?? 1,
	checker: props.d.checker?.kind ?? "lcmp",
	code: props.d.checker?.kind === "custom" ? props.d.checker.code : "",
	languages: Object.fromEntries(
		Object.keys(problemLanguages).map((k) => [
			k,
			!props.d.languages || props.d.languages.some((l) => l === k),
		]),
	),
});
const answerDraft = computed(() => props.d.submissionType === "answers");
const answerOnly = ref(answerDraft.value);
const presets = { icpc, oi, ioi };
const policy = ref("");
const policyInput = ref<HTMLTextAreaElement | null>(null);
watch(
	() => props.d.policy,
	(value) => {
		policy.value = value?.trim() ? value : icpc;
	},
	{ immediate: true },
);
watchEffect(() => {
	policyInput.value?.setCustomValidity(policy.value.trim() ? "" : "请填写评测与评分 YAML，或载入一个模板");
});
const editLanguage = ref(props.d.default);
const singleStatement = ref(!!props.d.singleStatement);
const languages = { zh: "中文", en: "English" };
const languageName = { zh: "中文题面", en: "英文题面" };
type Language = keyof typeof languages;
const availableLanguages = computed<Language[]>(() =>
	singleStatement.value ? [settings.value.default] : ["zh", "en"],
);
const otherLanguage = (lang: Language) => (lang === "zh" ? "en" : "zh");
function removeLanguage(lang: Language) {
	const remaining = otherLanguage(lang);
	settings.value.default = remaining;
	editLanguage.value = remaining;
	singleStatement.value = true;
	editInput();
}
function restoreLanguage() {
	editLanguage.value = otherLanguage(settings.value.default);
	singleStatement.value = false;
	editInput();
}
const samples = computed(() => props.d.samples);
const statements = ref({ zh: { ...props.d.zh }, en: { ...props.d.en } });
const bundle = ref(false);
const programRole = ref("main");
const referenceSolution = computed(
	() => !["interactor", "generator", "validator"].includes(programRole.value),
);
const sourceFile = ref<File>();
const programFilename = ref("");
const customFilename = ref(false);
const bundleEntry = ref("");
const usingBundle = computed(() => bundle.value && referenceSolution.value);
const displayedFilename = computed({
	get: () => (usingBundle.value ? bundleEntry.value : programFilename.value),
	set: (name: string) => {
		programFilename.value = name;
		customFilename.value = true;
	},
});
function fillProgramFilename(role: string) {
	if (usingBundle.value || programFilename.value.trim()) return;
	programFilename.value = role.toLowerCase() + ".cpp";
	customFilename.value = false;
	editInput();
}
function checkSourceFile(event: Event) {
	const input = event.target as HTMLInputElement;
	sourceFile.value = input.files?.[0];
	if (sourceFile.value) {
		programFilename.value = sourceFile.value.name;
		customFilename.value = false;
	}
	const valid = !sourceFile.value || sourceLanguage(sourceFile.value.name);
	input.setCustomValidity(valid ? "" : "请选择以下后缀的源文件：" + acceptedSourceExtensions);
	if (!valid) input.reportValidity();
}
const dataModes = {
	manual: "单点编辑",
	point: "上传单点",
	zip: "导入 ZIP",
	generate: "生成测试点",
};
const dataMode = ref<keyof typeof dataModes>("manual");
const fields = {
	title: "标题",
	background: "题目背景（选填）",
	body: "题目描述",
	input: "输入格式",
	output: "输出格式",
	explanation: "说明",
	attachments: "公开附件说明",
};
const roles = {
	main: "主标程",
	validator: "输入校验器",
	generator: "生成器",
	AC: "其他正确解",
	WA: "预期错误解",
	interactor: "交互器",
	TLE: "预期超时解",
	RE: "预期运行错误解",
	PE: "预期格式错误解",
	POINTS: "预期部分分解",
};
const generators = computed(() =>
	Object.keys(d.value.programs).filter((k) => d.value.programs[k].role === "generator"),
);
const sections = {
	overview: "概览",
	statement: "题面",
	evaluation: "评测配置",
	programs: "出题程序",
	checker: "检查器",
	samples: "测试数据",
	verify: "验题与发布",
};
const route = useRoute();
const active = computed(() => {
	const key = route.hash.slice(1);
	if (key === "cases") return key;
	return Object.hasOwn(sections, key) ? (key as keyof typeof sections) : "overview";
});
const currentReport = computed(() => props.reports.find((report) => report.rev === props.p.rev));
function reportStatus(report?: Pages["studio"]["reports"][number]) {
	if (!report) return "尚未验题";
	if (report.state === "done") return report.verdict || (report.passed ? "验题通过" : "验题未通过");
	return report.state === "queued" ? "排队中" : "运行中";
}
</script>
<template>
	<p class="crumb"><a href="/studio">出题</a> / 出题工作台</p>
	<div class="page-title section-bar">
		<div>
			<span class="meta"
				>{{ p.number ? "P" + p.number : "未分配题号" }} ·
				{{ p.revision ? "草稿 r" + p.revision : "草稿" }}{{ canEdit ? "" : " · 只读" }}</span
			>
			<h1>{{ statements[settings.default].title || "未命名题目" }}</h1>
		</div>
		<div class="studio-actions">
			<a class="button" href="/studio" data-studio-exit>退出</a>
			<a class="button" :href="'/studio/' + p.id + '/preview?lang=' + editLanguage"> 预览 </a>
		</div>
	</div>
	<FloatingNotice v-if="notice" :key="noticeKey" :message="notice" @dismiss="notice = ''" />
	<p v-if="busy" role="status">正在处理…</p>
	<div class="studio-layout">
		<nav class="chapter-nav" aria-label="工作台章节">
			<a
				v-for="(label, key) in sections"
				:key="key"
				:href="'#' + key"
				:aria-current="
					active === key || (key === 'samples' && active === 'cases') ? 'page' : undefined
				"
				>{{ label }}</a
			>
		</nav>
		<div
			class="studio-body"
			ref="root"
			:inert="busy"
			@submit.capture="submit"
			@invalid.capture.prevent="showValidation"
			@click="refreshAfterRender"
			@change="editInput"
			@input="editInput"
		>
			<section v-show="active === 'overview'" class="sheet">
				<div class="work-split">
					<div>
						<h2>题目概览</h2>
						<dl class="overview-facts">
							<div v-for="lang in availableLanguages" :key="lang">
								<dt>
									<a href="#statement" @click="editLanguage = lang">{{
										languageName[lang]
									}}</a>
								</dt>
								<dd>{{ statements[lang].title || "待填写" }}</dd>
							</div>
							<div>
								<dt><a href="#statement">资源限制</a></dt>
								<dd>{{ settings.time }} 秒 / {{ settings.memory }} MiB</dd>
							</div>
							<div>
								<dt><a href="#evaluation">提交内容</a></dt>
								<dd>{{ answerOnly ? "答案文件" : "1–10 个源文件" }}</dd>
							</div>
							<div>
								<dt><a href="#programs">出题程序</a></dt>
								<dd>{{ Object.keys(d.programs).length }} 份</dd>
							</div>
							<div>
								<dt><a href="#samples">测试数据</a></dt>
								<dd>{{ Object.keys(d.cases).length }} 个测试点</dd>
							</div>
							<div>
								<dt><a href="#checker">答案检查器</a></dt>
								<dd>{{ settings.checker }}</dd>
							</div>
						</dl>
					</div>
					<aside class="work-side release-summary">
						<h2>验题与发布</h2>
						<p class="meta">{{ p.revision ? "最近验题修订 r" + p.revision : "尚无验题修订" }}</p>
						<strong :class="verdictClass(currentReport?.verdict)">{{
							reportStatus(currentReport)
						}}</strong>
						<p>正式版本 · {{ p.published ? "v" + p.published : "尚未发布" }}</p>
						<a class="button" href="#verify">进入验题与发布</a>
					</aside>
				</div>
			</section>
			<section v-show="active === 'statement'" class="sheet work-split statement-layout">
				<Form class="statement-form" action-name="statement" :revision="p.rev">
					<div class="statement-editor">
						<h2>{{ canEdit ? "编辑题面" : "查看题面" }}</h2>
						<div class="mode-switch" role="group" aria-label="题面语言">
							<span
								v-for="lang in availableLanguages"
								:key="lang"
								class="statement-language-tab"
							>
								<button
									type="button"
									:aria-pressed="editLanguage === lang"
									@click="editLanguage = lang"
								>
									{{ languages[lang] }}
								</button>
								<button
									v-if="canEdit && !singleStatement"
									type="button"
									class="language-action"
									:aria-label="'移除' + languageName[lang]"
									:title="'移除' + languageName[lang]"
									@click="removeLanguage(lang)"
								>
									×
								</button>
							</span>
							<button
								v-if="canEdit && singleStatement"
								type="button"
								class="language-action"
								:aria-label="'添加' + languageName[otherLanguage(settings.default)]"
								:title="'添加' + languageName[otherLanguage(settings.default)]"
								@click="restoreLanguage"
							>
								+
							</button>
							<input
								type="hidden"
								name="statementLanguages"
								:value="singleStatement ? settings.default : 'both'"
							/>
						</div>
						<fieldset
							class="language-fields"
							v-for="(label, lang) in languages"
							:key="lang"
							v-show="editLanguage === lang"
						>
							<legend class="sr-only">{{ label }}</legend>
							<label v-for="(title, key) in fields" :key="key"
								>{{ title }}
								<input
									v-if="key === 'title'"
									:name="lang + '_title'"
									:readonly="!canEdit"
									v-model="statements[lang].title"
								/>
								<textarea
									v-else
									:rows="key === 'body' ? 5 : 3"
									:name="lang + '_' + key"
									:readonly="!canEdit"
									v-model="statements[lang][key]"
								></textarea>
							</label>
						</fieldset>
					</div>
					<aside class="work-side">
						<h2>题面配置</h2>
						<AppSelect
							label="默认语言"
							:disabled="!canEdit"
							name="default"
							v-model="settings.default"
							:options="availableLanguages.map((value) => ({ value, label: languages[value] }))"
						/>
						<div class="grid">
							<label
								>时限（秒）<input
									name="time"
									type="number"
									min="1"
									max="10"
									:readonly="!canEdit"
									v-model="settings.time" /></label
							><label
								>内存（MiB）<input
									name="memory"
									type="number"
									min="32"
									max="512"
									:readonly="!canEdit"
									v-model="settings.memory"
							/></label>
						</div>
					</aside>
				</Form>
				<section class="work-side">
					<h2>公开附件</h2>
					<Form
						v-for="file in d.publicFiles"
						:key="file.name"
						class="row-actions attachment-row"
						action-name="delete_attachment"
						:revision="p.rev"
					>
						<input type="hidden" name="name" :value="file.name" />
						<span>{{ file.name }}</span>
						<button v-if="canEdit">移除</button>
					</Form>
					<Form
						v-if="canEdit"
						:key="formKeys.attachment"
						action-name="attachment"
						:revision="p.rev"
						enctype="multipart/form-data"
					>
						<label>附件（每份最多 4 MiB）<input type="file" name="attachment" required /></label>
						<button>加入附件</button>
					</Form>
				</section>
			</section>
			<section v-show="active === 'evaluation'" class="sheet">
				<h2>评测配置</h2>
				<Form action-name="evaluation" :revision="p.rev">
					<fieldset :disabled="!canEdit">
						<legend>允许的选手语言</legend>
						<div class="language-options">
							<label v-for="(label, id) in problemLanguages" :key="id">
								<input
									type="checkbox"
									:name="'allow_' + id"
									v-model="settings.languages[id]"
									:disabled="answerOnly"
								/>{{ label }}
							</label>
							<label class="answer-option">
								<input
									type="checkbox"
									name="submission_type"
									value="answers"
									v-model="answerOnly"
								/>
								提交答案题
							</label>
						</div>
						<p v-if="answerOnly" class="muted" role="status">
							发布后，各测试点的输入将公开。选手按点提交 .out 文件或上传 ZIP，由本题 checker
							逐点检查。
						</p>
					</fieldset>
					<label
						>评测与评分 YAML
						<textarea
							ref="policyInput"
							name="policy"
							rows="5"
							:readonly="!canEdit"
							v-model="policy"
							required
						></textarea>
					</label>
					<template v-if="canEdit">
						<button
							class="preset"
							v-for="(value, name) in presets"
							:key="name"
							type="button"
							@click="policy = value"
						>
							载入 {{ name.toUpperCase() }} 模板
						</button>
					</template>
					<label v-if="!answerOnly"
						>最大运行轮数<input
							type="number"
							name="passes"
							min="1"
							max="64"
							:readonly="!canEdit"
							v-model="settings.passes"
					/></label>
					<label v-if="!answerOnly"
						>通信角色数<input
							type="number"
							name="roles"
							min="1"
							max="16"
							:readonly="!canEdit"
							v-model="settings.roles"
					/></label>
				</Form>
			</section>
			<section v-show="active === 'checker'" class="sheet">
				<h2>答案检查与工具测试</h2>
				<Form action-name="checker" :revision="p.rev" enctype="multipart/form-data">
					<AppSelect
						label="答案检查方式"
						:disabled="!canEdit"
						name="checker"
						v-model="settings.checker"
						:options="[
							{ value: 'lcmp', label: '逐行比较（行内按词）' },
							{ value: 'yesno', label: 'YES / NO（忽略大小写）' },
							...builtinCheckers.slice(2),
							{ value: 'custom', label: '自定义 C++ checker' },
						]"
					/>
					<label v-if="canEdit"
						>自定义 checker 源文件<input
							type="file"
							name="cpp"
							:disabled="settings.checker !== 'custom'"
					/></label>
					<label
						>{{ canEdit ? "或粘贴 checker 源码" : "checker 源码"
						}}<textarea
							:readonly="!canEdit"
							:disabled="settings.checker !== 'custom'"
							name="code"
							rows="4"
							v-model="settings.code"
						></textarea>
					</label>
				</Form>
				<details>
					<summary>校验器与 checker 的独立测试</summary>
					<ToolTestEditor
						:policy="policy"
						:tests="d.toolTests ?? {}"
						:can-edit="canEdit"
						:revision="p.rev"
						:editor-key="formKeys.tool_test ?? 0"
					/>
				</details>
			</section>
			<section v-show="active === 'programs'" class="sheet">
				<div :class="{ 'work-split': canEdit }">
					<div>
						<h2>出题程序</h2>
						<ProgramTable
							:can-edit="canEdit"
							:programs="d.programs"
							:roles="roles"
							:revision="p.rev"
						/>
					</div>
					<div v-if="canEdit" class="work-side">
						<h2>添加或更新程序</h2>
						<Form
							:key="'program-' + (formKeys.program ?? 0)"
							action-name="program"
							:target="'/studio/' + p.id + '/program?section=programs'"
							:revision="p.rev"
							enctype="multipart/form-data"
						>
							<AppSelect
								label="用途"
								name="role"
								v-model="programRole"
								@select="fillProgramFilename"
								:options="Object.entries(roles).map(([value, label]) => ({ value, label }))"
							/>
							<label
								>程序名<input
									name="filename"
									v-model="displayedFilename"
									:readonly="usingBundle"
									placeholder="例如 wrong.cpp"
									required
							/></label>
							<input
								v-if="customFilename && !usingBundle"
								type="hidden"
								name="update_named"
								value="on"
							/>
							<label v-if="referenceSolution"
								><input type="checkbox" v-model="bundle" /> 按文件名上传参考解（最多 10
								个）</label
							>
							<fieldset
								v-show="bundle && referenceSolution"
								:disabled="!bundle || !referenceSolution"
							>
								<SourceFiles v-model:entry="bundleEntry" floating-feedback />
							</fieldset>
							<fieldset
								v-show="!bundle || !referenceSolution"
								:disabled="bundle && referenceSolution"
							>
								<label
									>源文件（{{ acceptedSourceExtensions }}）<input
										type="file"
										name="cpp"
										:accept="acceptedSourceExtensions"
										@change="checkSourceFile"
								/></label>
								<label v-show="!sourceFile"
									>或粘贴源码<textarea name="code" rows="5"></textarea>
								</label>
							</fieldset>
							<button>加入程序列表</button>
						</Form>
					</div>
				</div>
			</section>
			<section v-show="active === 'cases' || active === 'samples'" class="sheet">
				<nav class="mode-switch" aria-label="测试数据分类">
					<a href="#samples" :aria-current="active === 'samples' ? 'page' : undefined">公共样例</a>
					<a href="#cases" :aria-current="active === 'cases' ? 'page' : undefined">评测测试点</a>
				</nav>
				<SampleEditor
					:can-edit="canEdit"
					ref="sampleEditor"
					v-show="active === 'samples'"
					:samples="samples"
				/>
				<div v-show="active === 'cases'" :class="{ 'work-split': canEdit }">
					<div>
						<h2>
							{{ answerDraft ? "公开输入与标准答案" : "隐藏测试数据" }}
							<small>{{ Object.keys(d.cases).length }} 个测试点</small>
						</h2>
						<p v-if="trialReports.length" role="status">
							<a :href="'/jobs/' + trialReports[0].id" target="_blank" rel="noopener"
								>查看最近测试报告</a
							>
						</p>
						<CaseTable
							:can-edit="canEdit"
							@error="showNotice"
							:stage="stage"
							:cases="d.cases"
							:problem="p.id"
							:revision="p.rev"
						/>
						<h3>单点测试报告</h3>
						<p v-if="!trialReports.length" class="muted">尚无测试报告。</p>
						<ul v-else class="report-history" aria-label="单点测试报告">
							<li v-for="report in trialReports" :key="report.id">
								<a :href="'/jobs/' + report.id" target="_blank" rel="noopener"
									>报告 #{{ report.id }}</a
								>
								<span v-if="report.point">测试点 {{ report.point }}</span>
							</li>
						</ul>
					</div>
					<div v-if="canEdit" class="work-side">
						<h2>添加测试点</h2>
						<div class="mode-switch" role="group" aria-label="添加方式">
							<button
								type="button"
								v-for="(label, mode) in dataModes"
								:key="mode"
								:aria-pressed="dataMode === mode"
								@click="dataMode = mode"
							>
								{{ label }}
							</button>
						</div>
						<PointUpload
							v-for="mode in ['point', 'manual'] as const"
							:key="mode + '-' + (formKeys[mode] ?? 0)"
							v-show="dataMode === mode"
							:mode="mode"
							:problem="p.id"
							:revision="p.rev"
						/>

						<Form
							v-show="dataMode === 'zip'"
							:key="'zip-' + (formKeys.zip ?? 0)"
							action-name="zip"
							:revision="p.rev"
							enctype="multipart/form-data"
						>
							<label
								>测试点 ZIP<input required type="file" accept=".zip" name="archive"
							/></label>
							<p class="muted">
								将 1.in、1.out 等文件放在同一目录，.out 可省略。压缩包限 10 MiB，最多 128
								个文件，单文件解压后限 2 MiB，同一草稿的 ZIP 数据合计限 10 MiB。
							</p>
							<label><input type="checkbox" name="replace" /> 允许替换同编号的已有测试点</label>
							<button>导入 ZIP</button>
						</Form>

						<Form
							v-show="dataMode === 'generate'"
							:key="'generate-' + (formKeys.generate_script ?? 0)"
							action-name="generate_script"
							:revision="p.rev"
						>
							<label
								>生成命令<textarea
									name="script"
									required
									rows="6"
									placeholder="gen 100 42 > $&#10;gen 200 43 > 7"
								></textarea>
							</label>
							<p class="muted">
								每行运行一次生成器。目标写编号或 $ 时收取标准输出；写 [7, 8]
								时，将生成器写出的文件 1、2 分配给测试点 7、8。$
								取最小空号，含空格的参数用英文双引号括起。
							</p>
							<p v-if="generators.length">可用生成器：{{ generators.join("、") }}</p>
							<p v-else><a href="#programs">到出题程序添加生成器</a></p>
							<label
								><input type="checkbox" name="replace" /> 允许替换指定编号的已有测试点</label
							>
							<button>加入生成计划</button>
						</Form>
					</div>
				</div>
			</section>
			<section v-show="active === 'verify'" class="sheet">
				<h2>验题与发布</h2>
				<p v-if="answerDraft">
					校验器逐点验证公开输入，checker
					检查标准答案。每个点须提供标准答案或由主标程生成。可在检查器页添加预期错答测试。
				</p>
				<Form v-if="canEdit" action-name="verify" :revision="p.rev"><button>验题</button></Form>
				<h3>验题报告</h3>
				<p v-if="!reports.length" class="muted">尚无验题报告。</p>
				<ul v-else class="report-history" aria-label="验题报告">
					<li v-for="j in reports" :key="j.id">
						<a :href="'/jobs/' + j.id">报告 r{{ j.revision }}</a>
						<span :class="verdictClass(j.verdict)">{{ reportStatus(j) }}</span>
						<Form
							v-if="
								canEdit &&
								!dirty &&
								j.id === currentReport?.id &&
								j.passed &&
								j.state === 'done'
							"
							action-name="publish"
							:revision="p.rev"
						>
							<input type="hidden" name="report" :value="j.id" />
							<button>发布 r{{ j.revision }}</button>
						</Form>
					</li>
				</ul>
				<details v-if="submissions.length">
					<summary>最近提交与重评</summary>
					<div v-for="job in submissions" :key="job.id">
						提交 #{{ job.submissionNumber }} ·
						<span class="status" :class="verdictClass(job.verdict, job.score)">{{
							verdictLabel(job.verdict, job.failedCase) ?? job.state
						}}</span>
						<Form
							v-if="canEdit && job.state === 'done' && job.material"
							:target="'/submit/' + job.submissionNumber + '/rejudge'"
							><button>重新评测</button></Form
						>
					</div>
				</details>
			</section>
		</div>
	</div>
</template>

<style scoped>
.statement-language-tab {
	display: inline-flex;
	align-items: center;
}
.mode-switch .language-action {
	min-width: 28px;
	padding-inline: 4px;
}
.report-history {
	list-style: none;
	margin: 0;
	padding: 0;
}
.report-history li {
	display: flex;
	align-items: center;
	flex-wrap: wrap;
	gap: 8px 16px;
	padding-block: 8px;
	border-bottom: 1px solid var(--line);
}
.report-history form {
	margin-inline-start: auto;
}
</style>
