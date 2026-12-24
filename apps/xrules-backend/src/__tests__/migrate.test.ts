// npx tsx --test src/__tests__/migrate.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseXml, all } from '../platform/migrate/xml.js';
import { dmn, exportDmn, unaryToCell, feelToFormula } from '../platform/migrate/dmn.js';
import { strategyXml, buildModel } from '../platform/migrate/strategy-xml.js';
import { createStrategyRuntime } from '../platform/migrate/strategy-runtime.js';
import { TEMPLATES } from '../platform/migrate/gallery.js';
import { scriptGaps } from '../platform/migrate/strategy-check.js';
import { tally, type RuleFact, type TraceStep } from '../platform/migrate/reconcile.js';
import { IMPORTERS, compare, importFile, lastCompare, projectMigration, sameValue } from '../platform/migrate/index.js';
import { db, person, reset } from './fakes.js';
import { runCalc } from '../services/execute.service.js';
import { evaluateTable } from '../services/table-eval.js';
import { Script, createContext } from 'node:vm';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

test('xml reader: attributes, entities, CDATA, self-closing', () => {
  const r = parseXml('<?xml version="1.0"?><a x="1 &amp; 2"><b/><c><![CDATA[<x>]]></c><d>&lt;5</d></a>');
  const a = all(r, 'a')[0];
  assert.equal(a.attrs.x, '1 & 2'); assert.equal(a.children.length, 3);
  assert.equal(all(r, 'c')[0].text, '<x>'); assert.equal(all(r, 'd')[0].text, '<5');
});

test('FEEL unary tests to table cells', () => {
  assert.equal(unaryToCell('-').cell, '');
  assert.equal(unaryToCell('[18..65]').cell, 'BTW 18 AND 65');
  assert.equal(unaryToCell('(0..100]').cell, 'BTW LO 0 AND 100');
  assert.equal(unaryToCell('"A","B"').cell, 'IN A, B');
  assert.equal(unaryToCell('< 600').cell, '< 600');
  assert.equal(unaryToCell('not("X")').cell, '!= X');
  assert.equal(unaryToCell('date("2020-01-01")').ok, false);
  assert.equal(feelToFormula('min(a, b) * 2', ['a', 'b']).expr, 'MIN(a, b) * 2');
  assert.equal(feelToFormula('for x in xs return x', ['xs']).ok, false);
});

const DMN = `<?xml version="1.0" encoding="UTF-8"?>
<definitions xmlns="https://www.omg.org/spec/DMN/20191111/MODEL/" id="d" name="Loan" namespace="x">
  <inputData id="i1" name="Applicant Age"><variable name="Applicant Age" typeRef="number"/></inputData>
  <inputData id="i2" name="Income"><variable name="Income" typeRef="number"/></inputData>
  <decision id="limit" name="Limit"><variable name="Limit" typeRef="number"/>
    <informationRequirement id="r1"><requiredInput href="#i2"/></informationRequirement>
    <literalExpression id="le"><text>min(Income * 5, 100000)</text></literalExpression></decision>
  <decision id="ok" name="Eligible">
    <informationRequirement id="r2"><requiredDecision href="#limit"/></informationRequirement>
    <decisionTable id="t" hitPolicy="FIRST">
      <input id="c1" label="Age"><inputExpression id="e1" typeRef="number"><text>Applicant Age</text></inputExpression></input>
      <input id="c2" label="Limit"><inputExpression id="e2" typeRef="number"><text>Limit</text></inputExpression></input>
      <output id="o1" name="Eligible" typeRef="boolean"/>
      <rule id="a"><inputEntry id="a1"><text>[20..60]</text></inputEntry><inputEntry id="a2"><text>&gt;= 10000</text></inputEntry><outputEntry id="a3"><text>true</text></outputEntry></rule>
      <rule id="b"><inputEntry id="b1"><text>-</text></inputEntry><inputEntry id="b2"><text>-</text></inputEntry><outputEntry id="b3"><text>false</text></outputEntry></rule>
    </decisionTable></decision>
  <businessKnowledgeModel id="bkm" name="Helper"/>
</definitions>`;

