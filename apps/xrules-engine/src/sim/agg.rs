//! What a slice of rows adds up to when version A and version B decide it (the API's sim-agg.ts), and the rows of a
//! made-up dataset (simulation.ts `virtualRow`: the same row for the same index, byte for byte).

use super::js::{self, V};
use super::topic::Plan;
use regex::Regex;
use serde_json::{json, Map, Value};
use std::collections::{HashMap, HashSet};
use std::rc::Rc;
use std::sync::OnceLock;

#[derive(Default, Clone)]
pub struct Side {
    approved: f64,
    line: f64,
    line_n: f64,
    /// limit × interest rate of the approved rows that have both, and how many those are
    rev: f64,
    rev_n: f64,
    el: f64,
    el_n: f64,
    errors: f64,
    outcomes: HashMap<String, f64>,
    reasons: HashMap<String, f64>,
    top: HashMap<String, f64>,
    /// per limit how many decisions broke it, and how many a limit changed
    limits: HashMap<String, f64>,
    turned: f64,
}
/// rows of a segment value: per version approved, limit and loss proxy
#[derive(Default, Clone)]
pub struct SegCell {
    n: f64,
    ap: Vec<f64>,
    line: Vec<f64>,
    el: Vec<f64>,
}
/// version k against version 1 (the first): approved → declined, declined → approved, outcome changed
#[derive(Default, Clone, Copy)]
pub struct Swap {
    ad: f64,
    da: f64,
    changed: f64,
}
#[derive(Default, Clone)]
pub struct Agg {
    pub n: f64,
    pub ms: f64,
    v: Vec<Side>,
    sw: Vec<Swap>,
    seg: HashMap<String, HashMap<String, SegCell>>,
}
impl Agg {
    pub fn new(k: usize) -> Agg {
        Agg {
            v: vec![Side::default(); k],
            sw: vec![Swap::default(); k],
            ..Default::default()
        }
    }
}

/// what each row keeps for the result dashboards: input words, and per version its answer words
pub struct Columns {
    pub inputs: Vec<String>,
    pub outputs: Vec<String>,
}

pub struct Spec {
    pub approve: HashSet<String>,
    pub line_field: Option<String>,
    pub rate_field: Option<String>,
    pub risk_field: Option<String>,
    pub segments: Vec<(String, Vec<f64>)>,
    pub mask: HashSet<String>,
    pub samples: usize,
    pub columns: Option<Columns>,
}
impl Spec {
    pub fn load(s: &Value) -> Spec {
        let arr = |k: &str| {
            s.get(k)
                .and_then(|x| x.as_array())
                .cloned()
                .unwrap_or_default()
        };
        Spec {
            approve: arr("approve")
                .iter()
                .map(|x| js::to_string(&js::from_json(x)).to_lowercase())
                .collect(),
            line_field: s
                .get("lineField")
                .and_then(|x| x.as_str())
                .map(String::from)
                .filter(|x| !x.is_empty()),
            rate_field: s
                .get("rateField")
                .and_then(|x| x.as_str())
                .map(String::from)
                .filter(|x| !x.is_empty()),
            risk_field: s
                .get("riskField")
                .and_then(|x| x.as_str())
                .map(String::from)
                .filter(|x| !x.is_empty()),
            segments: arr("segments")
                .iter()
                .map(|x| {
                    (
                        x.get("field")
                            .and_then(|f| f.as_str())
                            .unwrap_or("")
                            .to_string(),
                        x.get("bands")
                            .and_then(|b| b.as_array())
                            .map(|b| b.iter().filter_map(|n| n.as_f64()).collect())
                            .unwrap_or_default(),
                    )
                })
                .collect(),
            mask: arr("mask")
                .iter()
                .map(|x| js::to_string(&js::from_json(x)).to_lowercase())
                .collect(),
            samples: s
                .get("samplesPerSlice")
                .and_then(|x| x.as_u64())
                .unwrap_or(5) as usize,
            columns: s.get("columns").filter(|c| !c.is_null()).map(|c| {
                let l = |k: &str| {
                    c.get(k)
                        .and_then(|x| x.as_array())
                        .map(|a| {
                            a.iter()
                                .filter_map(|x| x.as_str().map(String::from))
                                .collect()
                        })
                        .unwrap_or_default()
                };
                Columns {
                    inputs: l("inputs"),
                    outputs: l("outputs"),
                }
            }),
        }
    }
}

