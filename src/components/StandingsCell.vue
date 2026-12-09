<script setup lang="ts">
import type { StandingCell } from "../../shared/standings.ts";

defineProps<{ cell?: StandingCell; pendingOnly?: boolean }>();
</script>

<template>
	<td v-if="cell?.minute != null" class="solved">
		<strong>+{{ cell.wrong || "" }}</strong>
		<small>{{ cell.minute }}</small>
	</td>
	<td v-else-if="cell?.pending">?{{ pendingOnly ? cell.pending : cell.wrong + cell.pending }}</td>
	<td v-else-if="cell?.wrong" class="unsolved">−{{ cell.wrong }}</td>
	<td v-else>—</td>
</template>

<style scoped>
.solved {
	padding-block: 6px;
	line-height: 1.2;
	color: var(--mint);
}
.solved small {
	display: block;
	color: inherit;
}
.unsolved {
	color: var(--brick);
	font-weight: bold;
}
</style>
