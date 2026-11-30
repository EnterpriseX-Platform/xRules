// Product page shown at "/" to signed-out visitors (and always at /welcome).
// Static: no data calls. Pictures are real QA screens from the "Loan test" and "ux check" projects.
import Link from 'next/link';

// Owner fills this in.
const DEMO_MAILTO = 'mailto:[YOUR CONTACT]?subject=xRules%20demo';

const ink = 'text-[#161616]';
const sub = 'text-[#525252]';

function Shot({ src, alt, caption }: { src: string; alt: string; caption: string }) {
  return (
    <figure className="m-0">
      <img src={src} alt={alt} width={800} height={500} loading="lazy" decoding="async" className="block w-full h-auto border border-[#c6c6c6] bg-white" />
      <figcaption className={`mt-2 text-[13px] leading-5 ${sub}`}>{caption}</figcaption>
    </figure>
  );
}

function Journey({ n, title, body, shot }: { n: string; title: string; body: string; shot: { src: string; alt: string; caption: string } }) {
  return (
    <div className="grid gap-6 md:grid-cols-[minmax(0,5fr)_minmax(0,7fr)] items-start py-10 border-t border-[#e0e0e0]">
      <div>
        <div className={`text-[13px] tabular-nums ${sub}`}>{n}</div>
        <h3 className={`mt-1 text-[22px] leading-7 font-normal ${ink}`}>{title}</h3>
        <p className={`mt-3 text-[15px] leading-6 ${sub}`}>{body}</p>
      </div>
      <Shot {...shot} />
    </div>
  );
}

const PEGA: [string, string, string][] = [
  ['Decision Strategy canvas', 'A strategy is written as numbered steps: start with, keep, score, rank by, fund down the ranking until a ceiling. Each step can be tried on real cases before release.', 'On QA'],
  ['Next-best-action designer', 'Not built. The strategy steps above cover "who gets what, within a budget"; a question-by-question designer that writes those steps is planned.', 'Planned'],
  ['Prediction studio', 'Import PMML or train an ML model, see its health in one line, and use the score as a word in any rule. Adaptive (self-learning) models are not built.', 'Partly on QA'],
  ['Simulation', 'Backtest a decision flow on recent requests, run champion/challenger on a share of live traffic, and attach the "what changed" result to the approval request.', 'On QA'],
];