fn get_path(o: &V, p: &str) -> V {
    let mut v = o.clone();
    for k in p.split('.') {
        if v.is_nullish() {
            return V::U;
        }
        v = v.prop(k);
    }
    v
}
/// sim-agg `num`: numbers and number text, finite only
fn num(v: &V) -> Option<f64> {
    let x = match v {
        V::F(f) => *f,
        V::S(s) if !s.trim().is_empty() => js::str_to_num(s),
        _ => f64::NAN,
    };
    if x.is_finite() {
        Some(x)
    } else {
        None
    }
}
/// sim-agg `share`: 16 and 0.16 both mean 16%
fn share(x: Option<f64>) -> Option<f64> {
    x.map(|v| if v > 1.0 { v / 100.0 } else { v })
}
fn add(m: &mut HashMap<String, f64>, k: String) {
    *m.entry(k).or_insert(0.0) += 1.0;
}
fn fmt(x: f64) -> String {
    if x.abs() >= 1000.0 {
        let r = js::js_round(x) as i64;
        let s = r.abs().to_string();
        let mut out = String::new();
        for (i, c) in s.chars().enumerate() {
            if i > 0 && (s.len() - i) % 3 == 0 {
                out.push(',');
            }
            out.push(c);
        }
        if r < 0 {
            format!("-{}", out)
        } else {
            out
        }
    } else {
        js::num_to_string(js::js_round(x * 100.0) / 100.0)
    }
}
pub fn band_of(v: &V, bands: &[f64]) -> String {
    if v.is_nullish() || v.is_empty_str() {
        return "(blank)".into();
    }
    if !bands.is_empty() {
        if let Some(x) = num(v) {
            if x < bands[0] {
                return format!("< {}", fmt(bands[0]));
            }
            for i in 1..bands.len() {
                if x < bands[i] {
                    return format!("{} to < {}", fmt(bands[i - 1]), fmt(bands[i]));
                }
            }
            return format!("≥ {}", fmt(bands[bands.len() - 1]));
        }
    }
    let s = match v {
        V::A(_) | V::O(_) => serde_json::to_string(&js::to_json(v)).unwrap_or_default(),
        _ => js::to_string(v),
    };
    let u: Vec<u16> = s.encode_utf16().take(60).collect();
    String::from_utf16_lossy(&u)
}
/// The words of a field name ("homePhone" and "home_phone" as "home phone"), and the name as it is written ("IDnumber").
fn spelt(k: &str) -> [String; 2] {
    static R: OnceLock<[Regex; 3]> = OnceLock::new();
    let [small_big, bigs, gaps] = R.get_or_init(|| {
        [
            Regex::new(r"([a-z0-9])([A-Z])").unwrap(),
            Regex::new(r"([A-Z])([A-Z][a-z])").unwrap(),
            Regex::new(r"[^a-z0-9]+").unwrap(),
        ]
    });
    let split = small_big.replace_all(k, "$1 $2");
    let split = bigs.replace_all(&split, "$1 $2");
    [&*split, k].map(|x| gaps.replace_all(&x.to_lowercase(), " ").trim().to_string())
}
/// The words of the API's test (sim-agg.ts has the same lists: PERSONAL, PERSONAL_WORDS, PERSON, THAI_THINGS, THAI, THAI_PERSON).
struct Words {
    personal: Regex,
    personal_words: Regex,
    person: Regex,
    thai_things: Regex,
    thai: Regex,
    thai_person: Regex,
}
fn words() -> &'static Words {
    static W: OnceLock<Words> = OnceLock::new();
    W.get_or_init(|| Words {
        personal: Regex::new(r"name|idcard|citizen|nationalid|passport|phone|mobile|email|address|accountno|accountnumber|taxid|contactnumber|birth").unwrap(),
        personal_words: Regex::new(r"\b(tel|(tel|contact|id) ?(no|number)s?)[0-9]*\b|\bdob\b").unwrap(),
        person: Regex::new(r"^(co ?)?borrowers? ?[0-9]*$").unwrap(),
        thai_things: Regex::new(r"วันเกิดเหตุ").unwrap(),
        thai: Regex::new(r"ชื่อ|นามสกุล|โทร|มือถือ|เบอร์|อีเมล|ที่อยู่|ประชาชน|ปชช|เลข(ที่)?บัตร|หนังสือเดินทาง|เลข(ที่)?บัญชี|ผู้เสียภาษี|(วัน|ปี)เกิด").unwrap(),
        thai_person: Regex::new(r"^ผู้(กู้|ขอกู้|ค้ำ(ประกัน)?)(ร่วม|หลัก|เงิน)*[0-9]*$").unwrap(),
    })
}
/// a field that holds personal data, by its name (the API's isPersonalKey)
pub fn is_personal_key(k: &str) -> bool {
    let w = words();
    let th = thai_flat(k);
    let flat: String = k
        .to_lowercase()
        .chars()
        .filter(|c| c.is_ascii_lowercase() || c.is_ascii_digit())
        .collect();
    w.personal.is_match(&flat)
        || spelt(k).iter().any(|x| w.personal_words.is_match(x))
        || w.thai.is_match(&w.thai_things.replace_all(&th, " "))
        || is_person(k)
}
/// A person by what he is ("Borrower"): holds a name, unless its value has fields of its own.
fn is_person(k: &str) -> bool {
    spelt(k).iter().any(|x| words().person.is_match(x))
        || words().thai_person.is_match(&thai_flat(k))
}
fn has_fields(v: &V) -> bool {
    match v {
        V::A(a) => a.iter().any(has_fields),
        V::O(_) => true,
        _ => false,
    }
}
/// A name without spaces and signs, however the marks of a Thai letter were typed.
fn thai_flat(k: &str) -> String {
    static MARKS: OnceLock<Regex> = OnceLock::new();
    // the one order of normalize('NFC'): the dot and the vowel below a letter come before its tone
    let typed = MARKS
        .get_or_init(|| Regex::new(r"[\x{0E38}-\x{0E3A}\x{0E48}-\x{0E4B}]{2,}").unwrap())
        .replace_all(k, |m: &regex::Captures| {
            let mut marks: Vec<char> = m[0].chars().collect();
            marks.sort_by_key(|c| match c {
                '\u{e3a}' => 0,
                '\u{e38}' | '\u{e39}' => 1,
                _ => 2,
            });
            marks.into_iter().collect::<String>()
        });
    typed
        .chars()
        .filter(|c| !c.is_whitespace() && !matches!(c, '\u{feff}' | '_' | '.' | '-'))
        .collect()
}
pub fn mask_row(v: &V, extra: &HashSet<String>) -> V {
    match v {
        V::A(a) => V::A(Rc::new(a.iter().map(|x| mask_row(x, extra)).collect())),
        V::O(o) => V::O(Rc::new(
            o.iter()
                .map(|(k, x)| {
                    let hide = extra.contains(&k.to_lowercase())
                        || (is_personal_key(k) && !(is_person(k) && has_fields(x)));
                    (
                        k.clone(),
                        if hide {
                            if x.is_nullish() || x.is_empty_str() {
                                x.clone()
                            } else {
                                V::s("••••")
                            }
                        } else {
                            mask_row(x, extra)
                        },
                    )
                })
                .collect(),
        )),
        _ => v.clone(),
    }
}

