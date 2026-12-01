//! What a slice of rows adds up to when version A and version B decide it (the API's sim-agg.ts), and the rows of a
//! made-up dataset (simulation.ts `virtualRow`: the same row for the same index, byte for byte).

use super::js::{self, Obj, V};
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
    el: f64,
    el_n: f64,
    errors: f64,
    outcomes: HashMap<String, f64>,
    reasons: HashMap<String, f64>,
    top: HashMap<String, f64>,
}
#[derive(Default, Clone, Copy)]
pub struct SegCell {
    n: f64,
    a_approved: f64,
    b_approved: f64,
    a_line: f64,
    b_line: f64,
    a_el: f64,
    b_el: f64,
}
#[derive(Default, Clone)]
pub struct Agg {
    pub n: f64,
    pub ms: f64,
    a: Side,
    b: Side,
    ad: f64,
    da: f64,
    changed: f64,
    seg: HashMap<String, HashMap<String, SegCell>>,
}

pub struct Spec {
    pub approve: HashSet<String>,
    pub line_field: Option<String>,
    pub risk_field: Option<String>,
    pub segments: Vec<(String, Vec<f64>)>,
    pub mask: HashSet<String>,
    pub samples: usize,
}
impl Spec {
    pub fn load(s: &Value) -> Spec {
        let arr = |k: &str| s.get(k).and_then(|x| x.as_array()).cloned().unwrap_or_default();
        Spec {
            approve: arr("approve").iter().map(|x| js::to_string(&js::from_json(x)).to_lowercase()).collect(),
            line_field: s.get("lineField").and_then(|x| x.as_str()).map(String::from).filter(|x| !x.is_empty()),
            risk_field: s.get("riskField").and_then(|x| x.as_str()).map(String::from).filter(|x| !x.is_empty()),
            segments: arr("segments").iter().map(|x| (x.get("field").and_then(|f| f.as_str()).unwrap_or("").to_string(), x.get("bands").and_then(|b| b.as_array()).map(|b| b.iter().filter_map(|n| n.as_f64()).collect()).unwrap_or_default())).collect(),
            mask: arr("mask").iter().map(|x| js::to_string(&js::from_json(x)).to_lowercase()).collect(),
            samples: s.get("samplesPerSlice").and_then(|x| x.as_u64()).unwrap_or(5) as usize,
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
    if x.is_finite() { Some(x) } else { None }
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
        if r < 0 { format!("-{}", out) } else { out }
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
    let s = match v { V::A(_) | V::O(_) => serde_json::to_string(&js::to_json(v)).unwrap_or_default(), _ => js::to_string(v) };
    let u: Vec<u16> = s.encode_utf16().take(60).collect();
    String::from_utf16_lossy(&u)
}
/// a field that holds personal data, by its name (the API's isPersonalKey)
pub fn is_personal_key(k: &str) -> bool {
    static T: OnceLock<Regex> = OnceLock::new();
    let flat: String = k.to_lowercase().chars().filter(|c| c.is_ascii_lowercase() || c.is_ascii_digit()).collect();
    ["name", "surname", "idcard", "citizen", "nationalid", "passport", "phone", "mobile", "email", "address", "accountno", "accountnumber", "taxid"].iter().any(|w| flat.contains(w))
        || T.get_or_init(|| Regex::new(r"(?i)(^|_|(?-u:\b))tel($|_|(?-u:\b))").unwrap()).is_match(k)
}
pub fn mask_row(v: &V, extra: &HashSet<String>) -> V {
    match v {
        V::A(a) => V::A(Rc::new(a.iter().map(|x| mask_row(x, extra)).collect())),
        V::O(o) => V::O(Rc::new(o.iter().map(|(k, x)| {
            let hide = extra.contains(&k.to_lowercase()) || is_personal_key(k);
            (k.clone(), if hide { if x.is_nullish() || x.is_empty_str() { x.clone() } else { V::s("••••") } } else { mask_row(x, extra) })
        }).collect())),
        _ => v.clone(),
    }
}

struct Decided {
    o: Option<Obj>,
    approved: bool,
    line: Option<f64>,
    risk: Option<f64>,
}

/// Decide rows [base..) both ways and add them up.
pub fn aggregate(a: &Plan, b: &Plan, spec: &Spec, rows: &mut dyn Iterator<Item = (usize, V)>) -> Result<(Agg, Vec<Value>), String> {
    let mut g = Agg::default();
    let mut samples = vec![];
    let (mut sad, mut sda) = (0usize, 0usize);
    let t0 = std::time::Instant::now();
    for (idx, input) in rows {
        let mut sides: Vec<Decided> = Vec::with_capacity(2);
        for (plan, which) in [(a, 0), (b, 1)] {
            let o = match plan.decide(&input) {
                Ok(o) => Some(o),
                Err(e) if e.contains("not in the batch path") => return Err(e),
                Err(_) => None,
            };
            let side = if which == 0 { &mut g.a } else { &mut g.b };
            if o.is_none() {
                side.errors += 1.0;
            }
            let ov = o.as_ref().map(|x| V::O(Rc::new(x.clone())));
            let outcome = match &ov {
                None => "(error)".to_string(),
                Some(v) => match v.prop("outcome") { V::U | V::N => "(none)".into(), V::S(s) if s.is_empty() => "(none)".into(), x => js::to_string(&x) },
            };
            let approved = ov.is_some() && spec.approve.contains(&outcome.to_lowercase());
            let pick = |f: &Option<String>| -> Option<f64> {
                f.as_ref().and_then(|f| {
                    let x = ov.as_ref().map(|o| get_path(o, f)).unwrap_or(V::U);
                    let x = if x.is_nullish() { get_path(&input, f) } else { x };
                    num(&x)
                })
            };
            let line = pick(&spec.line_field);
            let mut risk = pick(&spec.risk_field);
            if let Some(r) = risk {
                if r > 1.0 {
                    risk = Some(r / 100.0);
                }
            }
            add(&mut side.outcomes, outcome);
            if let Some(v) = &ov {
                let r = v.prop("reason");
                add(&mut side.top, if r.is_nullish() { "(no reason)".into() } else { js::to_string(&r) });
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
                    if let Some(r) = risk {
                        side.el += l * r;
                        side.el_n += 1.0;
                    }
                }
            }
            sides.push(Decided { o, approved, line, risk });
        }
        let (x, y) = (&sides[0], &sides[1]);
        g.n += 1.0;
        let dir = if x.approved && !y.approved { Some("ad") } else if !x.approved && y.approved { Some("da") } else { None };
        match dir { Some("ad") => g.ad += 1.0, Some(_) => g.da += 1.0, None => {} }
        let oc = |d: &Decided| d.o.as_ref().map(|o| o.get("outcome").map(js::to_string).unwrap_or_else(|| "undefined".into())).unwrap_or_else(|| "undefined".into());
        if oc(x) != oc(y) {
            g.changed += 1.0;
        }
        for (field, bands) in &spec.segments {
            let v = match field.strip_prefix("out.") {
                Some(f) => x.o.as_ref().map(|o| get_path(&V::O(Rc::new(o.clone())), f)).unwrap_or(V::U),
                None => get_path(&input, field),
            };
            let c = g.seg.entry(field.clone()).or_default().entry(band_of(&v, bands)).or_default();
            c.n += 1.0;
            if x.approved {
                c.a_approved += 1.0;
                c.a_line += x.line.unwrap_or(0.0);
                c.a_el += x.line.unwrap_or(0.0) * x.risk.unwrap_or(0.0);
            }
            if y.approved {
                c.b_approved += 1.0;
                c.b_line += y.line.unwrap_or(0.0);
                c.b_el += y.line.unwrap_or(0.0) * y.risk.unwrap_or(0.0);
            }
        }
        if let Some(d) = dir {
            let room = if d == "ad" { &mut sad } else { &mut sda };
            if *room < spec.samples {
                *room += 1;
                let pick = |s: &Decided| json!({
                    "outcome": s.o.as_ref().and_then(|o| o.get("outcome")).map(js::to_json).unwrap_or(Value::Null),
                    "reason": s.o.as_ref().and_then(|o| o.get("reason")).map(js::to_json).unwrap_or(Value::Null),
                    "line": s.line.map(js::num_json).unwrap_or(Value::Null),
                    "reasons": s.o.as_ref().and_then(|o| o.get("reasons")).map(|r| match r { V::A(xs) => Value::Array(xs.iter().map(|x| Value::String(js::to_string(x))).collect()), _ => json!([]) }).unwrap_or(json!([])),
                });
                samples.push(json!({ "idx": idx, "dir": d, "input": js::to_json(&mask_row(&input, &spec.mask)), "a": pick(x), "b": pick(y) }));
            }
        }
    }
    g.ms = t0.elapsed().as_secs_f64() * 1000.0;
    Ok((g, samples))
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
    to.el += f.el;
    to.el_n += f.el_n;
    to.errors += f.errors;
    merge_map(&mut to.outcomes, &f.outcomes);
    merge_map(&mut to.reasons, &f.reasons);
    merge_map(&mut to.top, &f.top);
}
pub fn merge(to: &mut Agg, f: &Agg) {
    to.n += f.n;
    to.ms += f.ms;
    to.ad += f.ad;
    to.da += f.da;
    to.changed += f.changed;
    merge_side(&mut to.a, &f.a);
    merge_side(&mut to.b, &f.b);
    for (field, m) in &f.seg {
        let t = to.seg.entry(field.clone()).or_default();
        for (k, c) in m {
            let x = t.entry(k.clone()).or_default();
            x.n += c.n;
            x.a_approved += c.a_approved;
            x.b_approved += c.b_approved;
            x.a_line += c.a_line;
            x.b_line += c.b_line;
            x.a_el += c.a_el;
            x.b_el += c.b_el;
        }
    }
}
fn side_json(s: &Side) -> Value {
    json!({ "approved": s.approved, "line": s.line, "lineN": s.line_n, "el": s.el, "elN": s.el_n, "errors": s.errors, "outcomes": s.outcomes, "reasons": s.reasons, "top": s.top })
}
pub fn to_json(g: &Agg) -> Value {
    let mut seg = Map::new();
    for (f, m) in &g.seg {
        let mut o = Map::new();
        for (k, c) in m {
            o.insert(k.clone(), json!({ "n": c.n, "aApproved": c.a_approved, "bApproved": c.b_approved, "aLine": c.a_line, "bLine": c.b_line, "aEl": c.a_el, "bEl": c.b_el }));
        }
        seg.insert(f.clone(), Value::Object(o));
    }
    json!({ "n": g.n, "ms": g.ms, "a": side_json(&g.a), "b": side_json(&g.b), "ad": g.ad, "da": g.da, "changed": g.changed, "seg": seg })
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
        return if v.is_number() { V::F(i as f64) } else { V::s(&format!("Synthetic {}", i)) };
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
                    return V::F(if r.next() < 0.1 { (x + if r.next() < 0.5 { -1.0 } else { 1.0 }).max(0.0) } else { x });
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
        Value::Array(a) => V::A(Rc::new(a.iter().enumerate().map(|(k, x)| perturb(x, o.and_then(|o| o.as_array()).and_then(|oa| oa.get(k)), spread, r, i, key)).collect())),
        Value::Object(m) => V::O(Rc::new(m.iter().map(|(k, x)| {
            let other = match o { Some(Value::Object(om)) => om.get(k), Some(Value::Array(oa)) => k.parse::<usize>().ok().and_then(|n| oa.get(n)), _ => None };
            (Rc::from(k.as_str()), perturb(x, other, spread, r, i, k))
        }).collect())),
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
