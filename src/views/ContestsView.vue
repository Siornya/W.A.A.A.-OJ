<script setup lang="ts">
import { problemLetter as letter } from "../../shared/standings.ts";
import { loginRequiredPath } from "../../shared/account.ts";
import { computed, ref } from "vue";
import { useRoute } from "vue-router";
import StandingsCell from "../components/StandingsCell.vue";
import AppSelect from "../components/AppSelect.vue";
import ContestMessages from "../components/ContestMessages.vue";
import ProblemPicker from "../components/ProblemPicker.vue";
import Form from "../components/ActionForm.vue";
import type { Pages } from "../types/page.ts";
import { verdictClass, verdictLabel } from "../verdict.ts";
const props = defineProps<{ catalog?: Pages["contests"]; detail?: Pages["contest"]; logged: boolean }>();
const route = useRoute();
const activeTab = computed(() => {
	if (route.hash === "#submissions") return "submissions";
	if (route.hash === "#standings") return "standings";
	return "overview";
});
const registrationMode = ref<"individual" | "team">("individual");
const team = ref("");
const teamOptions = computed(() =>
	(props.detail?.teams ?? []).map((t) => ({ value: String(t.id), label: t.name })),
);
const externalOpen = ref(false);
const unfreezeTime = ref("");
const selectedTeam = computed(() => props.detail?.teams.find((t) => String(t.id) === team.value));
function phase(start: number, end: number, now: number) {
	return now < start ? "报名中" : now < end ? "进行中" : "已结束";
}
const start = ref(""),
	end = ref("");
const unix = (value: string) => Math.floor(new Date(value).getTime() / 1000);
const local = (seconds: number) =>
	new Date(seconds * 1000).toLocaleString("zh-CN", { dateStyle: "medium", timeStyle: "short" });