struct Decided {
    o: Option<V>,
    approved: bool,
    line: Option<f64>,
    risk: Option<f64>,
}

/// Column values of the rows of one call: name → values (JSON scalars), in row order.
pub type Cols = Vec<(String, Vec<Value>)>;
fn scalar(v: &V) -> Value {
    match v {
        V::U | V::N => Value::Null,
        V::F(f) => js::num_json(*f),
        V::B(b) => Value::Bool(*b),
        V::S(s) => Value::String(s.to_string()),
        V::D(_) => js::to_json(v),
        V::A(_) | V::O(_) => {
            Value::String(serde_json::to_string(&js::to_json(v)).unwrap_or_default())
        }
    }
}

/// One row more for a value of a segment.
fn count(
    seg: &mut HashMap<String, HashMap<String, SegCell>>,
    field: &str,
    value: &str,
    sides: &[Decided],
) {
    let c = seg
        .entry(field.to_string())
        .or_default()
        .entry(value.to_string())
        .or_insert_with(|| SegCell {
            n: 0.0,
            ap: vec![0.0; sides.len()],
            line: vec![0.0; sides.len()],
            el: vec![0.0; sides.len()],
        });
    c.n += 1.0;
    for (v, x) in sides.iter().enumerate() {
        if x.approved {
            c.ap[v] += 1.0;
            c.line[v] += x.line.unwrap_or(0.0);
            c.el[v] += x.line.unwrap_or(0.0) * x.risk.unwrap_or(0.0);
        }
    }
}

