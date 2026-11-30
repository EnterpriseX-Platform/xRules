// Product page shown at "/" to signed-out visitors (and always at /welcome).
// Static: no data calls. No screenshots: every picture is drawn here with made-up neutral data.
import Link from 'next/link';

// Owner fills this in.
const DEMO_MAILTO = 'mailto:[YOUR CONTACT]?subject=xRules%20demo';

const ink = 'text-[#161616]';
const sub = 'text-[#525252]';
const btnPrimary = 'inline-flex items-center h-12 px-4 min-w-[160px] bg-[#0f62fe] text-white text-[14px] hover:bg-[#0353e9] hover:no-underline';
const btnGhost = 'inline-flex items-center h-12 px-4 min-w-[160px] border border-[#0f62fe] text-[#0f62fe] text-[14px] hover:bg-[#edf5ff] hover:no-underline';

const PROOF: [string, string][] = [
  ['Business teams change rules themselves', 'Rules and decision tables read as plain sentences. No code and no IT ticket for a threshold change.'],
  ['Every change is tried on real cases first', 'Test cases run with each draft and each field is matched against the expected result before anyone approves.'],
  ['Ask why any case got its result', 'Pick a case and see the data used, each step in order, the line that applied and the outcome.'],
];

const WHY: [string, string, string][] = [
  ['Rules people can read', 'Rules are written as plain sentences and decision tables in the words of the business.', 'Typical engines keep rules in code, proprietary rule languages or developer studios.'],
  ['Tested against expected results', 'Each rule and topic has test cases with expected outcomes; a run shows a per-field match, not just pass or fail.', 'Testing is often a separate tool or a script someone has to write.'],
  ['Impact before approval', 'The approval page lists what changed, which steps and callers use it, how many cases pass and what moved on real data.', 'Ripple effects are usually found after release.'],
  ['A trace for every case', 'Any case can be replayed: inputs, each step, which line applied, the outcome and the expected one.', 'Explanations often need log digging by IT.'],
  ['One library, many products', 'Rules are shared from one library and used as is, extended or owned per product; product settings hold the numbers that differ.', 'Each product commonly gets its own copy of the rules.'],
  ['Release control', 'Versioned releases, promotion between environments, roll back, and live parameters changed with approval but without a release.', 'Changing one number often means a full deployment.'],
  ['Built for developers too', 'REST APIs with OpenAPI documents, low-code decision flows, and a CI/CD script that keeps configuration in Git.', ''],
  ['Models as words in rules', 'Import PMML or train a model, then use its score as a word in any rule.', ''],
  ['Runs where you run', 'Deployed on your own Kubernetes, on premises or in a private cloud.', ''],
];

const FLOW: [string, string][] = [
  ['Edit', 'Change a rule as a draft'],
  ['Cases', 'Run test cases, match each field'],
  ['Impact', 'See what the change affects'],
  ['Approval', 'An approver reads the same page'],
  ['Release', 'Freeze rules and cases together'],
  ['Promote', 'QA, then UAT, then PROD'],
];

const PEGA: [string, string, string][] = [
  ['Decision Strategy canvas', 'A strategy is written as numbered steps: start with, keep, score, rank by, fund down the ranking until a ceiling. Each step can be tried on cases before release.', 'Available'],
  ['Next-best-action designer', 'Not built. The strategy steps above cover "who gets what, within a budget"; a question-by-question designer that writes those steps is planned.', 'Planned'],
  ['Prediction studio', 'Import PMML or train an ML model, see its health in one line, and use the score as a word in any rule. Adaptive (self-learning) models are not built.', 'Partly available'],
  ['Simulation', 'Backtest a decision flow on recent requests, run champion/challenger on a share of live traffic, and attach the "what changed" result to the approval request.', 'Available'],
];

const DEV: [string, string][] = [
  ['REST APIs and OpenAPI', 'Every published decision is an endpoint. Download its OpenAPI 3 document and generate a client.'],
  ['Low-code decision flows', 'Chain rules, models, connections and triggers in a flow without writing a service.'],
  ['CI/CD', 'A command-line script pulls a project into Git as YAML, validates it, runs every test case and promotes a release.'],
];

/* ---------- Drawn illustrations (fake data only) ---------- */