function elapsedTime(seconds: number | null) {
	if (seconds == null) return "—";
	const hours = Math.floor(seconds / 3600);
	const minutes = Math.floor((seconds % 3600) / 60);
	return [hours, minutes, seconds % 60].map((part) => String(part).padStart(2, "0")).join(":");
}
const signedRating = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 0, signDisplay: "exceptZero" });
const phaseName = { before: "报名中", live: "进行中", after: "已结束" };
</script>
<template>
	<header class="page-heading"><h1>{{ detail?.event.name ?? "比赛" }}</h1></header>
	<template v-if="catalog">
		<details v-if="catalog.admin" class="sheet activity-section">
			<summary>创建比赛</summary>
			<Form inline-feedback>
				<label>比赛名称<input required name="name" maxlength="100" /></label>
				<label><input type="checkbox" v-model="externalOpen" /> 对外开放</label>
				<input type="hidden" name="externalOpen" :value="externalOpen ? '1' : '0'" />
				<label><input type="checkbox" name="moderated" value="1" /> 需要报名审核</label>
				<label><input type="checkbox" name="rated" value="1" checked /> 计入 Rating</label>
				<AppSelect
					name="showDetails"
					label="赛中测试点反馈"
					:options="[
						{ value: '', label: '跟随题目' },
						{ value: 'none', label: '隐藏测试点' },
						{ value: 'first-failure', label: '显示首个失败点' },
						{ value: 'all', label: '显示全部测试点' },
					]"
				/>
				<div class="activity-times">
					<label>开始时间<input type="datetime-local" v-model="start" required /></label>
					<label>结束时间<input type="datetime-local" v-model="end" required /></label>
				</div>
				<input type="hidden" name="starts" :value="unix(start)" /><input
					type="hidden"
					name="ends"
					:value="unix(end)"
				/>
				<label
					>赛末封榜时长（分钟，0 表示全程公开）<input
						name="freeze"
						type="number"
						min="0"
						step="1"
						value="0"
						required
				/></label>
				<label
					>定时解封（留空则赛后手动公布）<input type="datetime-local" v-model="unfreezeTime"
				/></label>
				<input v-if="unfreezeTime" type="hidden" name="unfreezeAt" :value="unix(unfreezeTime)" />
				<ProblemPicker name="studioIds" label="赛题" :choices="catalog.problemChoices" />
				<button>创建比赛</button>
			</Form>
		</details>
		<section class="sheet table-scroll activity-section">
			<table v-if="catalog.items.length" class="contest-index">
				<thead>
					<tr>
						<th>比赛名称</th>
						<th>状态</th>
						<th>开始时间</th>
						<th>结束时间</th>
						<th>报名数</th>
					</tr>
				</thead>
				<tbody>
					<tr v-for="c in catalog.items" :key="c.id">
						<td>
							<a class="row-link" :href="'/contests/' + c.id">{{ c.name }}</a>
							<small v-if="!c.rated" class="muted contest-unrated">unrated</small>
						</td>
						<td>
							{{ phase(c.start, c.end, catalog.now) }}
						</td>
						<td>
							<span class="schedule-label" aria-hidden="true">开始</span
							><time :datetime="new Date(c.start * 1000).toISOString()">{{
								local(c.start)
							}}</time>
						</td>
						<td>
							<span class="schedule-label" aria-hidden="true">结束</span
							><time :datetime="new Date(c.end * 1000).toISOString()">{{ local(c.end) }}</time>
						</td>
						<td><span class="schedule-label" aria-hidden="true">报名数</span>{{ c.entries }}</td>
					</tr>
				</tbody>
			</table>
			<p v-else class="activity-empty">暂无比赛</p>
		</section>
	</template>
	<template v-if="detail">
		<p>
			<a href="/contests">比赛</a> / {{ phaseName[detail.phase] }} · {{ local(detail.event.start) }} 至
			<span class="contest-end"
				>{{ local(detail.event.end)
				}}<span v-if="!detail.event.rated" class="contest-unrated"> · unrated</span></span
			>
		</p>
		<nav class="chapter-nav" aria-label="比赛详情">
			<a
				:href="'/contests/' + detail.event.id"
				:aria-current="activeTab === 'overview' ? 'page' : undefined"
				>比赛概览</a
			>
			<a
				:href="'/contests/' + detail.event.id + '#submissions'"
				:aria-current="activeTab === 'submissions' ? 'page' : undefined"
				>提交</a
			>
			<a
				:href="'/contests/' + detail.event.id + '#standings'"
				:aria-current="activeTab === 'standings' ? 'page' : undefined"
				>榜单</a
			>
		</nav>
		<div v-show="activeTab === 'overview'">
			<section v-if="detail.ownStanding" class="sheet activity-section">
				<h2>本队成绩</h2>
				<p>
					排名 {{ detail.ownStanding.place ?? "?" }} · 通过 {{ detail.ownStanding.solved }} 题 ·
					罚时 {{ detail.ownStanding.penalty }} 分钟
				</p>
				<table v-if="detail.problemCount">
					<thead>
						<tr>
							<th v-for="n in detail.problemCount" :key="n">{{ letter(n - 1) }}</th>
						</tr>
					</thead>
					<tbody>
						<tr>
							<StandingsCell
								v-for="n in detail.problemCount"
								:key="n"
								:cell="detail.ownStanding.cells[n - 1]"
							/>
						</tr>
					</tbody>
				</table>
			</section>
			<p v-if="detail.phase === 'before' || detail.admin">
				<template v-if="detail.phase === 'before'">{{
					detail.event.moderated ? "报名需管理员批准" : "直接报名"
				}}</template>
				<a v-if="detail.admin" :href="'/contests/' + detail.event.id + '/registrations'">报名管理</a>
			</p>
			<section v-if="detail.phase === 'before' && detail.mine" class="sheet activity-section">
				<h2>我的报名</h2>
				<p>
					{{
						detail.mine.status === "pending"
							? "待批准"
							: detail.mine.status === "cancelled"
								? "已取消"
								: "已报名"
					}}
					· {{ detail.mine.name }} · {{ detail.members.map((m) => m.name).join("、") }}
				</p>
			</section>
			<section v-else-if="detail.phase === 'before'" class="sheet activity-section">
				<h2>报名</h2>
				<template v-if="logged"
					><Form inline-feedback :target="'/contests/' + detail.event.id + '/register'">
						<fieldset class="registration-identity">
							<legend>参赛身份</legend>
							<div class="identity-options">
								<label>
									<input
										v-model="registrationMode"
										type="radio"
										name="mode"
										value="individual"
									/>
									个人报名
								</label>
								<label>
									<input v-model="registrationMode" type="radio" name="mode" value="team" />
									团队报名
								</label>
							</div>
						</fieldset>
						<template v-if="registrationMode === 'team'">
							<AppSelect
								v-model="team"
								class="registration-team"
								name="team"
								label="选择团队"
								:options="teamOptions"
								:placeholder="teamOptions.length ? '请选择团队' : '暂无可代表的团队'"
								required
							/>
							<template v-if="selectedTeam">
								<input
									type="hidden"
									name="roster"
									:value="selectedTeam.members.map((m) => m.id).join(',')"
								/>
								<p class="registration-roster">
									{{ selectedTeam.members.map((m) => m.name).join("、") }}
								</p>
							</template>
						</template>
						<div class="registration-actions">
							<button :disabled="registrationMode === 'team' && !selectedTeam">确认报名</button>
						</div>
					</Form></template
				><a v-else :href="loginRequiredPath">登录后报名</a>
			</section>
			<section v-if="detail.problems.length" class="sheet table-scroll activity-section">
				<h2 id="contest-problems">赛题</h2>
				<table aria-labelledby="contest-problems" class="contest-problems">
					<thead>
						<tr>
							<th scope="col">题号</th>
							<th scope="col">题目名称</th>
						</tr>
					</thead>
					<tbody>
						<tr v-for="p in detail.problems" :key="p.id">
							<td>{{ letter(p.position) }}</td>
							<td>
								<a class="row-link" :href="'/p/' + p.id + '?contest=' + detail.event.id">{{
									p.title
								}}</a>
							</td>
						</tr>
					</tbody>
				</table>
			</section>
			<ContestMessages
				v-if="detail.admin || (detail.mine && !detail.mine.status)"
				:detail="detail"
				:letter="letter"
			/>
		</div>
		<section v-if="activeTab === 'submissions'" class="sheet table-scroll activity-section">
			<h2>本场提交</h2>
			<p v-if="detail.phase === 'before'" class="activity-empty">比赛尚未开始</p>
			<p v-else-if="!detail.admin && !detail.mine" class="activity-empty">
				仅裁判和参赛者可查看本场提交
			</p>
			<table v-else-if="detail.jobs.length">
				<thead>
					<tr>
						<th>提交编号</th>
						<th>距开赛</th>
						<th>题号</th>
						<th>提交人</th>
						<th>判定</th>
					</tr>
				</thead>
				<tbody>
					<tr v-for="j in detail.jobs" :key="j.id">
						<td><a :href="'/submit/' + j.submissionNumber">#{{ j.submissionNumber }}</a></td>
						<td>{{ elapsedTime(j.elapsedSeconds) }}</td>
						<td>P{{ j.problem }}</td>
						<td>{{ j.name }}</td>
						<td>
							<span class="status" :class="verdictClass(j.verdict, j.score)">{{
								verdictLabel(j.verdict, j.failedCase) ??
								(j.state === "queued" ? "排队中" : "评测中")
							}}</span>
						</td>
					</tr>
				</tbody>
			</table>
			<p v-else class="activity-empty">暂无提交</p>
		</section>
		<section v-if="activeTab === 'standings'" class="sheet table-scroll activity-section scoreboard">
			<h2>榜单</h2>
			<p v-if="detail.awaitingResults" role="status">仍有提交等待判定，排名将自动更新。</p>
			<p v-else-if="detail.ratingPending" role="status">Rating 等待结算。</p>
			<p v-if="detail.frozen">
				{{ detail.admin ? "公开榜已封榜，当前显示裁判实时排名。" : "已封榜，等待公布最终成绩。" }}
			</p>
			<Form
				v-if="detail.admin && detail.phase === 'after' && detail.frozen"
				:target="'/contests/' + detail.event.id + '/unfreeze'"
			>
				<button>立即解封并公布最终榜</button>
			</Form>
			<div
				v-if="detail.standings.length"
				class="table-scroll"
				tabindex="0"
				role="region"
				aria-label="榜单"
			>
				<table>
					<thead>
						<tr>
							<th>排名</th>
							<th>参赛者</th>
							<th v-if="detail.event.rated">
								{{ detail.phase === "before" ? "当前 Rating" : "赛前 Rating" }}
							</th>
							<th v-if="detail.event.rated && detail.phase === 'after' && !detail.frozen">
								Rating 变化
							</th>
							<th class="solved-count">通过</th>
							<th>罚时</th>
							<th
								v-for="n in detail.problemCount"
								:key="n"
								:title="detail.problems.find((p) => p.position === n - 1)?.title"
							>
								{{ letter(n - 1) }}
							</th>
						</tr>
					</thead>
					<tbody>
						<tr v-for="row in detail.standings" :key="row.entry">
							<td>{{ row.place }}</td>
							<th scope="row">{{ row.name }}</th>
							<td v-if="detail.event.rated">
								{{ row.rating == null ? "—" : Math.round(row.rating) }}
							</td>
							<td v-if="detail.event.rated && detail.phase === 'after' && !detail.frozen">
								{{
									row.delta == null || detail.ratingPending
										? "—"
										: signedRating.format(row.delta)
								}}
							</td>
							<td class="solved-count">{{ row.solved }}</td>
							<td>{{ row.penalty }}</td>
							<StandingsCell
								v-for="n in detail.problemCount"
								:key="n"
								:cell="row.cells[n - 1]"
							/>
						</tr>
					</tbody>
				</table>
			</div>
			<p v-else class="activity-empty">
				{{ detail.phase === "before" ? "比赛开始后显示榜单" : "暂无报名记录" }}
			</p>
		</section>
	</template>
</template>

<style scoped>
.registration-team {
	max-width: 24rem;
}
.registration-identity {
	border: 0;
	margin: 12px 0 16px;
	padding: 0;
}
.registration-identity legend {
	padding: 0;
	background: transparent;
	color: var(--muted);
	font-size: 0.875rem;
}
.identity-options {
	display: flex;
	flex-wrap: wrap;
	gap: 8px;
	margin-top: 6px;
}
.identity-options label {
	display: flex;
	align-items: center;
	gap: 8px;
	max-width: 100%;
	min-height: 40px;
	margin: 0;
	padding: 6px 14px;
	border: 1px solid var(--control-border);
	border-radius: 2px;
	overflow-wrap: anywhere;
	cursor: pointer;
}
.identity-options label:hover,
.identity-options label:has(:checked) {
	border-color: var(--ink);
}
.identity-options input[type="radio"] {
	flex: none;
	width: 1em;
	height: 1em;
	margin: 0;
	padding: 0;
	accent-color: var(--ink);
}
small.contest-unrated {
	font-size: 0.9375em;
}
.contest-end {
	white-space: nowrap;
}
.contest-end .contest-unrated {
	font-size: 1.0625em;
}
.contest-problems th:first-child {
	width: 6em;
}
</style>
