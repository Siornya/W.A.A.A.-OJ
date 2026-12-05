-- Resolve public feedback at read time so the same submission reverts at contest end.
CREATE TEMP VIEW submission_feedback AS
SELECT job, details,
	CASE WHEN details='first-failure' AND result->>'$.verdict' IN ('WA','PE','TLE','MLE','OLE','RE')
		THEN coalesce(result->>'$.failedCase', (
			SELECT point.value->>'$.id' FROM json_each(result,'$.cases') point
			WHERE point.value->>'$.verdict'=result->>'$.verdict' ORDER BY point.key LIMIT 1
		))
	END AS failedCase
FROM (
	SELECT j.id AS job, j.result,
		coalesce(CASE WHEN c.starts_at<=unixepoch() AND unixepoch()<s.ends_at THEN s.show_details END,
			v.data->>'$.showDetails', 'none') AS details
	FROM jobs j
	LEFT JOIN versions v ON v.id=j.version
	LEFT JOIN contest_jobs cj ON cj.job=j.id
	LEFT JOIN contest_entries e ON e.id=cj.entry
	LEFT JOIN contest_settings s ON s.contest=e.contest
	LEFT JOIN contests c ON c.id=s.contest
	WHERE j.kind='submit'
);