test('DMN import: tables, literal expressions, DRD order, unmapped list', () => {
  assert.equal(IMPORTERS.find(i => i.detect(DMN))?.key, 'dmn');
  const plan = dmn.parse(DMN);
  const steps = plan.topics[0].steps;
  assert.deepEqual(steps.map(s => s.name), ['Limit', 'Eligible']); // required decision first
  const table = steps[1].rules[0].definition;
  assert.deepEqual(table.rules[0].inputs, ['BTW 20 AND 60', '>= 10000']);
  assert.equal(steps[0].rules[0].definition.lines[0].expr, 'MIN(Income * 5, 100000)');
  assert.ok(plan.report.some(r => r.kind === 'business knowledge model' && r.status === 'unmapped'));
  // and it runs
  const ctx: any = { Applicant_Age: 30, Income: 3000 };
  Object.assign(ctx, runCalc(steps[0].rules[0].definition, ctx));
  assert.equal(ctx.Limit, 15000);
  assert.equal(evaluateTable(table, ctx).Eligible ?? evaluateTable(table, ctx), true);
});

test('DMN export reads back the same tables', () => {
  const plan = dmn.parse(DMN);
  const rules = plan.topics[0].steps.map((s, i) => ({ id: `r${i}`, name: s.name, type: s.rules[0].type, definition: s.rules[0].definition }));
  const { xml, skipped } = exportDmn({ id: 't1', name: 'Loan' }, rules);
  assert.deepEqual(skipped, []);
  const again = dmn.parse(xml);
  const t2 = again.topics[0].steps.find(s => s.name === 'Eligible')!.rules[0].definition;
  assert.deepEqual(t2.rules.map((r: any) => r.inputs), [['BTW 20 AND 60', '>= 10000'], ['', '']]);
  assert.deepEqual(again.topics[0].steps.map(s => s.name), ['Limit', 'Eligible']);
});

