-- The API now runs published versions (rule_versions, flow_versions) and never the working copy. Some approved changes had
-- left no such row, so what they put live is kept here once. An open draft is not published: callers go back to the last
-- published version of that rule or flow (docs/api-reference.md, "Upgrading").

-- 0. A product refused by its id has no rule or flow of its own: its executions name the project, so Monitor shows them.
ALTER TABLE "executions" ADD COLUMN IF NOT EXISTS "projectId" TEXT;

-- 1. An approved promotion of a challenger, or its rollback, was kept as a DRAFT version. The newest one that is above the
--    published versions is what callers get today, unless it was discarded since (that sets the rule's number back) or
--    another version was approved after it.
WITH promoted AS (
  SELECT DISTINCT ON (v."ruleId") v."id", v."ruleId", v."version", v."definition" FROM "rule_versions" v
  JOIN "rules" w ON w."id" = v."ruleId" AND w."version" >= v."version"
  WHERE v."status" = 'DRAFT'
    AND NOT EXISTS (SELECT 1 FROM "rule_versions" l WHERE l."ruleId" = v."ruleId" AND l."status" = 'PUBLISHED' AND l."createdAt" > v."createdAt") AND (v."message" LIKE 'Challenger "%" promoted (approved by %' OR v."message" LIKE 'Promotion of "%" rolled back (approved by %')
    AND v."version" > coalesce((SELECT max(p."version") FROM "rule_versions" p WHERE p."ruleId" = v."ruleId" AND p."status" = 'PUBLISHED'), -1)
  ORDER BY v."ruleId", v."version" DESC
), marked AS (
  UPDATE "rule_versions" v SET "status" = 'PUBLISHED' FROM promoted p WHERE v."id" = p."id" RETURNING v."id"
)
UPDATE "rules" r SET
  "status" = CASE WHEN r."definition" = p."definition" THEN 'PUBLISHED'::"RuleStatus" ELSE r."status" END,
  "version" = CASE WHEN r."definition" = p."definition" THEN p."version" ELSE greatest(r."version", p."version" + 1) END
FROM promoted p WHERE r."id" = p."ruleId" AND r."status" = 'DRAFT';

-- 2. Published rules whose content has no published version, or an older one: steps that use a library item, a restored
--    version published again. A library item that has a published version is left alone: its working copy can hold changes
--    nobody approved.
WITH live AS (
  SELECT DISTINCT ON (v."ruleId") v."ruleId", v."definition" FROM "rule_versions" v WHERE v."status" = 'PUBLISHED' ORDER BY v."ruleId", v."version" DESC
), top AS (
  SELECT v."ruleId", max(v."version") AS n FROM "rule_versions" v GROUP BY v."ruleId"
), missing AS (
  SELECT r.*, CASE WHEN r."version" > coalesce(t.n, 0) THEN r."version" ELSE t.n + 1 END AS next
  FROM "rules" r LEFT JOIN live l ON l."ruleId" = r."id" LEFT JOIN top t ON t."ruleId" = r."id"
  WHERE r."status" = 'PUBLISHED' AND (l."ruleId" IS NULL OR (NOT r."library" AND l."definition" IS DISTINCT FROM r."definition"))
), added AS (
  INSERT INTO "rule_versions" ("id", "version", "definition", "inputSchema", "outputSchema", "ruleVariables", "status", "message", "ruleId", "createdById", "createdAt")
  SELECT 'lv' || md5(m."id" || ':' || m.next), m.next, m."definition", m."inputSchema", m."outputSchema", m."ruleVariables", 'PUBLISHED', 'Live when the API began to run published versions only', m."id", m."createdById", now()
  FROM missing m
  RETURNING "ruleId", "version"
)
UPDATE "rules" r SET "version" = a."version" FROM added a WHERE a."ruleId" = r."id" AND r."version" <> a."version";

-- 3. Versions did not hold the rule's variables: every version ran with the rule's own, also with those of an open draft.
--    Give them those, once: changeStats.variablesKept marks what was looked at, so a second run cannot bring in later ones.
UPDATE "rule_versions" v SET "ruleVariables" = r."ruleVariables" FROM "rules" r
WHERE r."id" = v."ruleId" AND v."status" = 'PUBLISHED' AND v."ruleVariables" IS NULL AND r."ruleVariables" IS NOT NULL AND r."ruleVariables" NOT IN ('null'::jsonb, '{}'::jsonb)
  -- versions written since then say so (changeStats.libraryRef): empty there means approved without variables
  AND NOT (coalesce(v."changeStats", '{}'::jsonb) ?| ARRAY['libraryRef', 'variablesKept']);
UPDATE "rule_versions" SET "changeStats" = (CASE WHEN jsonb_typeof("changeStats") = 'object' THEN "changeStats" ELSE '{}'::jsonb END) || '{"variablesKept": true}'::jsonb
WHERE "status" = 'PUBLISHED' AND NOT (coalesce("changeStats", '{}'::jsonb) ?| ARRAY['libraryRef', 'variablesKept']);

-- 4. Published flows that never got a version.
INSERT INTO "flow_versions" ("id", "version", "graph", "inputSchema", "outputSchema", "status", "message", "flowId", "createdAt")
SELECT 'lv' || md5(f."id"), greatest(f."version", coalesce((SELECT max(v."version") + 1 FROM "flow_versions" v WHERE v."flowId" = f."id"), 0)), f."graph", f."inputSchema", f."outputSchema", 'PUBLISHED', 'Live when the API began to run published versions only', f."id", now()
FROM "flows" f
WHERE f."status" = 'PUBLISHED' AND NOT EXISTS (SELECT 1 FROM "flow_versions" v WHERE v."flowId" = f."id" AND v."status" = 'PUBLISHED');

-- 5. Versions did not say how their step uses its library item. A live step whose published version holds the step's own
--    content gets the reference the step has now, so an approved library version reaches it while a draft is open and a
--    discarded draft leaves the link as it was. Runs after step 3, which reads the missing key as "from before".
UPDATE "rule_versions" v SET "changeStats" = (CASE WHEN jsonb_typeof(v."changeStats") = 'object' THEN v."changeStats" ELSE '{}'::jsonb END) || jsonb_build_object('libraryRef', r."libraryRef" - 'origins')
FROM "rules" r
WHERE r."id" = v."ruleId" AND r."status" = 'PUBLISHED' AND jsonb_typeof(r."libraryRef") = 'object' AND v."status" = 'PUBLISHED' AND v."definition" = r."definition"
  AND v."version" = (SELECT max(m."version") FROM "rule_versions" m WHERE m."ruleId" = v."ruleId" AND m."status" = 'PUBLISHED')
  AND NOT (coalesce(v."changeStats", '{}'::jsonb) ? 'libraryRef');
