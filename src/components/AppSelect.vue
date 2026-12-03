<script setup lang="ts">
import { computed, nextTick, ref, useId, watch } from "vue";

const props = defineProps<{
	label: string;
	options: readonly (string | { value: string; label: string })[];
	modelValue?: string;
	defaultValue?: string;
	hideLabel?: boolean;
	placeholder?: string;
	name?: string;
	disabled?: boolean;
	required?: boolean;
}>();
const emit = defineEmits<{ "update:modelValue": [value: string]; select: [value: string] }>();
const options = computed(() =>
	props.options.map((item) => (typeof item === "string" ? { value: item, label: item } : item)),
);
const localValue = ref<string>();
watch(
	() => props.defaultValue,
	() => {
		localValue.value = undefined;
	},
);
const selected = computed(() => {
	const value = props.modelValue ?? localValue.value ?? props.defaultValue;
	return (
		options.value.find((item) => item.value === value) ??
		(props.modelValue === undefined ? options.value[0] : undefined)
	);
});
const field = ref<HTMLSelectElement>();
const menu = ref<HTMLUListElement>();
const validation = ref("");
function change(event: Event) {
	const value = (event.target as HTMLSelectElement).value;
	localValue.value = value;
	validation.value = "";
	emit("update:modelValue", value);
	emit("select", value);
}
function invalid() {
	validation.value = field.value?.validationMessage || "请选择一项";
	trigger.value?.focus();
}
const id = useId();
const root = ref<HTMLElement>();
const trigger = ref<HTMLButtonElement>();
const expanded = ref(false);
const active = ref(0);
function positionMenu() {
	if (!expanded.value || !menu.value || !trigger.value) return;
	const rect = trigger.value.getBoundingClientRect();
	const below = window.innerHeight - rect.bottom;
	const above = rect.top;
	const height = Math.min(menu.value.scrollHeight + 1, 224);
	const up = below < height && above > below;
	Object.assign(menu.value.style, {
		left: rect.left + "px",
		width: rect.width + "px",
		top: up ? "auto" : rect.bottom + "px",
		bottom: up ? window.innerHeight - rect.top + "px" : "auto",
		maxHeight: Math.max(0, Math.min(224, up ? above : below)) + "px",
	});
	menu.value.classList.toggle("above", up);
}
watch(
	expanded,
	(open, _, cleanup) => {
		if (!open) {
			menu.value?.hidePopover();
			return;
		}
		menu.value?.showPopover();
		positionMenu();
		document.addEventListener("pointerdown", outside);
		window.addEventListener("resize", positionMenu);
		window.addEventListener("scroll", positionMenu, true);
		cleanup(() => {
			document.removeEventListener("pointerdown", outside);
			window.removeEventListener("resize", positionMenu);
			window.removeEventListener("scroll", positionMenu, true);
		});
	},
	{ flush: "post" },
);
watch(
	() => props.disabled || !props.options.length,
	(disabled) => {
		if (disabled) expanded.value = false;
	},
);

function highlight(index: number) {
	active.value = Math.max(0, Math.min(index, props.options.length - 1));
	nextTick(() => document.getElementById(id + "-" + active.value)?.scrollIntoView({ block: "nearest" }));
}
function open() {
	if (props.disabled || !props.options.length) return;
	expanded.value = true;
	trigger.value?.focus();
	highlight(options.value.findIndex((option) => option.value === selected.value?.value));
}
function choose(index: number) {
	const option = options.value[index];
	if (option && field.value && option.value !== selected.value?.value) {
		field.value.value = option.value;
		field.value.dispatchEvent(new Event("input", { bubbles: true }));
		field.value.dispatchEvent(new Event("change", { bubbles: true }));
	} else if (option) emit("select", option.value);
	expanded.value = false;
}
function move(offset: number) {
	if (expanded.value) highlight(active.value + offset);
	else open();
}
let search = "";
let lastKey = 0;
function findByPrefix(event: KeyboardEvent) {
	if (
		event.key.length !== 1 ||
		event.key === " " ||
		event.ctrlKey ||
		event.metaKey ||
		event.altKey ||
		event.isComposing
	)
		return;
	const now = performance.now();
	search = (now - lastKey < 700 ? search : "") + event.key.toLocaleLowerCase();
	lastKey = now;
	const index = options.value.findIndex((item) => item.label.toLocaleLowerCase().startsWith(search));
	if (index < 0) return;
	event.preventDefault();
	if (!expanded.value) open();
	highlight(index);
}
function escape(event: KeyboardEvent) {
	if (!expanded.value) return;
	event.preventDefault();
	event.stopPropagation();
	expanded.value = false;
}
function outside(event: PointerEvent) {
	if (!root.value?.contains(event.target as Node)) expanded.value = false;
}
</script>