// a small made-up strategy design export: a call split, a sub-population split, a strategy table, a user function,
// a policy rule set and derived data
const SX = `<client_system name="Demo"><data_universe><data_source name="In"><characteristic name="In.Age"><data_type>1</data_type></characteristic>
<characteristic name="In.Type"><data_type>2</data_type></characteristic><characteristic name="In.Call"><data_type>1</data_type></characteristic></data_source></data_universe>
<client_system_SDS><business_area><component><component_lib>
<business_objective name="Main"><business_objective_flow name="Main"><flow><process_flow name="Entry" type="goto">
  <process_object name="split" type="classsetsplit">
    <xconnector><process_object name="c1" type="outcome"><process_object name="Run" type="performflow"><functional_process func_obj="Checks" type="perform"/></process_object></process_object><outcome name="One"/></xconnector>
    <xconnector><process_object name="c2" type="outcome"><process_object name="Run" type="performflow"><functional_process func_obj="Limit" type="perform"/></process_object></process_object><outcome name="Two"/></xconnector>
    <functional_process func_obj="In.Call.Calls" type="classsetmapping"/></process_object></process_flow></flow></business_objective_flow></business_objective>
<class_set name="Calls" linked_characteristic_name="In.Call" data_type="1"><base_class_set><interval name="One"><range>1</range><outcome name="One"/><is_Others>false</is_Others></interval><interval name="Two"><range>2</range><outcome name="Two"/><is_Others>false</is_Others></interval><interval name="Others"><outcome name="Others"/><is_Others>true</is_Others></interval></base_class_set></class_set>
<sub_pop name="Employee"><script>'In.Type' = "EMP"</script></sub_pop>
<user_script_func name="UF Band"><func_param type="1"/><script>IF 'x' &gt;= 50 THEN RETURN "OLD" ELSE IF 'x' &gt;= 20 THEN RETURN "ADULT" ELSE RETURN "YOUNG" ENDIF ENDIF</script></user_script_func>
<derived_data name="Band"><script>'Local.Band' = 'UF Band'('In.Age')
'Local.Count' = 0
REPEAT
  'Local.Count' = 'Local.Count' + 1
UNTIL 'Local.Count' &gt;= 3</script></derived_data>
<policy_rule name="R1 - Young"><policy_rule_script>'In.Age' &lt; 20</policy_rule_script><policy_rule_reason_code_name>R1</policy_rule_reason_code_name><evaluation_mode>true</evaluation_mode></policy_rule>
<policy_rule_set name="Rules"><category_sequence><category_sequence_element><decision_category_name>Decline</decision_category_name><next_true_element_name>Accept</next_true_element_name><next_false_element_name>Accept</next_false_element_name></category_sequence_element><category_sequence_element><decision_category_name>Accept</decision_category_name></category_sequence_element><first_element_name>Decline</first_element_name></category_sequence>
<decision_category_to_policy_rule_map><map_element><mapped_decision_category_name>Decline</mapped_decision_category_name><mapped_policy_rule_name>R1 - Young</mapped_policy_rule_name><mapped_element_priority>1</mapped_element_priority></map_element></decision_category_to_policy_rule_map></policy_rule_set>
<strategy_table name="Limits"><table><row num="0" name="High"><col name="Mult">5</col></row><row num="1" name="Low"><col name="Mult">2</col></row></table><execution_script><script>'Out.Multiplier' = '$.Mult.value'</script></execution_script></strategy_table>
<process_flow name="Checks" type="complex"><process_object name="d" type="process"><functional_process func_obj="Band" type="deriveddata"/></process_object>
  <process_object name="p" type="process"><functional_process func_obj="Rules" type="policyruleset"><mapping_entry><key>*Decision_Category</key><value>Out.Category</value></mapping_entry><mapping_entry><key>*Sorted_Reason_codes</key><value>Out.Codes</value></mapping_entry></functional_process></process_object></process_flow>
<process_flow name="Limit" type="complex"><process_object name="s" type="subpopsplit">
  <xconnector><process_object name="t" type="process"><functional_process func_obj="Limits" stategyTable_entry="High" type="strategytable"/></process_object><outcome name="True"/></xconnector>
  <xconnector><process_object name="f" type="process"><functional_process func_obj="Limits" stategyTable_entry="Low" type="strategytable"/></process_object><outcome name="False"/></xconnector>
  <functional_process func_obj="Employee" type="subpop"/></process_object></process_flow>
<widget name="Something else"/>
</component_lib></component></business_area></client_system_SDS></client_system>`;

test('strategy design import: model, report and the runtime', () => {
  assert.equal(IMPORTERS.find(i => i.detect(SX))?.key, 'strategy-xml');
  const { model, report } = buildModel(SX);
  assert.equal(model.callPath, 'In.Call');
  assert.deepEqual(model.functions['UF Band'].params, ['x']);
  assert.ok(report.some(r => r.source === 'widget' && r.status === 'unmapped'));
  const rt = createStrategyRuntime();
  const young = rt.run(model, { 'In.Age': 18, 'In.Type': 'EMP' }, { calls: [1, 2] }).state;
  assert.equal(young['Local.Band'], 'YOUNG'); assert.equal(young['Local.Count'], 3);
  assert.equal(young['Out.Category'], 'Decline'); assert.deepEqual(young['Out.Codes'], ['R1']);
  assert.equal(young['Out.Multiplier'], 5);
  const older = rt.run(model, { 'In.Age': 52, 'In.Type': 'SELF' }, { calls: [1, 2] }).state;
  assert.equal(older['Local.Band'], 'OLD'); assert.equal(older['Out.Category'], 'Accept'); assert.equal(older['Out.Multiplier'], 2);
});