const MORE: [string, string][] = [
  ['Testing', 'Test cases with expected outcomes on every rule and topic, test suites, test runs and bulk runs.'],
  ['Release and governance', 'Versioned releases, promote between environments, roll back, export and import, live parameters changed without a release, audit log.'],
  ['For developers', 'REST APIs with OpenAPI documents, low-code decision flows, connections, triggers, and CI/CD through the release API.'],
  ['Models and monitor', 'PMML and ML models used inside rules; execution monitor and history of every call.'],
];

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
        <section className="grid gap-8 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)] items-center py-10 md:py-16">
          <div>
            <h1 className={`text-[32px] md:text-[42px] leading-[1.15] font-light ${ink}`}>Credit and policy decisions your business team can change, test and release.</h1>
            <p className={`mt-5 text-[16px] leading-6 ${sub}`}>
              xRules is a decision platform. Business teams write the rules for a product themselves, try a change on real cases, and send it for approval with its impact attached. Developers call the same decisions through REST APIs and low-code flows.
            </p>
            <div className="mt-8 flex flex-wrap gap-px">
              <Link href="/login" className="inline-flex items-center h-12 px-4 min-w-[160px] bg-[#0f62fe] text-white text-[14px] hover:bg-[#0353e9] hover:no-underline">Sign in</Link>
              <a href={DEMO_MAILTO} className="inline-flex items-center h-12 px-4 min-w-[160px] border border-[#0f62fe] text-[#0f62fe] text-[14px] hover:bg-[#edf5ff] hover:no-underline">Request a demo</a>
            </div>
          </div>
          <figure className="m-0">
            <img src="/welcome/topic.webp" alt="A topic in xRules: data coming in, three decision steps, and the results going out" width={800} height={500} fetchPriority="high" className="block w-full h-auto border border-[#c6c6c6]" />
            <figcaption className={`mt-2 text-[13px] leading-5 ${sub}`}>A topic on QA: what comes in, who qualifies, how much, which one, and what goes out.</figcaption>
          </figure>
        </section>

        <section className="pb-6">
          <h2 className={`text-[28px] leading-9 font-light ${ink}`}>What a business user does in it</h2>
          <Journey n="01" title="Set up a product decision step by step"
            body="Bring in data, then reasons and outcomes, then the steps of the decision, the rules in each step, test cases, and finally approval. Each stage shows when it is done."
            shot={{ src: '/welcome/strategy.webp', alt: 'Budget allocation strategy written as five numbered steps', caption: 'A budget strategy as five plain steps: start with, keep, score, rank by, fund until the ceiling.' }} />
          <Journey n="02" title="Change a rule and see what it affects before approval"
            body="The approval page lists what you changed, which steps use it, which systems call it, how many test cases pass, and what was tried on real data. The approver reads the same page."
            shot={{ src: '/welcome/approval.webp', alt: 'Approval page listing changes, affected steps, checks and who decides', caption: 'Before sending: changed, affected, checked, not changed, and who decides.' }} />
          <Journey n="03" title="Ask why a case got its result"
            body="Pick a case or paste application data. xRules shows the data it used, every step in order, which line applied, and whether the outcome matches the expected one."
            shot={{ src: '/welcome/why.webp', alt: 'Why this result trace for a single case', caption: 'Case C1: data used, step by step, outcome and the expected outcome.' }} />
          <Journey n="04" title="Compare and share rules across products"
            body="One screen lines up the rules of several products. A rule from the library can be used as is, extended, or owned per product, and product settings keep the numbers that differ."
            shot={{ src: '/welcome/compare.webp', alt: 'Compare products and product settings across three card products', caption: 'Three products side by side; max DSR set per product in one table.' }} />
          <Journey n="05" title="Release, promote and roll back"
            body="A release freezes topics, rules and test cases together. Promote it between environments, export it, or roll back to an earlier one."
            shot={{ src: '/welcome/releases.webp', alt: 'Releases list with promote, export and roll back', caption: 'Releases with their contents; promote, export and roll back from one place.' }} />
        </section>

        <section className="py-10 border-t border-[#e0e0e0]">
          <h2 className={`text-[28px] leading-9 font-light ${ink}`}>Against the four Pega tools</h2>
          <p className={`mt-3 max-w-[720px] text-[15px] leading-6 ${sub}`}>In Pega these are separate studios. In xRules they are parts of one topic. This is what exists today.</p>
          <div className="mt-6 border border-[#e0e0e0] overflow-x-auto">
            <table className="w-full min-w-[560px] border-collapse text-[14px]">
              <thead>
                <tr className="bg-[#f4f4f4] text-left text-[12px] font-semibold text-[#525252]">
                  <th className="px-4 h-10 w-[24%] font-semibold">Pega</th>
                  <th className="px-4 h-10 font-semibold">xRules</th>
                  <th className="px-4 h-10 w-[14%] font-semibold">Status</th>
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

        <section className="py-10 border-t border-[#e0e0e0] grid gap-10 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]">
          <div>
            <h2 className={`text-[28px] leading-9 font-light ${ink}`}>Also in the box</h2>
            <dl className="mt-4">
              {MORE.map(([t, d]) => (
                <div key={t} className="py-4 border-t border-[#e0e0e0]">
                  <dt className={`text-[15px] ${ink}`}>{t}</dt>
                  <dd className={`mt-1 ml-0 text-[14px] leading-6 ${sub}`}>{d}</dd>
                </div>
              ))}
            </dl>
          </div>
          <Shot src="/welcome/models.webp" alt="Models list with model health" caption="Models: type, status and health in one line." />
        </section>

        <section className="py-12 border-t border-[#e0e0e0] flex flex-wrap items-center justify-between gap-6">
          <h2 className={`text-[24px] leading-8 font-light ${ink}`}>See it on your own decision.</h2>
          <div className="flex flex-wrap gap-px">
            <a href={DEMO_MAILTO} className="inline-flex items-center h-12 px-4 min-w-[160px] bg-[#0f62fe] text-white text-[14px] hover:bg-[#0353e9] hover:no-underline">Request a demo</a>
            <Link href="/login" className="inline-flex items-center h-12 px-4 min-w-[160px] border border-[#0f62fe] text-[#0f62fe] text-[14px] hover:bg-[#edf5ff] hover:no-underline">Sign in</Link>
          </div>
        </section>
      </main>

      <footer className="border-t border-[#e0e0e0]">
        <div className={`max-w-[1200px] mx-auto px-4 md:px-8 py-6 text-[12px] ${sub}`}>Screens shown are from the xRules QA environment with test data.</div>
      </footer>
    </div>
  );
}
