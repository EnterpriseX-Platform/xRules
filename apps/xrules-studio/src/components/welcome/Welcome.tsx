'use client';
// Product page shown at "/" to signed-out visitors (and always at /welcome).
// The landing is the demo: a working rule playground on made-up data.
// Static: no data calls. No screenshots or images: every visual is drawn here from fake data.
import Link from 'next/link';
import { useEffect, useMemo, useState } from 'react';

// Owner fills this in.
const DEMO_MAILTO = 'mailto:[YOUR CONTACT]?subject=xRules%20demo';

type Row = { min: number; mul: number };
const BANDS = [
  { band: '< 30,000', lo: 0, hi: 30000 },
  { band: '30,000 – 59,999', lo: 30000, hi: 60000 },
  { band: '≥ 60,000', lo: 60000, hi: 1e12 },
];
const BASE: Row[] = [{ min: 700, mul: 1.5 }, { min: 660, mul: 2 }, { min: 620, mul: 3 }];
// Made-up applicants: [monthly income, score]
const AP: [number, number][] = [
  [18000, 712], [24000, 688], [27500, 731], [29000, 695], [33000, 664], [35000, 652], [38000, 701], [41000, 659],
  [44000, 676], [47000, 640], [52000, 668], [55000, 655], [58000, 690], [61000, 628], [64000, 615], [70000, 640],
  [76000, 602], [82000, 660], [95000, 611], [120000, 590],
];
const STAGES = ['QA', 'UAT', 'PROD'];
const fmt = (n: number) => n.toLocaleString('en-US');
const copyT = (t: Row[]) => t.map((r) => ({ min: r.min, mul: r.mul }));

function decide(t: Row[], inc: number, sc: number) {
  let b = 0;
  for (let i = 0; i < 3; i++) if (inc >= BANDS[i].lo && inc < BANDS[i].hi) b = i;
  const ok = sc >= t[b].min;
  return { b, ok, limit: ok ? Math.round(inc * t[b].mul) : 0, reason: ok ? 'A01' : 'D10' };
}