test('strategy design import: the step script runs on its own (embedded runtime, field map)', async () => {
  const plan = strategyXml.parse(SX, { fieldMap: { inputs: [{ from: 'age', to: 'In.Age' }, { from: 'type', to: 'In.Type', values: { Employee: 'EMP' } }], outputs: [{ to: 'multiplier', from: 'Out.Multiplier' }, { to: 'codes', from: 'Out.Codes', join: ':' }] } });
  assert.equal(plan.topics[0].steps.length, 2);
  let ctx: any = { age: 18, type: 'Employee' };
  for (const s of plan.topics[0].steps) {
    const src = s.rules[0].definition.source;
    const out = await new Script(`(async function(){ ${src} })()`).runInContext(createContext({ input: ctx, Math, Date, JSON, Number, String, Array, Object, Boolean, Promise, isNaN }));
    ctx = { ...ctx, ...out };
  }
  assert.equal(ctx.multiplier, 5); assert.equal(ctx.codes, 'R1');
  assert.ok(plan.reference!.some(r => r.name === 'Limits'));
});

// one step of an imported strategy, run on its own
const stepOut = async (source: string, input: any) => JSON.parse(JSON.stringify(await new Script(`(async function(){ ${source} })()`).runInContext(createContext({ input, Math, Date, JSON, Number, String, Array, Object, Boolean, Promise, isNaN }))));
const changed = (...pairs: [string, string][]) => pairs.reduce((t, [a, b]) => { assert.ok(t.includes(a), a); return t.split(a).join(b); }, SX);

test('strategy design import: without a field map a step gives the values it set by their own names', async () => {
  const steps = strategyXml.parse(SX).topics[0].steps.map(s => s.rules[0].definition.source);
  for (const input of [{ 'In.Age': 18, 'In.Type': 'EMP' }, { In: { Age: 18, Type: 'EMP' } }]) {
    const { _state, ...one } = await stepOut(steps[0], input);
    assert.deepEqual(one, { 'Local.Band': 'YOUNG', 'Local.Count': 3, 'Out.Category': 'Decline', 'Out.Codes': ['R1'] });
    const { _state: later, ...two } = await stepOut(steps[1], { ...input, ...one, _state });
    assert.deepEqual(two, { 'Out.Multiplier': 5 }, 'only what this call set'); assert.equal(later['Local.Band'], 'YOUNG');
  }
});

test('strategy design import: an output called reasons stays a list, and several paths add up', async () => {
  const rt = createStrategyRuntime();
  assert.deepEqual(rt.mapOut({ outputs: [{ to: 'reasons', from: 'a' }, { to: 'reasons', from: 'b', values: { X: 'R9' } }, { to: 'reasons', from: 'c' }] }, { a: ['R1', 'R2'], b: 'R2:X' }), { reasons: ['R1', 'R2', 'R9'] });
  const plan = strategyXml.parse(SX, { fieldMap: { outputs: [{ to: 'reasons', from: 'Out.Codes' }] } });
  assert.deepEqual((await stepOut(plan.topics[0].steps[0].rules[0].definition.source, { 'In.Age': 18 })).reasons, ['R1']);
  assert.deepEqual(plan.words, [], 'reasons are no word of the project');
});

test('strategy design import: a reason leads where the category of its rule leads', () => {
  assert.deepEqual(strategyXml.parse(SX).reasons, [{ code: 'R1', text: 'R1 - Young', outcome: 'Decline' }]);
  assert.equal(strategyXml.parse(changed(['Decline', 'Refer'])).reasons![0].outcome, 'Refer');
  assert.equal(strategyXml.parse(SX, { fieldMap: { outputs: [{ to: 'setDecision', from: 'Out.Category', values: { Decline: 'Reject' } }] } }).reasons![0].outcome, 'Reject');
});

