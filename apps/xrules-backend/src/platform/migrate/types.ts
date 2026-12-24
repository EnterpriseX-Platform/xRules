// Shared shapes for importers. An importer reads one export file and returns an ImportPlan; apply.ts turns a plan into
// a project's topics, rules, words and reasons. Importers never touch the database themselves.
export type MapRow = { source: string; kind: string; target: string; status: 'mapped' | 'partial' | 'unmapped'; note?: string };
export type PlanRule = { name: string; type: 'DECISION_TABLE' | 'FORMULA' | 'SCRIPT' | 'SCORECARD'; definition: any; imported?: any };
export type ImportPlan = {
  importer: string;
  name: string;
  topics: { name: string; goal?: string; steps: { name: string; rules: PlanRule[] }[] }[];
  /** decision tables kept beside the steps for reading (they do not run in the topic) */
  reference?: PlanRule[];
  words?: { term: string; path: string; type: string }[];
  reasons?: { code: string; text: string; outcome?: string }[];
  report: MapRow[];
  model?: any;
  /** what was made of each table, for a file whose columns have to be told apart (excel.ts) */
  tables?: any[];
  /** the names of the other system a field map can pair with the words of a project */
  fields?: { path: string; type: 'number' | 'text' }[];
  /** test cases found in the file */
  cases?: { name: string; input: any; expected: Record<string, any> }[];
};
export interface Importer {
  key: string;
  name: string;
  formats: string[];
  /** true when this importer recognises the file */
  detect(text: string, fileName?: string): boolean;
  /** what the importer expects of the file, shown on the import screen and in docs/migration-importers.md */
  assumptions: string[];
  /** false while an importer is registered but not built yet */
  ready?: boolean;
  parse(text: string, opts?: { name?: string; fieldMap?: any }): ImportPlan;
}