/// Decide each row with every version and add them up; with spec.columns, also keep the row's columns.
pub fn aggregate(
    plans: &[&Plan],
    spec: &Spec,
    rows: &mut dyn Iterator<Item = (usize, V)>,
) -> Result<(Agg, Vec<Value>, Cols), String> {
    let k = plans.len();
    let mut g = Agg::new(k);
    let mut samples = vec![];
    let mut room = vec![(0usize, 0usize); k];
    let mut cols: Cols = vec![];
    if let Some(c) = &spec.columns {
        for p in &c.inputs {
            cols.push((format!("in.{}", p), vec![]));
        }
        for v in 0..k {
            for w in ["outcome", "reason", "approved"]
                .iter()
                .map(|x| x.to_string())
                .chain(c.outputs.iter().cloned())
            {
                cols.push((format!("v{}.{}", v + 1, w), vec![]));
            }
        }
    }
    let named = plans.first().and_then(|p| p.segments.as_ref());
    let t0 = std::time::Instant::now();
    for (idx, input) in rows {
        let mut sides: Vec<Decided> = Vec::with_capacity(k);
        for (which, plan) in plans.iter().enumerate() {
            let side = &mut g.v[which];
            let o = match plan.decide_counted(&input) {
                Ok((o, broke)) => {
                    if let Some(l) = &plan.limits {
                        for i in &broke.limits {
                            add(&mut side.limits, l.list[*i].id.clone());
                        }
                    }
                    if broke.turned {
                        side.turned += 1.0;
                    }
                    Some(o)
                }
                Err(e) if e.contains("not in the batch path") => return Err(e),
                Err(_) => None,
            };
            if o.is_none() {
                side.errors += 1.0;
            }
            let ov = o.map(|x| V::O(Rc::new(x)));
            let outcome = match &ov {
                None => "(error)".to_string(),
                Some(v) => match v.prop("outcome") {
                    V::U | V::N => "(none)".into(),
                    V::S(s) if s.is_empty() => "(none)".into(),
                    x => js::to_string(&x),
                },
            };
            let approved = ov.is_some() && spec.approve.contains(&outcome.to_lowercase());
            let pick = |f: &Option<String>| -> Option<f64> {
                f.as_ref().and_then(|f| {
                    let x = ov.as_ref().map(|o| get_path(o, f)).unwrap_or(V::U);
                    let x = if x.is_nullish() {
                        get_path(&input, f)
                    } else {
                        x
                    };
                    num(&x)
                })
            };
            let line = pick(&spec.line_field);
            let rate = share(pick(&spec.rate_field));
            let risk = share(pick(&spec.risk_field));
            add(&mut side.outcomes, outcome);
            if let Some(v) = &ov {
                let r = v.prop("reason");
                add(
                    &mut side.top,
                    if r.is_nullish() {
                        "(no reason)".into()
                    } else {
                        js::to_string(&r)
                    },
                );
                if let V::A(rs) = v.prop("reasons") {
                    for r in rs.iter() {
                        add(&mut side.reasons, js::to_string(r));
                    }
                }
            }
            if approved {
                side.approved += 1.0;
                if let Some(l) = line {
                    side.line += l;
                    side.line_n += 1.0;
                    if let Some(r) = rate {
                        side.rev += l * r;
                        side.rev_n += 1.0;
                    }
                    if let Some(r) = risk {
                        side.el += l * r;
                        side.el_n += 1.0;
                    }
                }
            }
            sides.push(Decided {
                o: ov,
                approved,
                line,
                risk,
            });
        }
        g.n += 1.0;
        let oc = |d: &Decided| {
            d.o.as_ref()
                .map(|o| match o.prop("outcome") {
                    V::U => "undefined".to_string(),
                    x => js::to_string(&x),
                })
                .unwrap_or_else(|| "undefined".into())
        };
        let first = &sides[0];
        for (v, y) in sides.iter().enumerate().skip(1) {
            let dir = if first.approved && !y.approved {
                Some("ad")
            } else if !first.approved && y.approved {
                Some("da")
            } else {
                None
            };
            match dir {
                Some("ad") => g.sw[v].ad += 1.0,
                Some(_) => g.sw[v].da += 1.0,
                None => {}
            }
            if oc(first) != oc(y) {
                g.sw[v].changed += 1.0;
            }
            // samples: the first versions pair that moves, a few each way per call
            if let Some(d) = dir {
                let r = if d == "ad" {
                    &mut room[v].0
                } else {
                    &mut room[v].1
                };
                if *r < spec.samples {
                    *r += 1;
                    let pick = |s: &Decided| {
                        json!({
                            "outcome": s.o.as_ref().map(|o| js::to_json(&o.prop("outcome"))).unwrap_or(Value::Null),
                            "reason": s.o.as_ref().map(|o| js::to_json(&o.prop("reason"))).unwrap_or(Value::Null),
                            "line": s.line.map(js::num_json).unwrap_or(Value::Null),
                            "reasons": s.o.as_ref().map(|o| match o.prop("reasons") { V::A(xs) => Value::Array(xs.iter().map(|x| Value::String(js::to_string(x))).collect()), _ => json!([]) }).unwrap_or(json!([])),
                        })
                    };
                    samples.push(json!({ "idx": idx, "dir": d, "vs": v, "input": js::to_json(&mask_row(&input, &spec.mask)), "a": pick(first), "b": pick(y), "all": sides.iter().map(pick).collect::<Vec<_>>() }));
                }
            }
        }
        for (field, bands) in &spec.segments {
            let val = match field.strip_prefix("out.") {
                Some(f) => first.o.as_ref().map(|o| get_path(o, f)).unwrap_or(V::U),
                None => get_path(&input, field),
            };
            count(&mut g.seg, field, &band_of(&val, bands), &sides);
        }
        for (key, place) in named.map_or(vec![], |s| s.places(&input)) {
            count(&mut g.seg, key, place, &sides);
        }
        if let Some(c) = &spec.columns {
            let mut i = 0;
            for p in &c.inputs {
                cols[i].1.push(scalar(&get_path(&input, p)));
                i += 1;
            }
            for x in sides.iter() {
                let o = x.o.clone().unwrap_or(V::U);
                cols[i].1.push(scalar(&o.prop("outcome")));
                i += 1;
                cols[i].1.push(scalar(&o.prop("reason")));
                i += 1;
                cols[i].1.push(Value::Bool(x.approved));
                i += 1;
                for w in &c.outputs {
                    let v = get_path(&o, w);
                    cols[i].1.push(scalar(&if v.is_nullish() {
                        get_path(&input, w)
                    } else {
                        v
                    }));
                    i += 1;
                }
            }
        }
    }
    g.ms = t0.elapsed().as_secs_f64() * 1000.0;
    Ok((g, samples, cols))
}