function RuleCard() {
  const rows: [string, string, string, boolean][] = [
    ['R01', 'Monthly income at least 40,000', 'Approve', true],
    ['R02', 'Monthly income 15,000 to 39,999', 'Refer', false],
    ['R03', 'Monthly income below 15,000', 'Decline', false],
  ];
  return (
    <div className="border border-[#e0e0e0] bg-white text-[13px]" aria-label="Example decision table with made-up data">
      <div className="h-10 px-4 flex items-center justify-between bg-[#f4f4f4] border-b border-[#e0e0e0]">
        <span className={ink}>Card A eligibility</span>
        <span className={sub}>Draft</span>
      </div>
      <table className="w-full border-collapse">
        <thead>
          <tr className="text-left text-[12px] text-[#525252]">
            <th className="px-4 h-8 font-semibold w-[52px]">Line</th>
            <th className="px-2 h-8 font-semibold">When</th>
            <th className="px-4 h-8 font-semibold w-[84px]">Then</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(([id, when, then, hit]) => (
            <tr key={id} className={`border-t border-[#e0e0e0] ${hit ? 'bg-[#edf5ff]' : ''}`}>
              <td className={`px-4 h-9 tabular-nums ${hit ? 'border-l-2 border-[#0f62fe]' : 'border-l-2 border-transparent'} ${ink}`}>{id}</td>
              <td className={`px-2 h-9 ${ink}`}>{when}</td>
              <td className={`px-4 h-9 ${ink}`}>{then}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="border-t border-[#e0e0e0] px-4 py-3">
        <div className={`text-[12px] font-semibold ${sub}`}>Why case 1 got Approve</div>
        <ol className={`mt-2 space-y-1 ${ink}`}>
          <li className="flex gap-3"><span className="tabular-nums text-[#6f6f6f] w-4">1</span>Monthly income = 52,000</li>
          <li className="flex gap-3"><span className="tabular-nums text-[#6f6f6f] w-4">2</span>Line R01 applied</li>
          <li className="flex gap-3"><span className="tabular-nums text-[#6f6f6f] w-4">3</span>Outcome Approve, expected Approve, match</li>
        </ol>
      </div>
      <div className="border-t border-[#e0e0e0] px-4 h-10 flex items-center justify-between">
        <span className={sub}>Test cases</span>
        <span className={`tabular-nums ${ink}`}>12 of 12 match</span>
      </div>
    </div>
  );
}

function ImpactCard() {
  const rows: [string, string][] = [
    ['Changed', 'R02 lower limit 15,000 to 18,000'],
    ['Used by', 'Card A, Card B, Personal loan'],
    ['Test cases', '30 of 31 match, 1 to review'],
    ['Cases that move', '4 of 200 go from Refer to Decline'],
    ['Decides', 'Approver group: Credit policy'],
  ];
  return (
    <div className="border border-[#e0e0e0] bg-white text-[13px]" aria-label="Example approval page with made-up data">
      <div className="h-10 px-4 flex items-center bg-[#f4f4f4] border-b border-[#e0e0e0] text-[#161616]">Send for approval</div>
      <dl>
        {rows.map(([k, v]) => (
          <div key={k} className="grid grid-cols-[120px_1fr] border-t first:border-t-0 border-[#e0e0e0]">
            <dt className={`px-4 py-2 ${sub}`}>{k}</dt>
            <dd className={`ml-0 px-2 py-2 ${ink}`}>{v}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

/* ---------- Page ---------- */

export function Welcome() {
  return (
    <div className="min-h-screen bg-white" style={{ fontFamily: 'var(--font-plex)' }}>
      <header className="h-12 bg-[#161616] text-white">
        <div className="max-w-[1200px] mx-auto h-full px-4 md:px-8 flex items-center justify-between">
          <span className="text-[15px] font-semibold tracking-tight">xRules</span>
          <nav className="flex items-center h-full text-[14px]">
            <a href={DEMO_MAILTO} className="hidden sm:flex h-full items-center px-4 text-[#c6c6c6] hover:text-white hover:no-underline">Request a demo</a>
            <Link href="/login" className="flex h-full items-center px-4 bg-[#0f62fe] text-white hover:bg-[#0353e9] hover:no-underline">Sign in</Link>
          </nav>
        </div>
      </header>

      <main className="max-w-[1200px] mx-auto px-4 md:px-8">
        {/* Hero */}
        <section className="grid gap-10 lg:grid-cols-[1fr_440px] items-start py-10 md:py-16">
          <div>
            <h1 className={`text-[32px] md:text-[44px] leading-[1.15] font-light ${ink}`}>Decision rules your business team changes, proves and releases itself.</h1>
            <div className="mt-8 grid gap-px bg-[#e0e0e0] border border-[#e0e0e0] md:grid-cols-3">
              {PROOF.map(([t, d]) => (
                <div key={t} className="bg-white p-4">
                  <div className={`text-[16px] leading-6 ${ink}`}>{t}</div>
                  <div className={`mt-2 text-[14px] leading-5 ${sub}`}>{d}</div>
                </div>
              ))}
            </div>
            <div className="mt-8 flex flex-wrap gap-px">
              <a href={DEMO_MAILTO} className={btnPrimary}>Request a demo</a>
              <Link href="/login" className={btnGhost}>Sign in</Link>
            </div>
          </div>
          <RuleCard />
        </section>

        {/* Why teams switch */}
        <section className="py-10 border-t border-[#e0e0e0]">
          <h2 className={`text-[28px] leading-9 font-light ${ink}`}>Why teams switch</h2>
          <div className="mt-6 grid gap-10 lg:grid-cols-[1fr_380px] items-start">
            <dl>
              {WHY.map(([t, x, other]) => (
                <div key={t} className="grid gap-1 md:grid-cols-[220px_1fr] md:gap-6 py-4 border-t border-[#e0e0e0]">
                  <dt className={`text-[16px] leading-6 ${ink}`}>{t}</dt>
                  <dd className="ml-0">
                    <div className={`text-[15px] leading-6 ${ink}`}>{x}</div>
                    {other && <div className={`mt-1 text-[14px] leading-5 ${sub}`}>{other}</div>}
                  </dd>
                </div>
              ))}
            </dl>
            <div className="lg:sticky lg:top-6">
              <ImpactCard />
            </div>
          </div>
        </section>

        {/* How a change goes live */}
        <section className="py-10 border-t border-[#e0e0e0]">
          <h2 className={`text-[28px] leading-9 font-light ${ink}`}>How a change goes live</h2>
          <ol className="mt-6 grid gap-px bg-[#e0e0e0] border border-[#e0e0e0] grid-cols-2 md:grid-cols-3 lg:grid-cols-6">
            {FLOW.map(([t, d], i) => (
              <li key={t} className="bg-white p-4">
                <div className="text-[13px] tabular-nums text-[#0f62fe]">{String(i + 1).padStart(2, '0')}</div>
                <div className={`mt-1 text-[16px] ${ink}`}>{t}</div>
                <div className={`mt-1 text-[14px] leading-5 ${sub}`}>{d}</div>
              </li>
            ))}
          </ol>
          <p className={`mt-4 text-[15px] leading-6 ${ink}`}>Any release can be rolled back to an earlier one in one step.</p>
        </section>

        {/* Pega comparison */}
        <section className="py-10 border-t border-[#e0e0e0]">
          <h2 className={`text-[28px] leading-9 font-light ${ink}`}>Against the four Pega tools</h2>
          <div className="mt-6 border border-[#e0e0e0] overflow-x-auto">
            <table className="w-full min-w-[560px] border-collapse text-[14px]">
              <thead>
                <tr className="bg-[#f4f4f4] text-left text-[12px] font-semibold text-[#525252]">
                  <th className="px-4 h-10 w-[24%] font-semibold">Pega</th>
                  <th className="px-4 h-10 font-semibold">xRules</th>
                  <th className="px-4 h-10 w-[16%] font-semibold">Status</th>
                </tr>
              </thead>
              <tbody>
                {PEGA.map(([p, x, s]) => (
                  <tr key={p} className="border-t border-[#e0e0e0] align-top">
                    <td className={`px-4 py-3 ${ink}`}>{p}</td>
                    <td className={`px-4 py-3 leading-6 ${sub}`}>{x}</td>
                    <td className={`px-4 py-3 ${s === 'Planned' ? 'text-[#6f6f6f]' : ink}`}>{s}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        {/* Developers */}
        <section className="py-10 border-t border-[#e0e0e0]">
          <h2 className={`text-[28px] leading-9 font-light ${ink}`}>For developers</h2>
          <div className="mt-6 grid gap-10 lg:grid-cols-[1fr_440px] items-start">
            <dl>
              {DEV.map(([t, d]) => (
                <div key={t} className="py-4 border-t border-[#e0e0e0]">
                  <dt className={`text-[16px] ${ink}`}>{t}</dt>
                  <dd className={`mt-1 ml-0 text-[15px] leading-6 ${sub}`}>{d}</dd>
                </div>
              ))}
            </dl>
            <pre className="bg-[#161616] text-[#f4f4f4] text-[13px] leading-6 p-4 overflow-x-auto" style={{ fontFamily: 'var(--font-plex-mono, ui-monospace, monospace)' }}>{`# keep a project in Git
node scripts/xrules-ci.mjs pull card-a ./rules
node scripts/xrules-ci.mjs validate card-a ./rules
node scripts/xrules-ci.mjs push card-a ./rules
node scripts/xrules-ci.mjs test card-a --fail-on regressions
node scripts/xrules-ci.mjs promote <release> UAT`}</pre>
          </div>
        </section>

        {/* Closing */}
        <section className="py-12 border-t border-[#e0e0e0] flex flex-wrap items-center justify-between gap-6">
          <h2 className={`text-[24px] leading-8 font-light ${ink}`}>See it on your own decision.</h2>
          <div className="flex flex-wrap gap-px">
            <a href={DEMO_MAILTO} className={btnPrimary}>Request a demo</a>
            <Link href="/login" className={btnGhost}>Sign in</Link>
          </div>
        </section>
      </main>

      <footer className="border-t border-[#e0e0e0]">
        <div className={`max-w-[1200px] mx-auto px-4 md:px-8 py-6 text-[12px] ${sub}`}>Examples on this page use made-up data.</div>
      </footer>
    </div>
  );
}
