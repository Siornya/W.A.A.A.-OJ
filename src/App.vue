<script setup lang="ts">
import { computed, defineAsyncComponent, onUnmounted, provide, ref, shallowRef, watch } from "vue";
import { useRoute } from "vue-router";
import { fetchPage, router } from "./router.ts";
import loneTrailAvatar from "./assets/lone-trail-avatar.png";
import defaultAvatarLight from "./assets/default-avatar-light.png";
import defaultAvatarDark from "./assets/default-avatar-dark.png";
import AnnouncementView from "./views/AnnouncementView.vue";
import HomeView from "./views/HomeView.vue";
import ProblemListView from "./views/ProblemListView.vue";
import TeamView from "./views/TeamView.vue";
import TeamsView from "./views/TeamsView.vue";
import ListsView from "./views/ListsView.vue";
import RegistrationsView from "./views/RegistrationsView.vue";
import ContestsView from "./views/ContestsView.vue";
import ProfileView from "./views/ProfileView.vue";
import AccountView from "./views/AccountView.vue";
import AdminView from "./views/AdminView.vue";
import HistoryView from "./views/HistoryView.vue";
import type { Page } from "./types/page.ts";
import { useSkin } from "./theme/local.ts";
import FloatingNotice from "./components/FloatingNotice.vue";
import RailIcon from "./components/RailIcon.vue";
import OptionsView from "./views/OptionsView.vue";
import AuthorView from "./views/AuthorView.vue";
import StudioView from "./views/StudioView.vue";
import SubmitView from "./views/SubmitView.vue";
import HelpView from "./views/HelpView.vue";
import JobView from "./views/JobView.vue";

const ProblemView = defineAsyncComponent(() => import("./views/ProblemView.vue"));
const view = shallowRef<Page>();
const fullAccess = computed(() => !!view.value && (!view.value.user?.external || !!view.value.user.admin));
const contestActive = computed(() => {
	const v = view.value;
	if (!v) return false;
	if (v.page === "problem" || v.page === "submit") return !!v.data.p.contest;
	if (v.page === "job") return !!v.data.j.contest;
	return v.page === "registrations" || v.page === "contest" || v.page === "contests";
});
const authorActive = computed(() => {
	const page = view.value;
	return (
		page?.page === "author" ||
		page?.page === "studio" ||
		(page?.page === "problem" && page.data.preview) ||
		(page?.page === "job" && ["verify", "trial"].includes(page.data.j.kind))
	);
});
const error = ref("");
const theme = ref(document.documentElement.dataset.theme ?? "system");
const isDark = useSkin(theme);
watch(theme, (value) => {
	document.documentElement.dataset.theme = value;
	try {
		localStorage.setItem("oj.theme", value);
	} catch {
		// The selected theme still applies on this page.
	}
});
const showTags = ref(false);
try {
	showTags.value = localStorage.getItem("oj.showTags") === "true";
} catch {
	// Storage may be disabled by the browser.
}
watch(showTags, (visible) => {
	try {
		localStorage.setItem("oj.showTags", String(visible));
	} catch {
		// The preference still applies for this visit.
	}
});
provide(
	"csrf",
	computed(() => view.value?.token),
);
let timer: ReturnType<typeof setTimeout>;
const route = useRoute();
const pageKey = ref(0);
const settingsNoticeKey = ref(0);
const showSettingsNotice = ref(false);
function confirmSettingsSaved() {
	settingsNoticeKey.value++;
	showSettingsNotice.value = true;
}
const avatarRevision = ref(0);
let refresh: AbortController | undefined;
function show(next: Page) {
	view.value = next;
	error.value = "";
	clearTimeout(timer);
	if (
		next.page === "contest" &&
		(next.data.phase !== "after" ||
			next.data.frozen ||
			next.data.awaitingResults ||
			next.data.ratingPending)
	)
		timer = setTimeout(load, 15000);
	if (next.page === "contests" || next.page === "home") {
		const items = next.page === "home" ? next.data.contests : next.data.items;
		const change = Math.min(...items.flatMap((c) => [c.start, c.end]).filter((t) => t > next.data.now));
		if (Number.isFinite(change))
			timer = setTimeout(load, Math.min(2147483647, (change - next.data.now) * 1000));
	}
}
async function load() {
	refresh?.abort();
	const controller = new AbortController();
	refresh = controller;
	const path = route.fullPath.split("#")[0];
	try {
		const result = await fetchPage(path, controller.signal);
		if (controller.signal.aborted) return;
		if (result.path !== path) await router.replace(result.path);
		else if (result.page) show(result.page);
	} catch (e) {
		if (controller.signal.aborted) return;
		error.value = e instanceof Error ? e.message : "加载失败";
	}
}
watch(
	() => route.meta.result,
	(result) => {
		clearTimeout(timer);
		refresh?.abort();
		pageKey.value++;
		document.title = "W.A.A.A. OJ";
		if (result?.page) show(result.page);
		else {
			view.value = undefined;
			error.value = result?.error ?? "加载失败";
		}
	},
	{ immediate: true },
);
onUnmounted(() => {
	clearTimeout(timer);
	refresh?.abort();
});
</script>