test('strategy runtime: a condition that starts with an equal sign and goes on is one comparison', () => {
  const { model } = buildModel(changed(["'In.Age' &lt; 20</policy_rule_script>", "'In.Type' = \"EMP\" AND 'In.Age' &lt; 20 // young staff</policy_rule_script>"], ["'In.Type' = \"EMP\"</script>", "'In.Type' = \"EMP\" OR 'In.Age' &gt; 60</script>"]));
  const run = (age: number, type: string) => createStrategyRuntime().run(model, { 'In.Age': age, 'In.Type': type }, { calls: [1, 2] }).state;
  assert.deepEqual(run(18, 'EMP')['Out.Codes'], ['R1']); assert.deepEqual(run(18, 'SELF')['Out.Codes'], []); assert.deepEqual(run(30, 'EMP')['Out.Codes'], []);
  assert.equal(run(65, 'SELF')['Out.Multiplier'], 5); assert.equal(run(30, 'SELF')['Out.Multiplier'], 2);
});

test('strategy runtime: every function and step it says it knows runs', () => {
  const rt = createStrategyRuntime(); const unknown = (model: any) => Object.keys(rt.run({ entry: 'F', ...model }, {}).unknown);
  for (const f of rt.functions) assert.deepEqual(unknown({ flows: { F: { body: [{ t: 'process', fp: { type: 'deriveddata', obj: 'D' } }] } }, derived: { D: `'r' = ${f}("1", 1, 1)` }, subpops: { 1: '' } }), [], f);
  for (const type of rt.steps) assert.ok(!unknown({ flows: { F: { body: [{ t: 'process', fp: { type } }] } } }).includes(`step ${type}`), type);
  assert.deepEqual(unknown({ flows: { F: { body: [{ t: 'process', fp: { type: 'optimise' } }] } } }), ['step optimise']);
});

test('strategy design import: the report says what does not run', () => {
  assert.deepEqual(buildModel(SX).report.filter(r => r.status !== 'mapped').map(r => r.source), ['widget'], 'all that runs is mapped');
  const { report } = buildModel(changed(["'Local.Count' = 0", "'Local.Count' = SQRT('In.Age')"], ["'In.Type' = \"EMP\"</script>", '</script>'], ['func_obj="Rules"', 'func_obj="Rules 2"'], ['stategyTable_entry="High"', 'stategyTable_entry="Highest"'], ['<process_flow name="Limit" type="complex">', '<process_flow name="Limit" type="complex"><process_object name="best" type="process"><functional_process type="optimise"/></process_object>']));
  const row = (source: string, kind: string) => report.find(r => r.source === source && r.kind === kind)!;
  assert.equal(row('Band', 'derived data').status, 'partial'); assert.match(row('Band', 'derived data').note!, /function SQRT is not known/);
  assert.equal(row('SQRT', 'user function').status, 'unmapped');
  assert.equal(row('Employee', 'sub-population').status, 'partial'); assert.match(row('Employee', 'sub-population').note!, /always false/);
  assert.match(row('Checks', 'process flow').note!, /policy rule set Rules 2 is not in the file/);
  assert.equal(row('Rules 2', 'policy rule set').status, 'unmapped'); assert.match(row('Rules 2', 'policy rule set').note!, /used by Checks/);
  assert.equal(row('Limit', 'process flow').status, 'partial'); assert.match(row('Limit', 'process flow').note!, /strategy table Limits has no row Highest/); assert.match(row('Limit', 'process flow').note!, /step "best" is not run: its type is optimise/);
  assert.equal(row('Rules', 'policy rule set').status, 'mapped');
  const map = strategyXml.parse(SX, { fieldMap: { inputs: [{ from: 'age', to: 'In.Age' }, { from: 'branch', to: 'In.Branch' }], outputs: [{ to: 'band', from: 'Local.Band' }] } }).report.filter(r => r.kind === 'field map');
  assert.deepEqual(map.map(r => [r.source, r.status]), [['In.Branch', 'unmapped']], 'a path that a script sets need not be in the dictionary');
});