fn merge_map(to: &mut HashMap<String, f64>, f: &HashMap<String, f64>) {
    for (k, v) in f {
        *to.entry(k.clone()).or_insert(0.0) += v;
    }
}
fn merge_side(to: &mut Side, f: &Side) {
    to.approved += f.approved;
    to.line += f.line;
    to.line_n += f.line_n;
    to.rev += f.rev;
    to.rev_n += f.rev_n;
    to.el += f.el;
    to.el_n += f.el_n;
    to.errors += f.errors;
    merge_map(&mut to.outcomes, &f.outcomes);
    merge_map(&mut to.reasons, &f.reasons);
    merge_map(&mut to.top, &f.top);
    merge_map(&mut to.limits, &f.limits);
    to.turned += f.turned;
}
pub fn merge(to: &mut Agg, f: &Agg) {
    to.n += f.n;
    to.ms += f.ms;
    if to.v.len() < f.v.len() {
        to.v.resize(f.v.len(), Side::default());
        to.sw.resize(f.sw.len(), Swap::default());
    }
    for (i, s) in f.v.iter().enumerate() {
        merge_side(&mut to.v[i], s);
    }
    for (i, s) in f.sw.iter().enumerate() {
        to.sw[i].ad += s.ad;
        to.sw[i].da += s.da;
        to.sw[i].changed += s.changed;
    }
    for (field, m) in &f.seg {
        let t = to.seg.entry(field.clone()).or_default();
        for (key, c) in m {
            let x = t.entry(key.clone()).or_insert_with(|| SegCell {
                n: 0.0,
                ap: vec![0.0; c.ap.len()],
                line: vec![0.0; c.ap.len()],
                el: vec![0.0; c.ap.len()],
            });
            x.n += c.n;
            for i in 0..c.ap.len() {
                x.ap[i] += c.ap[i];
                x.line[i] += c.line[i];
                x.el[i] += c.el[i];
            }
        }
    }
}
fn side_json(s: &Side) -> Value {
    json!({ "approved": s.approved, "line": s.line, "lineN": s.line_n, "rev": s.rev, "revN": s.rev_n, "el": s.el, "elN": s.el_n, "errors": s.errors, "outcomes": s.outcomes, "reasons": s.reasons, "top": s.top, "limits": s.limits, "turned": s.turned })
}
/// The API's Agg: `v` per version, `sw` per version against the first, segments with per-version arrays
pub fn to_json(g: &Agg) -> Value {
    let mut seg = Map::new();
    for (f, m) in &g.seg {
        let mut o = Map::new();
        for (key, c) in m {
            o.insert(
                key.clone(),
                json!({ "n": c.n, "ap": c.ap, "line": c.line, "el": c.el }),
            );
        }
        seg.insert(f.clone(), Value::Object(o));
    }
    json!({ "n": g.n, "ms": g.ms, "v": g.v.iter().map(side_json).collect::<Vec<_>>(), "sw": g.sw.iter().map(|s| json!({ "ad": s.ad, "da": s.da, "changed": s.changed })).collect::<Vec<_>>(), "seg": seg })
}

