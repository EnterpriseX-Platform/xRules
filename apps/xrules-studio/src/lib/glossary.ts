// One name per concept on screen (docs/ui-foundation.md#glossary). URLs keep their old words.
export const TERMS = {
  test: 'Test',              // not Try / Try once / Run once
  testCase: 'Test case',
  runTests: 'Run tests',
  simulation: 'Simulation',  // many historical cases, compares outcomes; not "what-if" / "replay"
  submit: 'Submit for approval',
  approve: 'Approve',
  release: 'Release',        // the bundle that goes live; "Publish" means the same on screen
  goLive: 'Go live',
  live: 'Live',
  draft: 'Draft',
  product: 'Product',        // a topic in the API; shown as Product
  decisionFlow: 'Decision flow',
  scorecard: 'Scorecard',
  liveSetting: 'Live setting',
} as const;