test('strategy design import: what of a script is not read', () => {
  const gaps = (s: string, o = {}) => scriptGaps(s, { chars: { 'In.Age': { type: 1 } } }, () => false, o);
  assert.deepEqual(gaps("'a' = 'In.Age' * 2 // 100% sure\nIF 'a' > 5 THEN 'b' = NULL ENDIF"), []);
  assert.deepEqual(gaps("'a' = 'In.Age' % 2")[0], 'the sign % is not read');
  assert.ok(gaps("IF 'In.Age' > 5 THEN 'b' = 1").includes('IF and ENDIF do not pair up'));
  assert.ok(gaps("'a' = Limit").includes('Limit is not known'));
  assert.ok(gaps("'a' = '$.Rate.value'", { columns: ['Factor'] }).includes('the table has no column Rate'));
  assert.deepEqual(gaps("'In.Age' >= 20 AND 'x' <> \"A\"", { condition: true }), []);
});

test('compare by rule and by reason: the step that gave the answer has the difference', () => {
  const rules: RuleFact[] = [{ id: 'r1', name: 'Cut-off', type: 'DECISION_TABLE', definition: { hitPolicy: 'FIRST', rules: [{}, { reasons: ['R1'] }, { reasons: ['R2'] }] }, makes: ['grade'] }, { id: 'r2', name: 'Pricing', type: 'DECISION_TABLE', definition: { rules: [{}] }, makes: ['rate'] }];
  const t = tally(); const add = (trace: TraceStep[], out: any, expected: any) => t.add(trace, out, expected, Object.entries(expected).map(([field, want]) => { const got = out[field] ?? out[field.toLowerCase()]; return { field, got, want, ok: sameValue(field, got, want) }; }));
  // the second step gives the grade once more: it is still the answer of the first
  add([{ id: 'r1', name: 'Cut-off', lines: [2, 3], output: { grade: 'B', reasons: ['R1'] }, added: ['R1'] }, { id: 'r2', name: 'Pricing', lines: [1], output: { rate: 20, grade: 'B' } }], { grade: 'B', rate: 20, reasons: ['R1'], reason: 'R1', outcome: 'Decline' }, { Outcome: 'Decline', Reasons: 'R1', grade: 'B', rate: 22 });
  // a reason that did not come belongs to the rule that names it
  add([{ id: 'r1', name: 'Cut-off', lines: [1], output: { grade: 'A', _skipped: { 'function SQRT': 2 } } }, { id: 'r2', name: 'Pricing', error: 'no price' }], { grade: 'A', reasons: [], reason: null, outcome: 'Approve' }, { Outcome: 'Decline', Reasons: 'R2' });
  // approved by the old system, which gave no reason
  add([{ id: 'r1', name: 'Cut-off', lines: [2], output: { reasons: ['R1'] }, added: ['R1'] }], { reasons: ['R1'], reason: 'R1', outcome: 'Decline' }, { Outcome: 'Approve' });
  const { byRule, byReason, skipped } = t.done(rules);
  assert.deepEqual(byRule, [
    { ruleId: 'r1', name: 'Cut-off', kind: 'rule', cases: 3, checks: 6, pass: 3, failed: 0, lines: [{ line: 3, differences: 2 }, { line: 2, differences: 1 }] },
    { ruleId: 'r2', name: 'Pricing', kind: 'rule', cases: 1, checks: 1, pass: 0, failed: 1, lines: [{ line: 1, differences: 1 }] }]);
  assert.deepEqual(byReason, [{ code: 'R1', both: 1, onlyOld: 0, onlyNew: 1, rule: 'Cut-off' }, { code: 'R2', both: 0, onlyOld: 1, onlyNew: 0, rule: 'Cut-off' }]);
  assert.deepEqual(skipped, [{ what: 'function SQRT', cases: 1, times: 2 }]);
});