// ------------------------------------------------------------------ made-up rows
pub struct Virtual {
    pub seeds: Vec<Value>,
    pub spread: f64,
    pub seed: f64,
}
struct Rng(u32);
impl Rng {
    fn next(&mut self) -> f64 {
        self.0 = self.0.wrapping_add(0x6D2B79F5);
        let mut t = self.0;
        t = (t ^ (t >> 15)).wrapping_mul(t | 1);
        t ^= t.wrapping_add((t ^ (t >> 7)).wrapping_mul(t | 61));
        (t ^ (t >> 14)) as f64 / 4294967296.0
    }
}
fn date_like() -> &'static Regex {
    static R: OnceLock<Regex> = OnceLock::new();
    R.get_or_init(|| Regex::new(r"^\d{4}-\d{2}-\d{2}").unwrap())
}
fn perturb(v: &Value, o: Option<&Value>, spread: f64, r: &mut Rng, i: usize, key: &str) -> V {
    if is_personal_key(key) && !v.is_null() && v.as_str() != Some("") {
        return if v.is_number() {
            V::F(i as f64)
        } else {
            V::s(&format!("Synthetic {}", i))
        };
    }
    match v {
        Value::Number(n) => {
            let x = n.as_f64().unwrap_or(f64::NAN);
            if !x.is_finite() {
                return V::F(x);
            }
            if x.fract() == 0.0 {
                if x == 0.0 || x == 1.0 {
                    return V::F(x);
                }
                if x.abs() < 10.0 {
                    return V::F(if r.next() < 0.1 {
                        (x + if r.next() < 0.5 { -1.0 } else { 1.0 }).max(0.0)
                    } else {
                        x
                    });
                }
                return V::F(js::js_round(x * (1.0 + (r.next() * 2.0 - 1.0) * spread)));
            }
            V::F(js::js_round(x * (1.0 + (r.next() * 2.0 - 1.0) * spread) * 10000.0) / 10000.0)
        }
        Value::String(s) => {
            if let Some(Value::String(os)) = o {
                if r.next() < 0.15 && !date_like().is_match(s) {
                    return V::s(os);
                }
            }
            V::s(s)
        }
        Value::Array(a) => V::A(Rc::new(
            a.iter()
                .enumerate()
                .map(|(k, x)| {
                    perturb(
                        x,
                        o.and_then(|o| o.as_array()).and_then(|oa| oa.get(k)),
                        spread,
                        r,
                        i,
                        key,
                    )
                })
                .collect(),
        )),
        Value::Object(m) => V::O(Rc::new(
            m.iter()
                .map(|(k, x)| {
                    let other = match o {
                        Some(Value::Object(om)) => om.get(k),
                        Some(Value::Array(oa)) => k.parse::<usize>().ok().and_then(|n| oa.get(n)),
                        _ => None,
                    };
                    (Rc::from(k.as_str()), perturb(x, other, spread, r, i, k))
                })
                .collect(),
        )),
        Value::Bool(b) => V::B(*b),
        Value::Null => V::N,
    }
}
impl Virtual {
    pub fn row(&self, idx: usize) -> V {
        let x = self.seed * 2654435761.0 + idx as f64 * 40503.0;
        let mut r = Rng((x as i64).rem_euclid(1 << 32) as u32);
        let n = self.seeds.len() as f64;
        let s = &self.seeds[(r.next() * n).floor() as usize];
        let o = &self.seeds[(r.next() * n).floor() as usize];
        perturb(s, Some(o), self.spread, &mut r, idx + 1, "")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn personal_fields_by_name_in_english_and_thai() {
        for k in [
            "applicantName",
            "id_card",
            "e-mail",
            "homePhone",
            "tel",
            "home_tel",
            "ชื่อ",
            "ชื่อ-นามสกุล",
            "นาม สกุล",
            "เบอร์โทร",
            "มือถือ",
            "อีเมล์",
            "ที่อยู่",
            "ที่_อยู่.ปัจจุบัน",
            "เลขประจำตัวประชาชน",
            "หนังสือเดินทาง",
            "เลขบัญชี",
            "เลขที่บัญชี",
            "เลขผู้เสียภาษี",
            // the tone typed before the vowel below the letter
            "ที่อย\u{e48}\u{e39}",
            "ผ\u{e49}\u{e39}เสียภาษี",
            "Contact number",
            "contactNo",
            "ID no",
            "IDnumber",
            "Date of birth",
            "birthDate",
            "DOB",
            "Borrower",
            "Co-borrower",
            "Customer name",
            "customername",
            "Account no",
            "เบอร์ติดต่อ",
            "เลขบัตร",
            "บัตร ปชช.",
            "วันเกิด",
            "ผู้กู้",
            // names in one piece, and headings that only look like one: what was hidden once stays hidden
            "CUSTNAMEENG",
            "NAMETHAI",
            "ACCOUNTNOFROM",
            "accountNumberTo",
            "borrowerbirthdate",
            "ผู้ขอสินเชื่อ",
            "ผู้ขอสินเชื่อร่วม",
            "ผู้ค้ำประกันสินเชื่อ",
            "ผู้ขอกู้",
            "ผู้ค้ำประกัน",
            "Product name",
            "loanProductName",
            "Account notes",
            "Prepaid card",
            "ประเภทสินเชื่อ",
            "ชื่อผลิตภัณฑ์",
        ] {
            assert!(is_personal_key(k), "{k}");
        }
        for k in [
            "score",
            "hotel",
            "telemetry",
            "รายได้",
            "คะแนน",
            "อายุ",
            "บัญชี",
            "",
            "Contact type",
            "Contact notes",
            "Account status",
            "Paid now",
            "Valid number",
            "Borrower income",
            "รายได้ผู้กู้",
            "ประเภทผู้ค้ำประกัน",
            "วันเกิดเหตุ",
        ] {
            assert!(!is_personal_key(k), "{k}");
        }
    }

    /// the same rows and totals as in simulation.test.ts of the API
    #[test]
    fn revenue_and_loss_of_the_approved_rows() {
        let plan = Plan::load(&json!({ "recorded": true })).unwrap();
        let spec = json!({
            "approve": ["Approve"], "lineField": "line", "rateField": "rate", "riskField": "pd"
        });
        let rows = json!([
            { "__recorded": { "outcome": "Approve", "line": 100000, "rate": 16, "pd": 0.02 } },
            { "__recorded": { "outcome": "Approve", "line": 50000, "pd": 0.1 } },
            { "__recorded": { "outcome": "Decline", "line": 70000, "rate": 20, "pd": 0.5 } },
            { "__recorded": { "outcome": "Approve", "rate": 20, "pd": 0.5 } },
            { "rate": "0.25", "__recorded": { "outcome": "Approve", "line": 20000, "pd": 5 } }
        ]);
        let rows = rows.as_array().unwrap();
        let mut it = rows.iter().map(js::from_json).enumerate();
        let (g, _, _) = aggregate(&[&plan], &Spec::load(&spec), &mut it).unwrap();
        let mut all = Agg::new(1);
        merge(&mut all, &g);
        merge(&mut all, &g);
        let out = to_json(&all);
        for (k, want) in [
            ("approved", 8.0),
            ("line", 340000.0),
            ("lineN", 6.0),
            ("rev", 42000.0),
            ("revN", 4.0),
            ("el", 16000.0),
            ("elN", 6.0),
        ] {
            let x = out["v"][0][k].as_f64().unwrap();
            assert!((x - want).abs() < 1e-6, "{k}: {x}");
        }
    }

    /// the same rows and figures as in simulation.test.ts of the API
    #[test]
    fn a_named_segment_counts_its_rows_and_the_others() {
        let plan = json!({ "recorded": true, "steps": [{ "kind": "segments", "name": "Segments", "list": [
            { "key": "segment:s1", "name": "Large", "rules": [{ "field": "amount", "op": "gte", "value": 1000 }] },
            { "key": "segment:s2", "name": "None", "rules": [{ "field": "amount", "op": "empty" }] }
        ] }] });
        let plan = Plan::load(&plan).unwrap();
        let spec = json!({ "approve": ["Approve"], "lineField": "line", "riskField": "pd" });
        let rows = json!([
            { "amount": 5000, "__recorded": { "outcome": "Approve", "line": 100, "pd": 0.1 } },
            { "amount": "1000", "__recorded": { "outcome": "Decline", "line": 900 } },
            { "amount": 10, "__recorded": { "outcome": "Approve", "line": 50, "pd": 0.2 } }
        ]);
        let rows = rows.as_array().unwrap();
        let mut it = rows.iter().map(js::from_json).enumerate();
        let (g, _, _) = aggregate(&[&plan], &Spec::load(&spec), &mut it).unwrap();
        let mut all = Agg::new(1);
        merge(&mut all, &g);
        merge(&mut all, &g);
        let out = to_json(&all);
        assert_eq!(
            out["seg"]["segment:s1"],
            json!({
                "Large": { "n": 4.0, "ap": [2.0], "line": [200.0], "el": [20.0] },
                "All others": { "n": 2.0, "ap": [2.0], "line": [100.0], "el": [20.0] }
            })
        );
        let none = &out["seg"]["segment:s2"];
        assert_eq!(none["All others"]["n"], json!(6.0));
        assert_eq!(none["None"], Value::Null);
    }

    #[test]
    fn a_sample_hides_thai_personal_fields() {
        let row = json!({ "ชื่อ": "x", "คะแนน": 700 });
        let hidden = mask_row(&js::from_json(&row), &HashSet::new());
        assert_eq!(js::to_json(&hidden), json!({ "ชื่อ": "••••", "คะแนน": 700 }));
    }

    #[test]
    fn a_borrower_with_fields_of_its_own_is_no_name() {
        let row = json!({ "Borrower": "x", "borrower": { "income": 5, "name": "x" } });
        let hidden = mask_row(&js::from_json(&row), &HashSet::new());
        assert_eq!(
            js::to_json(&hidden),
            json!({ "Borrower": "••••", "borrower": { "income": 5, "name": "••••" } })
        );
    }
}