<template>
	<FloatingNotice
		v-if="showSettingsNotice"
		:key="settingsNoticeKey"
		message="题目设置已保存"
		@dismiss="showSettingsNotice = false"
	/>
	<a class="skip" href="#content">跳到主要内容</a>
	<nav class="site-rail" aria-label="主导航">
		<span class="rail-brand" title="W.A.A.A. OJ">
			<svg aria-hidden="true" viewBox="12 29 127 55" width="46" height="22">
				<defs>
					<clipPath id="lone-trail-trace">
						<path
							d="M13.5 79.5 Q59 65 137 30.5 L110.2 45.1 L105 57 L106.7 46.9 L40 82 Q31 84 13.5 79.5 Z M107.8 44.1 L111.3 33.6 L112.4 33.3 L111 43 Z"
						/>
						<path
							d="M24.6 64.3 C43 39.8 60 37.8 81.8 54 C99 66 116 59 137.5 42.4 C121 59.3 108.8 70.8 94 67.8 C78.2 67.9 66.9 49.4 51.6 50.6 C41.3 50.4 32.4 57.5 24.6 64.3 Z"
						/>
					</clipPath>
				</defs>
				<image :href="loneTrailAvatar" width="150" height="150" clip-path="url(#lone-trail-trace)" />
			</svg>
			<span class="sr-only">W.A.A.A. OJ</span>
		</span>
		<a
			v-if="fullAccess"
			class="rail-item"
			href="/"
			:aria-current="view?.page === 'home' || view?.page === 'announcement' ? 'page' : undefined"
			><RailIcon name="home" />主页</a
		>
		<a class="rail-item" href="/contests" :aria-current="contestActive ? 'page' : undefined">
			<RailIcon name="contest" />比赛
		</a>
		<a
			class="rail-item"
			href="/problems"
			:aria-current="
				view &&
				!authorActive &&
				!contestActive &&
				(['index', 'problem', 'submit'].includes(view.page) ||
					(view.page === 'job' && view.data.j.kind !== 'submit'))
					? 'page'
					: undefined
			"
			><RailIcon name="library" />题库</a
		>
		<a
			v-if="view?.user"
			class="rail-item"
			href="/lists"
			:aria-current="view?.page === 'lists' || view?.page === 'list' ? 'page' : undefined"
		>
			<RailIcon name="list" />题单
		</a>
		<a
			v-if="view?.user && fullAccess"
			class="rail-item"
			href="/history"
			:aria-current="
				view?.page === 'history' ||
				(view?.page === 'job' && !contestActive && view.data.j.kind === 'submit')
					? 'page'
					: undefined
			"
			><RailIcon name="submit" />提交</a
		>
		<a
			v-if="fullAccess && (view?.user?.author || view?.user?.admin)"
			class="rail-item"
			href="/studio"
			:aria-current="authorActive ? 'page' : undefined"
		>
			<RailIcon name="author" />出题
		</a>
		<div class="rail-account">
			<a
				v-if="view?.user"
				class="rail-item"
				href="/teams"
				:aria-current="view.page === 'teams' || view.page === 'team' ? 'page' : undefined"
			>
				<RailIcon name="teams" />队伍
			</a>
			<a class="rail-item" href="/help" :aria-current="view?.page === 'help' ? 'page' : undefined">
				<RailIcon name="help" />帮助
			</a>
			<a
				class="rail-item"
				href="/options"
				:aria-current="view?.page === 'options' ? 'page' : undefined"
			>
				<RailIcon name="options" />选项
			</a>
			<a
				v-if="view"
				class="account-avatar"
				:href="view.user ? '/profile' : '/account/login'"
				:aria-label="view.user ? view.user.name + '的个人资料' : '登录'"
				:title="view.user ? '个人资料' : '登录'"
				:aria-current="view.page === 'profile' ? 'page' : undefined"
			>
				<img
					v-if="view.user?.hasAvatar"
					:src="'/api/options/avatar?user=' + view.user.id + '&v=' + avatarRevision"
					alt=""
				/>
				<img v-else :src="isDark ? defaultAvatarDark : defaultAvatarLight" alt="" />
			</a>
		</div>
	</nav>
	<main :key="pageKey" id="content" tabindex="-1" :class="view && 'page-' + view.page">
		<p v-if="error" role="alert">{{ error }} <button @click="load">重新加载</button></p>
		<p v-else-if="!view">正在加载…</p>
		<HomeView
			v-else-if="view.page === 'home'"
			v-bind="view.data"
			:logged="!!view.user"
			:admin="!!view.user?.admin"
		/>
		<AnnouncementView
			v-else-if="view.page === 'announcement'"
			v-bind="view.data"
			:admin="!!view.user?.admin"
		/>
		<ContestsView v-else-if="view.page === 'contests'" :catalog="view.data" :logged="!!view.user" />
		<RegistrationsView v-else-if="view.page === 'registrations'" v-bind="view.data" />
		<ContestsView v-else-if="view.page === 'contest'" :detail="view.data" :logged="!!view.user" />
		<ListsView v-else-if="view.page === 'lists'" :catalog="view.data" />
		<ListsView v-else-if="view.page === 'list'" :detail="view.data" />
		<TeamsView v-else-if="view.page === 'teams'" v-bind="view.data" />
		<TeamView v-else-if="view.page === 'team'" v-bind="view.data" />
		<OptionsView
			v-else-if="view.page === 'options'"
			v-bind="view.data"
			:username="view.user?.name"
			:admin="!!view.user?.admin"
			@renamed="load"
			@avatar-changed="avatarRevision++"
			v-model:theme="theme"
		/>
		<HelpView v-else-if="view.page === 'help'" />
		<ProblemListView
			v-else-if="view.page === 'index'"
			v-bind="view.data"
			v-model:show-tags="showTags"
			:logged="!!view.user"
		/>
		<ProfileView v-else-if="view.page === 'profile' && view.user" :user="view.user" v-bind="view.data" />
		<AccountView v-else-if="view.page === 'account'" v-bind="view.data" />
		<AdminView v-else-if="view.page === 'admin'" v-bind="view.data" />
		<AuthorView v-else-if="view.page === 'author'" v-bind="view.data" />
		<StudioView v-else-if="view.page === 'studio'" v-bind="view.data" />
		<ProblemView
			v-else-if="view.page === 'problem'"
			v-bind="view.data"
			:logged="!!view.user"
			@settings-saved="confirmSettingsSaved"
		/>
		<SubmitView v-else-if="view.page === 'submit'" v-bind="view.data" />
		<JobView v-else-if="view.page === 'job'" v-bind="view.data" @finished="load" />
		<HistoryView v-else-if="view.page === 'history'" v-bind="view.data" />
	</main>
</template>
