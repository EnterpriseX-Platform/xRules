// Importers registered with their format assumptions but not built yet. Each recognises its files so the import screen
// can say which importer a file needs; building one means writing parse() to return an ImportPlan (see types.ts) —
// nothing else in xRules changes.
import type { Importer, ImportPlan } from './types.js';

const notYet = (name: string) => (): ImportPlan => { throw new Error(`${name} importer is planned but not built yet`); };

export const blaze: Importer = {
  key: 'blaze', name: 'Blaze Advisor export (SRL / XML)', formats: ['.srl', '.xml', '.zip'], ready: false,
  detect: (text: string, file?: string) => /\.srl$/i.test(file || '') || /<(NdProject|NdRuleset|NdDecisionTable)\b/.test(text.slice(0, 4000)) || /^\s*(ruleset|rule)\s+\w+\s*(\(|is\b)/m.test(text.slice(0, 4000)),
  assumptions: [
    'SRL text: one ruleset per file section; rules written as "rule <name> is if <condition> then <actions>." with SRL operators (is, is not, is greater than, …).',
    'Rulesets become rule lines in a step; decision tables (NdDecisionTable XML) become decision tables, condition cells as ranges/lists.',
    'Ruleflows (NdRuleflow) give the step order; tasks calling rulesets map to steps, decision nodes to the choice of product.',
    'Business object model classes (NdBomClass) give the data fields; nested objects keep their dotted paths.',
    'Not planned: Java/SRL functions with side effects, pattern-matching (Rete) rules over collections — listed as unmapped.',
  ],
  parse: notYet('Blaze Advisor'),
};

export const pega: Importer = {
  key: 'pega', name: 'Pega decision rules export (decision tables, trees, when rules)', formats: ['.xml', '.zip', '.csv'], ready: false,
  detect: (text: string) => /<pagedata>|Rule-Declare-DecisionTable|Rule-Declare-DecisionTree|Rule-Obj-When|pxObjClass/i.test(text.slice(0, 8000)),
  assumptions: [
    'An exported rule archive or XML with Rule-Declare-DecisionTable, Rule-Declare-DecisionTree, Rule-Obj-When and Rule-Decision-Scorecard instances (pxObjClass).',
    'Decision table: pyColumns are the inputs (property references .Prop), pyRows the conditions, pyReturn the result; "Evaluate all rows" maps to COLLECT, else FIRST.',
    'Decision tree: nested if/otherwise branches flatten to an ordered decision table.',
    'When rules: boolean conditions become rule lines; scorecards become scorecard rules with their cut-offs.',
    'Strategies (Next-Best-Action canvases), data pages and activities are out of scope and reported as unmapped.',
  ],
  parse: notYet('Pega'),
};
