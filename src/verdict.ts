export function verdictClass(verdict?: string | null, score?: number | null) {
	if (!verdict || ["Queued", "Running", "SKIPPED"].includes(verdict)) return "";
	if (verdict === "AC" || verdict === "OK") return "good";
	if (verdict === "JE" || verdict === "SE") return "warning";
	// The judge reports a full score as AC, even when a checker awards points.
	if (score != null) return score > 0 ? "warning" : "bad";
	return verdict === "POINTS" ? "warning" : "bad";
}

export function verdictLabel(verdict?: string | null, failedCase?: string | null) {
	return verdict && failedCase ? `${verdict} on #${failedCase}` : verdict;
}