const CSS = `
.xrl{container-type:inline-size;font-family:'Inter Tight',system-ui,sans-serif;color:#0E1422;background:#F6F4EF;-webkit-font-smoothing:antialiased;overflow-x:hidden}
.xrl a{color:#9DBBFF}.xrl a:hover{color:#C9D8FF}
.xrl .w{max-width:1216px;margin:0 auto;padding:0 48px;box-sizing:border-box}
.xrl .mono{font-family:'JetBrains Mono',ui-monospace,monospace;font-feature-settings:"zero" 1}
.xrl .serif{font-family:'Instrument Serif',serif;font-style:italic;font-weight:400;letter-spacing:0}
.xrl .cap{font-size:11px;letter-spacing:.12em;text-transform:uppercase;font-weight:600}
.xrl .dark{background:#0A1020;color:#E8ECF5}
.xrl .h1{margin:0;font-size:80px;line-height:80px;letter-spacing:-.035em;font-weight:600}
.xrl .h2{margin:0;font-size:56px;line-height:56px;letter-spacing:-.03em;font-weight:600}
.xrl .lede{font-size:19px;line-height:28px;color:#A9B3C7;max-width:560px;margin:24px 0 0}
.xrl .panel{background:#111A2E;border:1px solid #23304D;border-radius:10px;box-shadow:0 1px 0 rgba(255,255,255,.06) inset,0 1px 2px rgba(0,0,0,.4),0 12px 32px -8px rgba(0,0,0,.55),0 40px 80px -24px rgba(0,0,0,.6)}
.xrl .ph{display:flex;justify-content:space-between;align-items:center;gap:12px;min-height:48px;padding:0 20px;border-bottom:1px solid #23304D;font-size:13px;color:#A9B3C7;flex-wrap:wrap}
.xrl .play{display:grid;grid-template-columns:minmax(0,1.15fr) minmax(0,1fr);gap:24px;margin-top:56px}
.xrl table.rt{width:100%;border-collapse:collapse;font-size:14px}
.xrl table.rt th{font-weight:500;text-align:left;color:#7F8BA6;font-size:11px;letter-spacing:.1em;text-transform:uppercase;padding:12px 20px;border-bottom:1px solid #23304D}
.xrl table.rt td{padding:0 20px;height:56px;border-bottom:1px solid #1B2640}
.xrl .cell{display:inline-flex;align-items:center;gap:4px;border:1px solid #2A3756;border-radius:6px;height:36px;padding:0 4px 0 12px;background:#0C1426}
.xrl .cell.ed{border-color:#E8B04B;background:#211B0D}
.xrl .st{width:28px;height:28px;border:0;border-radius:4px;background:transparent;color:#A9B3C7;font:500 16px/1 'JetBrains Mono',monospace;cursor:pointer}
.xrl .st:hover{background:#23304D;color:#fff}
.xrl .grid20{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:1px;background:#1B2640}
.xrl .ap{all:unset;box-sizing:border-box;cursor:pointer;background:#111A2E;padding:10px 12px;display:flex;flex-direction:column;gap:2px;transition:background .35s ease,color .35s ease}
.xrl .ap:hover{background:#17223A}
.xrl .ap.yes .dc{color:#E8ECF5}.xrl .ap.no .dc{color:#5E6A84}
.xrl .ap.flip{background:#2A2210}
.xrl .ap.sel{outline:1px solid #9DBBFF;outline-offset:-1px}
.xrl .dc{font-weight:600;font-size:13px;transition:color .35s ease}
.xrl .btn{all:unset;box-sizing:border-box;cursor:pointer;height:44px;padding:0 20px;border-radius:8px;display:inline-flex;align-items:center;font-weight:600;font-size:14px}
.xrl .btn.pri{background:#E8ECF5;color:#0A1020}.xrl .btn.pri:hover{background:#fff;color:#0A1020}
.xrl .btn.ghost{border:1px solid #2A3756;color:#E8ECF5}.xrl .btn.ghost:hover{border-color:#9DBBFF;color:#E8ECF5}
.xrl .tl{list-style:none;margin:0;padding:0}
.xrl .tl li{display:grid;grid-template-columns:24px minmax(0,1fr);gap:12px;padding:0 0 16px;position:relative}
.xrl .tl li:before{content:"";position:absolute;left:5px;top:16px;bottom:0;width:1px;background:#2A3756}
.xrl .tl li:last-child:before{display:none}
.xrl .dot{width:11px;height:11px;border-radius:50%;border:1px solid #9DBBFF;margin-top:4px;background:#0A1020}
.xrl .sec{padding:128px 0;border-top:1px solid #DCD8CE}
.xrl .chap{display:grid;grid-template-columns:minmax(0,5fr) minmax(0,7fr);gap:64px;align-items:start}
.xrl .num{font-size:13px;color:#6B6F7A}
.xrl .paperpanel{background:#fff;border:1px solid #DCD8CE;border-radius:10px;box-shadow:0 1px 2px rgba(14,20,34,.06),0 16px 40px -16px rgba(14,20,34,.18)}
.xrl .row{display:grid;align-items:center;gap:8px;border-bottom:1px solid #ECE9E1;min-height:48px;padding:0 20px;font-size:14px}
.xrl pre.code{margin:0;background:#0A1020;color:#D5DCEA;border-radius:10px;padding:24px;font:13px/22px 'JetBrains Mono',monospace;overflow-x:auto;border:1px solid #23304D;white-space:pre}
.xrl .lane{perspective:1600px;margin-top:40px}
.xrl .lanein{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:24px;transform:rotateX(38deg) rotateZ(-6deg);transform-style:preserve-3d}
.xrl .slab{border:1px solid #2A3756;border-radius:10px;background:#0E1629;padding:20px;min-height:136px;transition:transform .5s cubic-bezier(.2,.7,.2,1),box-shadow .5s,border-color .5s}
.xrl .slab.on{transform:translateZ(36px);border-color:#9DBBFF;box-shadow:0 0 0 1px rgba(157,187,255,.25),0 30px 60px -20px rgba(0,0,0,.8)}
.xrl .idx{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:0 40px}
.xrl .idx h3{margin:0 0 8px;font-size:13px;letter-spacing:.12em;text-transform:uppercase;font-weight:600;padding:16px 0;border-bottom:1px solid #0E1422}
.xrl .idx li{list-style:none;padding:11px 0;border-bottom:1px solid #DCD8CE;font-size:15px;line-height:22px}
.xrl .idx ul{margin:0;padding:0}
.xrl .inds{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));border-top:1px solid #0E1422}
.xrl .inds div{padding:24px 24px 24px 0;font-size:40px;line-height:44px;letter-spacing:-.03em;font-weight:500}
.xrl .two{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr)}
.xrl .three{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:32px}
@container (max-width:760px){
.xrl .w{padding:0 16px}.xrl .h1{font-size:44px;line-height:46px}.xrl .h2{font-size:36px;line-height:38px}
.xrl .play,.xrl .chap,.xrl .two,.xrl .three{grid-template-columns:minmax(0,1fr)}
.xrl .chap{gap:32px}
.xrl .two>div:first-child{border-right:0 !important;border-bottom:1px solid #23304D}
.xrl .grid20{grid-template-columns:repeat(2,minmax(0,1fr))}
.xrl .idx,.xrl .inds{grid-template-columns:minmax(0,1fr)}
.xrl .inds div{font-size:30px;line-height:36px;padding:16px 0;border-bottom:1px solid #DCD8CE}
.xrl .lanein{grid-template-columns:minmax(0,1fr);transform:none}.xrl .slab.on{transform:none}
.xrl .sec{padding:80px 0}.xrl .navl{display:none !important}
.xrl table.rt td,.xrl table.rt th{padding-left:8px;padding-right:8px}
.xrl .cell{padding-left:6px;gap:0}.xrl .st{width:22px}
.xrl .row{padding:0 12px;font-size:13px}
.xrl .livep{grid-template-columns:minmax(0,1fr) !important;padding-top:10px !important;padding-bottom:10px !important;gap:2px}
}
`;