test('compare by rule: an answer no step gave is said to be none', () => {
  const t = tally(); t.add([{ id: 'r1', name: 'A', output: { limit: null } }], { limit: null, outcome: 'Approve' }, { limit: 5, Outcome: 'Approve' }, [{ field: 'limit', ok: false, got: null, want: 5 }, { field: 'Outcome', ok: true, got: 'Approve', want: 'Approve' }]);
  const { byRule, byReason } = t.done([]); assert.deepEqual(byRule.map(r => [r.ruleId, r.name, r.checks, r.pass]), [[null, 'No rule gives it', 1, 0], [null, 'No reason raised', 1, 1]]); assert.deepEqual(byReason, []);
});

// the files a person can try the import with: docs/samples
const sample = (name: string) => readFileSync(join(__dirname, '../../../../docs/samples', name));
test('the sample strategy: imported beside the products of a project and compared with its old results', async () => {
  reset(); const ann = person('ann', 'OWNER'), tenant: any = { id: 'ws1', role: 'OWNER' }; const projects = db('project').length;
  const made = await importFile({ projectId: 'p1', name: 'Unsecured loan', text: sample('unsecured-strategy.xml').toString('utf8'), fileName: 'unsecured-strategy.xml', fieldMap: JSON.parse(sample('unsecured-field-map.json').toString('utf8')) }, ann, tenant);
  assert.equal(made.projectId, 'p1'); assert.equal(db('project').length, projects, 'no project is made'); const id = made.topics[0].topicId;
  const report = db('topic').find(t => t.id === id).settings.migration.report as any[];
  assert.deepEqual(report.filter(r => r.status !== 'mapped').map(r => [r.source, r.status]), [['letter_template', 'unmapped']]);
  assert.deepEqual(db('reasonCode').filter(r => /^UL0/.test(r.code)).map(r => [r.code, r.outcome]), [...['UL01', 'UL02', 'UL03', 'UL04', 'UL05', 'UL06', 'UL07'].map(c => [c, 'Decline']), ['UL08', 'Refer']]);

  const res = await compare(id, { base64: sample('unsecured-old-results.csv').toString('base64'), fileName: 'unsecured-old-results.csv', keep: false }, ann);
  assert.deepEqual(res.rows.filter(r => r.error || r.diffs.length).map(r => [r.name, r.error, r.diffs.map((d: any) => [d.field, d.want])]), [
    ['Existing 04', null, [['approved_line', 290000]]], ['Existing 06', null, [['interest_rate', 22]]], ['New with a record 03', null, [['approved_line', 90000]]], ['New with a record 07', null, [['approved_line', 110000]]],
    ['Fast reject 05', null, [['Outcome', 'Decline'], ['Reasons', 'UL03']]], ['High debt ratio 04', null, [['Outcome', 'Approve']]]]);
  assert.deepEqual([res.cases, res.casesAllPass, res.checks, res.pass, res.left, res.kept], [48, 42, 166, 159, 0, false]);
  const differ = Object.fromEntries(res.byRule.filter(r => r.ruleId).map(r => [r.name, r.checks - r.pass]));
  assert.deepEqual(differ, { 'Price and line (imported)': 5, 'Fast reject (imported)': 2, 'Segment and score (imported)': 0 }); assert.equal(res.byRule.reduce((a, r) => a + r.checks, 0) >= res.checks, true);
  const reason = (c: string) => { const { both, onlyOld, onlyNew } = res.byReason.find(r => r.code === c)!; return [both, onlyOld, onlyNew]; };
  assert.deepEqual([reason('UL03'), reason('UL08'), reason('UL07')], [[2, 1, 0], [4, 0, 1], [4, 0, 0]]); assert.equal(res.byReason.find(r => r.code === 'UL03')!.rule, 'Fast reject (imported)');
  assert.deepEqual(res.skipped, []); assert.equal(db('testCase').length, 0, 'the cases are not kept');

  // found again by the project, and the import report stays beside the comparison
  const last: any = await lastCompare(id, ann); assert.deepEqual(last.byRule, JSON.parse(JSON.stringify(res.byRule)));
  const found = (await projectMigration('p1', ann)).topics.find(t => t.id === id)!; assert.equal(found.migration.file, 'unsecured-strategy.xml'); assert.equal(found.compare.cases, 48);
  const kept = await compare(id, { cases: [{ name: 'One', input: { age: 19 }, expected: { outcome: 'Decline' } }] }, ann); assert.equal(kept.kept, true); assert.equal(db('testCase').length, 1);
});