<template>
	<div ref="root" class="app-select">
		<label :for="id" :class="{ 'sr-only': hideLabel }">{{ label }}</label>
		<select
			ref="field"
			class="form-value"
			aria-hidden="true"
			tabindex="-1"
			:name="name"
			:required="required"
			:disabled="disabled"
			:value="selected?.value ?? ''"
			@change="change"
			@invalid.prevent="invalid"
		>
			<option v-if="!selected" value="" disabled></option>
			<option v-for="item in options" :key="item.value" :value="item.value">{{ item.label }}</option>
		</select>
		<button
			:id="id"
			ref="trigger"
			type="button"
			role="combobox"
			aria-haspopup="listbox"
			:aria-required="required || undefined"
			:aria-controls="id + '-list'"
			:aria-expanded="expanded"
			:aria-activedescendant="expanded ? id + '-' + active : undefined"
			:disabled="disabled || !options.length"
			@click="expanded ? (expanded = false) : open()"
			@blur="expanded = false"
			@keydown.down.prevent="move(1)"
			@keydown.up.prevent="move(-1)"
			@keydown.home.prevent="
				open();
				highlight(0);
			"
			@keydown.end.prevent="
				open();
				highlight(options.length - 1);
			"
			@keydown.enter.prevent="expanded ? choose(active) : open()"
			@keydown.space.prevent="expanded ? choose(active) : open()"
			@keydown.esc="escape"
			@keydown="findByPrefix"
		>
			<span class="value">{{ selected?.label ?? placeholder ?? "请选择" }}</span>
			<span class="arrow chevron" aria-hidden="true"></span>
		</button>
		<ul ref="menu" popover="manual" :id="id + '-list'" role="listbox" :aria-label="label">
			<li
				v-for="(option, i) in options"
				:id="id + '-' + i"
				:key="option.value"
				role="option"
				:aria-selected="option.value === selected?.value"
				:class="{ active: i === active }"
				@pointermove="active = i"
				@mousedown.prevent
				@click="choose(i)"
			>
				<span class="option-label" :title="option.label">{{ option.label }}</span>
				<span class="checkmark" aria-hidden="true">✓</span>
			</li>
		</ul>
		<p v-if="validation && !selected?.value" role="alert">{{ validation }}</p>
	</div>
</template>

<style scoped>
@font-face {
	font-family: "OJ Check";
	src: url("../assets/oj-check.woff2?no-inline") format("woff2");
	font-display: block;
	unicode-range: U+2713;
}
.app-select {
	position: relative;
	margin-block: 12px;
}
.app-select > .form-value {
	position: absolute;
	width: 1px;
	height: 1px;
	padding: 0;
	margin: 0;
	border: 0;
	clip-path: inset(50%);
	pointer-events: none;
}
label {
	margin: 0 0 5px;
}
button,
ul {
	width: 100%;
	border: 1px solid var(--control-border);
	border-radius: 0;
	background: var(--paper);
	color: var(--ink);
}
button,
li {
	display: flex;
	align-items: center;
	justify-content: space-between;
	gap: 12px;
	padding: 8px 12px;
	font: inherit;
	text-align: start;
	overflow-wrap: anywhere;
}
.app-select > button {
	align-items: stretch;
	min-height: 38px;
	padding: 0;
	gap: 0;
}
.value {
	/* Optically center the glyphs within the control's line box. */
	padding: 8px 12px 4px;
	align-self: center;
}
.arrow {
	display: grid;
	place-items: center;
	flex: 0 0 42px;
}
button[aria-expanded="true"] .arrow {
	background: var(--band);
	color: var(--on-band);
}
.arrow::after {
	transform: translateY(-2px) rotate(45deg);
}
button[aria-expanded="true"] .arrow::after {
	transform: translateY(2px) rotate(225deg);
}
button:disabled {
	color: var(--muted);
	cursor: default;
}
ul {
	position: fixed;
	inset: auto;
	z-index: 2;
	margin: 0;
	padding: 0;
	border-top: 0;
	max-height: 14rem;
	overflow-y: auto;
	list-style: none;
}
ul.above {
	border-top: 1px solid var(--control-border);
	border-bottom: 0;
}
li {
	cursor: pointer;
}
.option-label {
	overflow: hidden;
	white-space: nowrap;
	text-overflow: ellipsis;
}
.checkmark {
	flex: none;
	width: 1em;
	color: var(--signal);
	font:
		16px/1 "OJ Check",
		sans-serif;
	visibility: hidden;
}
li[aria-selected="true"] .option-label {
	font-weight: 650;
}
li[aria-selected="true"] .checkmark {
	visibility: visible;
}
li.active {
	background: var(--surface);
}
</style>