const INDEX: [string, string[]][] = [
  ['Write', ['Plain-language rules', 'Decision tables and lookups', 'Multi-step decisions on one map: policy, income, affordability, score, line, final', 'Reason codes and outcomes', 'Lists and nested data: any, every, count', 'Value sets', 'Models as data in rules, with model health']],
  ['Prove', ['Test cases, field by field', 'Impact before approval', 'Why this result, step by step', 'Simulation and what-if', 'Champion and challenger', 'Backtest on history', 'Decision date, reproducible runs']],
  ['Release', ['Draft kept apart from production', 'Versions, compare, roll back', 'Approvals and audit trail', 'QA, UAT, PROD promotion', 'Live settings with approval', 'Shared library, per-product settings', 'Roles: business, developer, approver']],
  ['Run', ['OpenAPI 3 for every decision', 'Low-code decision flows', 'Export and import config bundles', 'CI/CD: validate, test, promote', 'Monitor traffic, decisions, data health', 'Alerts', 'On-premises or private cloud, on Kubernetes']],
];

const P = { fontSize: 17, lineHeight: '28px', color: '#4A4F5C', margin: '24px 0 0', maxWidth: 420 } as const;

const FONTS = 'https://fonts.googleapis.com/css2?family=Inter+Tight:wght@400;500;600;700&family=Instrument+Serif:ital@0;1&family=JetBrains+Mono:wght@400;500&display=swap';
export function Welcome() {
  const [t, setTable] = useState<Row[]>(() => copyT(BASE));
  const [sel, setSel] = useState(7);
  const [approvalOpen, setApprovalOpen] = useState(false);
  const [approved, setApproved] = useState(false);
  const [stage, setStage] = useState(-1);
  const [rolled, setRolled] = useState(false);

  const setT = (i: number, k: keyof Row, d: number) => {
    const n = copyT(t);
    n[i][k] = Math.round((n[i][k] + d) * 10) / 10;
    if (k === 'mul' && n[i][k] < 0.5) n[i][k] = 0.5;
    setTable(n);
    setApproved(false);
    setStage(-1);
    setRolled(false);
  };
  const reset = () => { setTable(copyT(BASE)); setApprovalOpen(false); setApproved(false); setStage(-1); setRolled(false); };

  const v = useMemo(() => {
    let base = 0, now = 0;
    const moved: string[] = [];
    const apps = AP.map(([income, score], i) => {
      const b0 = decide(BASE, income, score), d = decide(t, income, score);
      if (b0.ok) base++;
      if (d.ok) now++;
      const id = 'A-' + (i < 9 ? '0' : '') + (i + 1);
      if (b0.ok !== d.ok || b0.limit !== d.limit)
        moved.push(id + '  ' + (b0.ok ? 'approve ' + fmt(b0.limit) : 'decline') + '  →  ' + (d.ok ? 'approve ' + fmt(d.limit) : 'decline'));
      return { id, score, income, word: d.ok ? 'Approve' : 'Decline', limit: d.ok ? fmt(d.limit) : '—', limitRaw: d.limit, reason: d.reason, b: d.b, ok: d.ok, flip: b0.ok !== d.ok };
    });
    const edits: string[] = [];
    t.forEach((x, i) => {
      if (x.min !== BASE[i].min) edits.push(BANDS[i].band + '  min score  ' + BASE[i].min + ' → ' + x.min);
      if (x.mul !== BASE[i].mul) edits.push(BANDS[i].band + '  multiplier  ' + BASE[i].mul.toFixed(1) + ' → ' + x.mul.toFixed(1));
    });
    const tests = [0, 4, 7, 13, 17].map((i) => {
      const [inc, sc] = AP[i], e = decide(BASE, inc, sc), g = apps[i];
      const c = (x: string, y: string) => (x === y ? '#6B6F7A' : '#9A5B00');
      const dE = e.ok ? 'approve' : 'decline', dG = g.ok ? 'approve' : 'decline', lE = e.ok ? fmt(e.limit) : '—';
      return {
        id: g.id,
        dExp: dE, dGot: dE === dG ? 'match' : dG, dCol: c(dE, dG),
        lExp: lE, lGot: lE === g.limit ? 'match' : g.limit, lCol: c(lE, g.limit),
        rExp: e.reason, rGot: e.reason === g.reason ? 'match' : g.reason, rCol: c(e.reason, g.reason),
      };
    });
    const fails = tests.filter((x) => x.dGot !== 'match' || x.lGot !== 'match').length;
    const yaml = 'rule: card-a-credit-limit\nrelease: 8   # draft\ninputs: [income, score]\ntable:\n' +
      t.map((x, i) => '  - band: "' + BANDS[i].band + '"\n    minScore: ' + x.min + '\n    multiplier: ' + x.mul.toFixed(1)).join('\n') +
      '\nreasons: { A01: approved, D10: score below band minimum }';
    return { apps, base, now, moved, edits, tests, fails, yaml };
  }, [t]);

  const a = v.apps[sel];
  const r = t[a.b];
  const trace = [
    { k: 'income', v: fmt(a.income) + '  →  band ' + BANDS[a.b].band },
    { k: 'score ', v: a.score + (a.ok ? ' ≥ ' : ' < ') + r.min + '  →  ' + (a.ok ? 'pass' : 'below band minimum') },
    { k: 'limit ', v: a.ok ? fmt(a.income) + ' × ' + r.mul.toFixed(1) + ' = ' + fmt(a.limitRaw) : 'not set' },
    { k: 'result', v: a.word + ' · reason ' + a.reason + ' · release 8 draft' },
  ];
  const changed = v.moved.length;
  const laneNote = stage < 0 ? (approved ? 'approved' : 'draft · needs approval') : 'release 8 in ' + STAGES[stage];
  const promoteLabel = stage < 0 ? 'Promote to QA' : stage < 2 ? 'Promote to ' + STAGES[stage + 1] : 'In production';
  const approve = () => { setApproved(true); setApprovalOpen(false); setStage(0); setRolled(false); };
  const promote = () => { if (!approved) { setApprovalOpen(true); return; } setStage(Math.min(2, stage + 1)); setRolled(false); };
  const rollback = () => { if (stage === 2) { setRolled(true); setStage(1); } else if (stage >= 0) setStage(stage - 1); };
  const mid = t[1].min;

  const cell = (i: number, k: keyof Row, label: string) => {
    const val = t[i][k];
    const step = k === 'min' ? 5 : 0.5;
    return (
      <span className={val !== BASE[i][k] ? 'cell ed' : 'cell'}>
        <span className="mono" style={{ minWidth: 36 }}>{k === 'mul' ? val.toFixed(1) : val}</span>
        <button type="button" className="st" aria-label={'Lower ' + label} onClick={() => setT(i, k, -step)}>−</button>
        <button type="button" className="st" aria-label={'Raise ' + label} onClick={() => setT(i, k, step)}>+</button>
      </span>
    );
  };

  const caseGrid = { gridTemplateColumns: '64px repeat(3,minmax(0,1fr))' };
  const shareGrid = { gridTemplateColumns: 'minmax(0,1.4fr) minmax(0,1fr) minmax(0,1fr)' };
  const liveGrid = { gridTemplateColumns: 'minmax(0,1fr) 120px 160px' };
  const sans = { fontFamily: "'Inter Tight',system-ui,sans-serif" };

  // the page's own fonts come after it: where their address cannot be reached the page would wait for them and answer no click
  useEffect(() => { const l = document.createElement('link'); l.rel = 'stylesheet'; l.href = FONTS; document.head.appendChild(l); return () => l.remove(); }, []);

  return (
    <div className="xrl">
      <style dangerouslySetInnerHTML={{ __html: CSS }} />

      <div className="dark" style={{ paddingBottom: 120 }}>
        <header className="w" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', height: 72 }}>
          <span style={{ fontWeight: 700, fontSize: 18, letterSpacing: '-.02em' }}>xRules</span>
          <nav style={{ display: 'flex', gap: 24, alignItems: 'center', fontSize: 14 }}>
            <a className="navl" href="#chapters" style={{ color: '#A9B3C7', textDecoration: 'none' }}>Product</a>
            <a className="navl" href="#dev" style={{ color: '#A9B3C7', textDecoration: 'none' }}>Developers</a>
            <a className="navl" href="#all" style={{ color: '#A9B3C7', textDecoration: 'none' }}>Everything</a>
            <a className="btn ghost navl" href={DEMO_MAILTO} style={{ height: 36, padding: '0 14px' }}>Request a demo</a>
            <Link className="btn pri" href="/login" style={{ height: 36, padding: '0 14px' }}>Sign in</Link>
          </nav>
        </header>

        <div className="w" style={{ paddingTop: 88 }}>
          <div className="cap" style={{ color: '#7F8BA6' }}>Try it here · no sign-in · made-up data</div>
          <h1 className="h1" style={{ marginTop: 24, maxWidth: 960 }}>Change the rule. <span className="serif" style={{ color: '#C9D8FF' }}>Watch</span> twenty answers change.</h1>

          <div className="play">
            <div className="panel">
              <div className="ph"><span>Credit cards / <b style={{ color: '#E8ECF5', fontWeight: 600 }}>Card A credit limit</b></span><span className="mono">draft of release 8</span></div>
              <table className="rt">
                <thead><tr><th>Monthly income</th><th>Min score</th><th style={{ textAlign: 'right' }}>Limit × income</th></tr></thead>
                <tbody>
                  {BANDS.map((b, i) => (
                    <tr key={b.band}>
                      <td className="mono" style={{ color: '#E8ECF5' }}>{b.band}</td>
                      <td>{cell(i, 'min', 'minimum score')}</td>
                      <td style={{ textAlign: 'right' }}>{cell(i, 'mul', 'multiplier')}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <div style={{ padding: 20 }}>
                <div className="cap" style={{ color: '#7F8BA6' }}>Why · applicant {a.id}</div>
                <ol className="tl mono" style={{ marginTop: 16, fontSize: 13, lineHeight: '20px' }}>
                  {trace.map((x) => (
                    <li key={x.k}><span className="dot" /><span><span style={{ color: '#7F8BA6' }}>{x.k}</span>  <span style={{ color: '#E8ECF5' }}>{x.v}</span></span></li>
                  ))}
                </ol>
              </div>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 24 }}>
              <div className="panel" style={{ overflow: 'hidden' }}>
                <div className="ph"><span>20 applicants, decided live</span><span className="mono" style={{ color: '#E8ECF5' }}>Approved {v.base} → {v.now} · {changed} changed</span></div>
                <div className="grid20">
                  {v.apps.map((x, i) => (
                    <button key={x.id} type="button" className={'ap ' + (x.ok ? 'yes' : 'no') + (x.flip ? ' flip' : '') + (i === sel ? ' sel' : '')} onClick={() => setSel(i)}>
                      <span className="mono" style={{ fontSize: 11, color: '#7F8BA6' }}>{x.id} · {x.score}</span>
                      <span className="dc">{x.word}</span>
                      <span className="mono" style={{ fontSize: 11, color: '#7F8BA6' }}>{x.limit}</span>
                    </button>
                  ))}
                </div>
              </div>
              <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
                <button type="button" className="btn pri" onClick={() => setApprovalOpen(true)}>Send for approval</button>
                <button type="button" className="btn ghost" onClick={reset}>Reset table</button>
              </div>
            </div>
          </div>

          {approvalOpen && (
            <div className="panel" style={{ marginTop: 24 }}>
              <div className="ph"><span>Before approval · what this change touches</span><span className="mono">{changed} of 20 results move</span></div>
              <div className="two">
                <div style={{ padding: 20, borderRight: '1px solid #23304D' }}>
                  <div className="cap" style={{ color: '#7F8BA6' }}>Cells edited</div>
                  {v.edits.map((e) => <div key={e} className="mono" style={{ fontSize: 13, lineHeight: '28px' }}>{e}</div>)}
                  {v.edits.length === 0 && <div style={{ fontSize: 14, color: '#7F8BA6', marginTop: 8 }}>Nothing edited yet. Use − and + in the table.</div>}
                </div>
                <div style={{ padding: 20 }}>
                  <div className="cap" style={{ color: '#7F8BA6' }}>Results that move</div>
                  {(v.moved.length ? v.moved : ['No result moves yet.']).map((m) => <div key={m} className="mono" style={{ fontSize: 13, lineHeight: '28px' }}>{m}</div>)}
                  <div style={{ marginTop: 16 }}><button type="button" className="btn pri" onClick={approve}>Approve as second person</button></div>
                </div>
              </div>
            </div>
          )}

          <div style={{ marginTop: 72 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', flexWrap: 'wrap', gap: 16 }}>
              <div className="cap" style={{ color: '#7F8BA6' }}>Release lane · {laneNote}</div>
              <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
                <button type="button" className="btn ghost" onClick={promote}>{promoteLabel}</button>
                <button type="button" className="btn ghost" onClick={rollback}>Roll back</button>
              </div>
            </div>
            <div className="lane">
              <div className="lanein">
                {STAGES.map((n, i) => {
                  const here = stage >= i;
                  const rb = i === 2 && rolled;
                  return (
                    <div key={n} className={'slab' + (stage === i ? ' on' : '')}>
                      <div className="cap" style={{ color: '#7F8BA6' }}>{n}</div>
                      <div style={{ fontSize: 28, fontWeight: 600, letterSpacing: '-.02em', marginTop: 12 }}>{here && !rb ? 'Release 8' : 'Release 7'}</div>
                      <div className="mono" style={{ fontSize: 12, color: '#A9B3C7', marginTop: 8 }}>{rb ? 'rolled back · 8 kept for audit' : here ? 'approved · audit entry written' : 'waiting'}</div>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        </div>
      </div>

      <div id="chapters">
        <section className="sec" style={{ borderTop: 0 }}>
          <div className="w chap">
            <div>
              <div className="num mono">01 · Prove it</div>
              <h2 className="h2" style={{ marginTop: 16 }}>Test cases check <span className="serif">every field</span>.</h2>
              <p style={P}>The same applicants, now as saved cases. Your edit above is the version under test.</p>
            </div>
            <div className="paperpanel" style={{ overflow: 'hidden' }}>
              <div className="row cap" style={{ ...caseGrid, color: '#6B6F7A', background: '#FBFAF7' }}>
                <span>Case</span><span>Decision</span><span>Limit</span><span>Reason</span>
              </div>
              {v.tests.map((x) => (
                <div key={x.id} className="row mono" style={{ ...caseGrid, fontSize: 13, paddingTop: 10, paddingBottom: 10 }}>
                  <span>{x.id}</span>
                  <span>{x.dExp} <span style={{ color: x.dCol }}>{x.dGot}</span></span>
                  <span>{x.lExp} <span style={{ color: x.lCol }}>{x.lGot}</span></span>
                  <span>{x.rExp} <span style={{ color: x.rCol }}>{x.rGot}</span></span>
                </div>
              ))}
              <div className="row" style={{ border: 0, justifyContent: 'space-between', display: 'flex', flexWrap: 'wrap', fontSize: 14 }}>
                <span>{v.fails ? v.fails + ' of 5 cases differ from expected · review before approval' : '5 of 5 cases match expected'}</span>
                <span className="mono" style={{ color: '#6B6F7A' }}>expected · got</span>
              </div>
            </div>
          </div>
        </section>

        <section className="sec">
          <div className="w chap">
            <div>
              <div className="num mono">02 · Before it goes live</div>
              <h2 className="h2" style={{ marginTop: 16 }}>Champion, challenger, <span className="serif">history</span>.</h2>
              <p style={P}>Production keeps the champion. Your draft runs beside it, on past cases or a share of traffic.</p>
            </div>
            <div className="paperpanel" style={{ padding: 32 }}>
              <div className="three">
                {[
                  ['Champion · release 7', <>{v.base}<span style={{ fontSize: 18, color: '#6B6F7A' }}> / 20</span></>, 'approved'],
                  ['Challenger · your draft', <>{v.now}<span style={{ fontSize: 18, color: '#6B6F7A' }}> / 20</span></>, 'approved'],
                  ['Backtest', <>12,480</>, 'past applications replayed'],
                ].map(([k, n, s]) => (
                  <div key={k as string}>
                    <div className="cap" style={{ color: '#6B6F7A' }}>{k}</div>
                    <div style={{ fontSize: 48, fontWeight: 600, letterSpacing: '-.03em', marginTop: 12 }}>{n}</div>
                    <div style={{ fontSize: 14, color: '#4A4F5C' }}>{s}</div>
                  </div>
                ))}
              </div>
              <div style={{ marginTop: 32, height: 8, borderRadius: 4, background: '#ECE9E1', overflow: 'hidden', display: 'flex' }}>
                <div style={{ width: Math.round((v.now / 20) * 100) + '%', background: '#0E1422', transition: 'width .35s ease' }} />
              </div>
              <div className="mono" style={{ fontSize: 12, color: '#6B6F7A', marginTop: 12 }}>Traffic split · challenger on 10 % · what-if runs never touch production</div>
            </div>
          </div>
        </section>

        <section className="sec">
          <div className="w chap">
            <div>
              <div className="num mono">03 · One rule, many products</div>
              <h2 className="h2" style={{ marginTop: 16 }}>Share it with <span className="serif">Loans</span>.</h2>
              <p style={P}>The table lives once in the library. Each product keeps its own settings.</p>
            </div>
            <div className="paperpanel" style={{ overflow: 'hidden' }}>
              <div className="row" style={{ ...shareGrid, background: '#FBFAF7' }}><span className="cap" style={{ color: '#6B6F7A' }}>Library rule</span><span className="cap" style={{ color: '#6B6F7A' }}>Credit cards</span><span className="cap" style={{ color: '#6B6F7A' }}>Loans</span></div>
              <div className="row" style={shareGrid}><span>Card A credit limit</span><span className="mono">uses draft</span><span className="mono">uses release 7</span></div>
              <div className="row mono" style={{ ...shareGrid, fontSize: 13 }}><span style={sans}>Min score, middle band</span><span>{mid}</span><span>{BASE[1].min}</span></div>
              <div className="row mono" style={{ ...shareGrid, fontSize: 13 }}><span style={sans}>Cap on limit (product setting)</span><span>500,000</span><span>300,000</span></div>
              <div className="row mono" style={{ ...shareGrid, fontSize: 13, border: 0, paddingTop: 10, paddingBottom: 10 }}><span style={sans}>Value set: employment</span><span>salaried, self-employed</span><span>salaried</span></div>
            </div>
          </div>
        </section>

        <section className="sec">
          <div className="w chap">
            <div>
              <div className="num mono">04 · Tuned in production</div>
              <h2 className="h2" style={{ marginTop: 16 }}>Live settings, <span className="serif">still approved</span>.</h2>
              <p style={P}>Some numbers move weekly. They change in production without a release, and every change still waits for a second person.</p>
            </div>
            <div className="paperpanel" style={{ padding: '8px 0' }}>
              <div className="row livep" style={liveGrid}><span>Min score, middle band</span><span className="mono">{mid}</span><span className="mono" style={{ color: '#6B6F7A' }}>{mid !== BASE[1].min ? 'waiting · approver' : 'in force'}</span></div>
              <div className="row livep" style={liveGrid}><span>Fraud model says <span className="mono">risk is &quot;low&quot;</span></span><span className="mono">card-fraud 3</span><span className="mono" style={{ color: '#6B6F7A' }}>health: steady</span></div>
              <div className="row livep" style={liveGrid}><span>No account <span className="mono">every(accounts, daysLate &lt; 30)</span></span><span className="mono">list rule</span><span className="mono" style={{ color: '#6B6F7A' }}>in force</span></div>
              <div className="row livep" style={{ ...liveGrid, border: 0 }}><span>Decision date for reruns</span><span className="mono">2026-12-01</span><span className="mono" style={{ color: '#6B6F7A' }}>same input, same answer</span></div>
            </div>
          </div>
        </section>

        <section id="dev" className="dark" style={{ padding: '128px 0' }}>
          <div className="w chap">
            <div>
              <div className="num mono" style={{ color: '#7F8BA6' }}>05 · For developers</div>
              <h2 className="h2" style={{ marginTop: 16 }}>What you built is <span className="serif" style={{ color: '#C9D8FF' }}>already an API</span>.</h2>
              <p className="lede">OpenAPI 3 for every decision. Low-code flows chain rules, models and connections. Bundles live in Git and promote through CI/CD.</p>
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 16, minWidth: 0 }}>
              <pre className="code"><span style={{ color: '#7F8BA6' }}># card-a-credit-limit.yaml · exported bundle</span>{'\n'}{v.yaml}</pre>
              <pre className="code"><span style={{ color: '#7F8BA6' }}># call it</span>{'\n'}<span style={{ color: '#C9D8FF' }}>curl</span>{` -X POST https://your-host/api/decisions/card-a-credit-limit \\
  -d '{"applicant":"${a.id}","income":${a.income},"score":${a.score}}'
`}<span style={{ color: '#7F8BA6' }}>→</span>{` {"decision":"${a.word.toLowerCase()}","limit":${a.limitRaw},"reason":"${a.reason}"}

`}<span style={{ color: '#C9D8FF' }}>xrules</span> validate ./bundle &amp;&amp; <span style={{ color: '#C9D8FF' }}>xrules</span> test ./bundle &amp;&amp; <span style={{ color: '#C9D8FF' }}>xrules</span> promote --to uat</pre>
            </div>
          </div>
        </section>
      </div>

      <section className="sec" style={{ borderTop: 0 }}>
        <div className="w">
          <div className="num mono">Built for rule-heavy work</div>
          <div className="inds" style={{ marginTop: 32 }}>
            <div>Credit cards</div><div>Loans</div><div>Insurance</div><div>Public budgets</div>
          </div>
        </div>
      </section>

      <section id="all" className="sec">
        <div className="w">
          <h2 className="h2">Everything in <span className="serif">one platform</span>.</h2>
          <div className="idx" style={{ marginTop: 56 }}>
            {INDEX.map(([h, items]) => (
              <div key={h}><h3>{h}</h3><ul>{items.map((x) => <li key={x}>{x}</li>)}</ul></div>
            ))}
          </div>
        </div>
      </section>

      <section id="demo" className="dark" style={{ padding: '120px 0' }}>
        <div className="w" style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'flex-end', gap: 32 }}>
          <h2 className="h2" style={{ maxWidth: 760 }}>Bring one of your rules. <span className="serif" style={{ color: '#C9D8FF' }}>We will run it here.</span></h2>
          <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
            <a className="btn pri" href={DEMO_MAILTO}>Request a demo</a>
            <Link className="btn ghost" href="/login">Sign in</Link>
          </div>
        </div>
        <footer className="w" style={{ marginTop: 120, paddingTop: 24, borderTop: '1px solid #23304D', display: 'flex', justifyContent: 'space-between', fontSize: 13, color: '#7F8BA6' }}>
          <span style={{ fontWeight: 700, color: '#E8ECF5' }}>xRules</span><span>Decisions your business team can change</span>
        </footer>
      </section>
    </div>
  );
}