test('compare: the cases beyond the limit are counted, and the ones that differ are stored first', async () => {
  reset(); const ann = person('ann', 'OWNER'); db('topic').push({ id: 't9', projectId: 'p1', name: 'Empty', settings: { goal: 1 }, stages: [], deletedAt: null });
  const res = await compare('t9', { keep: false, cases: Array.from({ length: 2003 }, (_, i) => ({ name: `Case ${i + 1}`, input: {}, expected: { outcome: i === 1999 ? 'Decline' : 'Approve' } })) }, ann);
  assert.deepEqual([res.cases, res.left, res.casesAllPass], [2000, 3, 1999]);
  const { settings } = db('topic').find(t => t.id === 't9'); assert.equal(settings.goal, 1); assert.equal(settings.migrationCompare.rows.length, 500); assert.equal(settings.migrationCompare.rows[0].name, 'Case 2000');
});

test('compare: numbers, code lists and text', () => {
  assert.equal(sameValue('reasons', ['R1', 'R2'], 'R2:R1'), true); assert.equal(sameValue('reasons', ['Too young'], 'too old'), false); assert.equal(sameValue('Flags', ['Late'], 'Late'), true); assert.equal(sameValue('reasons', ['R1'], 'R1:R2'), false);

  assert.equal(sameValue('MCPReason', 'M004:M006', 'M006: M004'), true);
  assert.equal(sameValue('Line', 1000.004, '1000'), true);
  assert.equal(sameValue('Decision', 'approve', 'Approve'), true);
  assert.equal(sameValue('Decision', null, 'Approve'), false);
});

// run a template's steps the way a topic run does: tables (with reasons) and calculations in step order
function runTemplate(tpl: typeof TEMPLATES[number], input: any) {
  const catalogue: any = Object.assign(tpl.reasons.map(r => ({ code: r.code, text: r.text, outcome: r.outcome, priority: r.priority })), { noReason: { outcome: 'Approve' } });
  const ctx: any = { ...input }; const codes: string[] = [];
  for (const s of tpl.steps) for (const r of s.rules) {
    const o = r.type === 'FORMULA' ? runCalc(r.definition, ctx) : evaluateTable(r.definition, ctx, catalogue);
    for (const [k, v] of Object.entries(o || {})) { if (k === 'reasons') (v as string[]).forEach(c => codes.includes(c) || codes.push(c)); else if (!['reason', 'reasonText', 'outcome', 'decisionResult'].includes(k)) ctx[k] = v; }
  }
  const top = codes.map(c => catalogue.find((x: any) => x.code === c)).sort((a: any, b: any) => a.priority - b.priority)[0];
  return { ...ctx, reasons: codes, reason: top?.code ?? null, outcome: top ? top.outcome : 'Approve' };
}
for (const tpl of TEMPLATES.filter(t => t.ready)) {
  test(`template "${tpl.name}": every test case passes`, () => {
    for (const c of tpl.cases) {
      const got = runTemplate(tpl, c.input);
      for (const [k, want] of Object.entries(c.expected)) assert.equal(String(got[k]), String(want), `${c.name}: ${k}`);
    }
  });
}
test('templates: every built one has steps, reasons and cases', () => {
  for (const t of TEMPLATES.filter(x => x.ready)) { assert.ok(t.steps.length && t.reasons.length && t.cases.length >= 4, t.name); }
  assert.equal(TEMPLATES.filter(t => t.ready).length, 4);
});
