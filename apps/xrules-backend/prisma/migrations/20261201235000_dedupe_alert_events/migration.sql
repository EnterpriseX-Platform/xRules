-- Before the evaluation lease (1/12), two replicas could open the same alert again while it was already open.
-- An event that started while an earlier event of the same condition was still open is a duplicate: remove it,
-- and the inbox note that repeats an earlier one (same title and text) within 5 minutes.
DELETE FROM "alert_events" a USING "alert_events" b
WHERE a."ruleId" = b."ruleId" AND (b."startedAt", b.id) < (a."startedAt", a.id)
  AND (b."resolvedAt" IS NULL OR b."resolvedAt" > a."startedAt");
DELETE FROM "monitor_notifications" a USING "monitor_notifications" b
WHERE a."workspaceId" = b."workspaceId" AND a.title = b.title AND a.body = b.body
  AND (b."createdAt", b.id) < (a."createdAt", a.id) AND a."createdAt" - b."createdAt" < interval '5 minutes';
