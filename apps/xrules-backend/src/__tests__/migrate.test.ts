// npx tsx --test src/__tests__/migrate.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseXml, all } from '../platform/migrate/xml.js';
import { dmn, exportDmn, unaryToCell, feelToFormula } from '../platform/migrate/dmn.js';
import { strategyXml, buildModel } from '../platform/migrate/strategy-xml.js';
import { createStrategyRuntime } from '../platform/migrate/strategy-runtime.js';
import { TEMPLATES } from '../platform/migrate/gallery.js';
import { IMPORTERS, sameValue } from '../platform/migrate/index.js';
import { runCalc } from '../services/execute.service.js';
import { evaluateTable } from '../services/table-eval.js';
import { Script, createContext } from 'node:vm';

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

test('compare: numbers, code lists and text', () => {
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
