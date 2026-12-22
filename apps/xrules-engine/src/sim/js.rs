//! Values with the JavaScript meaning the API's evaluator gives them (simulation batch path).
//!
//! The API decides a topic in JavaScript; a simulation decides the same topic here, so every coercion follows
//! JavaScript: loose `==`, `+` that joins text, `Number()` of text, truthiness, `String()` of numbers, and dates
//! (UTC milliseconds). Only what the topic evaluator can produce is modelled (no functions or classes).

use indexmap::IndexMap;
use serde_json::Value;
use std::rc::Rc;

pub type Obj = IndexMap<Rc<str>, V>;

#[derive(Clone, Debug)]
pub enum V {
    U,
    N,
    B(bool),
    F(f64),
    S(Rc<str>),
    A(Rc<Vec<V>>),
    O(Rc<Obj>),
    /// a Date: UTC milliseconds (NaN = invalid date)
    D(f64),
}

impl V {
    pub fn s(x: &str) -> V {
        V::S(Rc::from(x))
    }
    pub fn is_nullish(&self) -> bool {
        matches!(self, V::U | V::N)
    }
    pub fn truthy(&self) -> bool {
        match self {
            V::U | V::N => false,
            V::B(b) => *b,
            V::F(f) => *f != 0.0 && !f.is_nan(),
            V::S(s) => !s.is_empty(),
            _ => true,
        }
    }
    pub fn is_num(&self) -> bool {
        matches!(self, V::F(_))
    }
    pub fn as_str(&self) -> Option<&str> {
        if let V::S(s) = self {
            Some(s)
        } else {
            None
        }
    }
    /// `x === ''`
    pub fn is_empty_str(&self) -> bool {
        matches!(self, V::S(s) if s.is_empty())
    }
    /// a property: object key, array index, `length` of text and lists
    pub fn prop(&self, k: &str) -> V {
        match self {
            V::O(o) => o.get(k).cloned().unwrap_or(V::U),
            V::A(a) => {
                if k == "length" {
                    return V::F(a.len() as f64);
                }
                k.parse::<usize>()
                    .ok()
                    .and_then(|i| a.get(i).cloned())
                    .unwrap_or(V::U)
            }
            V::S(s) if k == "length" => V::F(s.encode_utf16().count() as f64),
            _ => V::U,
        }
    }
}

// ------------------------------------------------------------------ JSON in and out
pub fn from_json(v: &Value) -> V {
    match v {
        Value::Null => V::N,
        Value::Bool(b) => V::B(*b),
        Value::Number(n) => V::F(n.as_f64().unwrap_or(f64::NAN)),
        Value::String(s) => V::s(s),
        Value::Array(a) => V::A(Rc::new(a.iter().map(from_json).collect())),
        Value::Object(o) => V::O(Rc::new(
            o.iter()
                .map(|(k, x)| (Rc::from(k.as_str()), from_json(x)))
                .collect(),
        )),
    }
}
/// JSON.stringify's view: undefined keys are dropped, NaN/Infinity become null, dates become ISO text
pub fn to_json(v: &V) -> Value {
    match v {
        V::U | V::N => Value::Null,
        V::B(b) => Value::Bool(*b),
        V::F(f) => num_json(*f),
        V::S(s) => Value::String(s.to_string()),
        V::A(a) => Value::Array(a.iter().map(to_json).collect()),
        V::O(o) => Value::Object(
            o.iter()
                .filter(|(_, x)| !matches!(x, V::U))
                .map(|(k, x)| (k.to_string(), to_json(x)))
                .collect(),
        ),
        V::D(t) => {
            if t.is_nan() {
                Value::Null
            } else {
                Value::String(iso(*t))
            }
        }
    }
}
pub fn num_json(f: f64) -> Value {
    if !f.is_finite() {
        return Value::Null;
    }
    if f.fract() == 0.0 && f.abs() < 9.007e15 {
        return Value::from(f as i64);
    }
    serde_json::Number::from_f64(f)
        .map(Value::Number)
        .unwrap_or(Value::Null)
}

// ------------------------------------------------------------------ Number() and String()
fn js_trim(s: &str) -> &str {
    s.trim_matches(|c: char| c.is_whitespace() || c == '\u{feff}')
}
/// `Number(text)`
pub fn str_to_num(s: &str) -> f64 {
    let t = js_trim(s);
    if t.is_empty() {
        return 0.0;
    }
    match t {
        "Infinity" | "+Infinity" => return f64::INFINITY,
        "-Infinity" => return f64::NEG_INFINITY,
        _ => {}
    }
    let lower = t.to_ascii_lowercase();
    for (p, radix) in [("0x", 16), ("0o", 8), ("0b", 2)] {
        if let Some(r) = lower.strip_prefix(p) {
            return if !r.is_empty() && r.chars().all(|c| c.is_digit(radix)) {
                i64::from_str_radix(r, radix)
                    .map(|x| x as f64)
                    .unwrap_or(f64::NAN)
            } else {
                f64::NAN
            };
        }
    }
    // decimal literal: digits, one point, optional exponent (no "inf", "nan" or "1_000")
    let b = t.strip_prefix(['+', '-']).unwrap_or(t);
    let (mant, exp) = match b.find(['e', 'E']) {
        Some(i) => (&b[..i], Some(&b[i + 1..])),
        None => (b, None),
    };
    let mant_ok = !mant.is_empty()
        && mant != "."
        && mant.chars().all(|c| c.is_ascii_digit() || c == '.')
        && mant.matches('.').count() <= 1;
    let exp_ok = exp.map_or(true, |e| {
        let e = e.strip_prefix(['+', '-']).unwrap_or(e);
        !e.is_empty() && e.chars().all(|c| c.is_ascii_digit())
    });
    if mant_ok && exp_ok {
        t.parse::<f64>().unwrap_or(f64::NAN)
    } else {
        f64::NAN
    }
}
/// `Number(x)`
pub fn to_number(v: &V) -> f64 {
    match v {
        V::U => f64::NAN,
        V::N => 0.0,
        V::B(b) => {
            if *b {
                1.0
            } else {
                0.0
            }
        }
        V::F(f) => *f,
        V::S(s) => str_to_num(s),
        V::D(t) => *t,
        V::A(_) => str_to_num(&to_string(v)),
        V::O(_) => f64::NAN,
    }
}
/// `String(number)` as JavaScript writes it
pub fn num_to_string(f: f64) -> String {
    if f.is_nan() {
        return "NaN".into();
    }
    if f.is_infinite() {
        return if f > 0.0 {
            "Infinity".into()
        } else {
            "-Infinity".into()
        };
    }
    if f == 0.0 {
        return "0".into();
    }
    let a = f.abs();
    if (1e-6..1e21).contains(&a) {
        let s = format!("{}", f);
        return s;
    }
    // exponent form: 1e+21, 1.5e-7
    let s = format!("{:e}", f);
    match s.split_once('e') {
        Some((m, e)) => {
            let e: i32 = e.parse().unwrap_or(0);
            format!("{}e{}{}", m, if e >= 0 { "+" } else { "-" }, e.abs())
        }
        None => s,
    }
}
/// `String(x)`
pub fn to_string(v: &V) -> String {
    match v {
        V::U => "undefined".into(),
        V::N => "null".into(),
        V::B(b) => b.to_string(),
        V::F(f) => num_to_string(*f),
        V::S(s) => s.to_string(),
        V::A(a) => a
            .iter()
            .map(|x| {
                if x.is_nullish() {
                    String::new()
                } else {
                    to_string(x)
                }
            })
            .collect::<Vec<_>>()
            .join(","),
        V::O(_) => "[object Object]".into(),
        V::D(t) => {
            if t.is_nan() {
                "Invalid Date".into()
            } else {
                date_string(*t)
            }
        }
    }
}

// ------------------------------------------------------------------ operators
/// `a + b`
pub fn add(a: &V, b: &V) -> V {
    let pa = to_primitive(a);
    let pb = to_primitive(b);
    if matches!(pa, V::S(_)) || matches!(pb, V::S(_)) {
        let mut s = to_string(&pa);
        s.push_str(&to_string(&pb));
        return V::S(Rc::from(s));
    }
    V::F(to_number(&pa) + to_number(&pb))
}
/// ToPrimitive with the default hint (dates become text, lists and objects become text)
fn to_primitive(v: &V) -> V {
    match v {
        V::A(_) | V::O(_) | V::D(_) => V::S(Rc::from(to_string(v))),
        _ => v.clone(),
    }
}
/// ToPrimitive with the number hint (dates become their milliseconds)
fn to_prim_num(v: &V) -> V {
    match v {
        V::D(t) => V::F(*t),
        V::A(_) | V::O(_) => V::S(Rc::from(to_string(v))),
        _ => v.clone(),
    }
}
/// `a == b`
pub fn loose_eq(a: &V, b: &V) -> bool {
    match (a, b) {
        (V::U | V::N, V::U | V::N) => true,
        (V::U | V::N, _) | (_, V::U | V::N) => false,
        (V::F(x), V::F(y)) => x == y,
        (V::S(x), V::S(y)) => x == y,
        (V::B(x), V::B(y)) => x == y,
        (V::F(x), V::S(y)) => *x == str_to_num(y),
        (V::S(x), V::F(y)) => str_to_num(x) == *y,
        (V::B(_), _) => loose_eq(&V::F(to_number(a)), b),
        (_, V::B(_)) => loose_eq(a, &V::F(to_number(b))),
        (V::A(x), V::A(y)) => Rc::ptr_eq(x, y),
        (V::O(x), V::O(y)) => Rc::ptr_eq(x, y),
        (V::D(_), V::D(_)) => false,
        (V::A(_) | V::O(_) | V::D(_), _) => loose_eq(&to_primitive(a), b),
        (_, V::A(_) | V::O(_) | V::D(_)) => loose_eq(a, &to_primitive(b)),
    }
}
/// `a === b`
pub fn strict_eq(a: &V, b: &V) -> bool {
    match (a, b) {
        (V::U, V::U) | (V::N, V::N) => true,
        (V::F(x), V::F(y)) => x == y,
        (V::S(x), V::S(y)) => x == y,
        (V::B(x), V::B(y)) => x == y,
        (V::A(x), V::A(y)) => Rc::ptr_eq(x, y),
        (V::O(x), V::O(y)) => Rc::ptr_eq(x, y),
        _ => false,
    }
}
/// `a < b` and friends: `None` when the comparison is undefined (NaN)
pub fn less(a: &V, b: &V) -> Option<bool> {
    let pa = to_prim_num(a);
    let pb = to_prim_num(b);
    if let (V::S(x), V::S(y)) = (&pa, &pb) {
        return Some(x.encode_utf16().lt(y.encode_utf16()));
    }
    let (x, y) = (to_number(&pa), to_number(&pb));
    if x.is_nan() || y.is_nan() {
        None
    } else {
        Some(x < y)
    }
}
pub fn cmp(op: &str, a: &V, b: &V) -> bool {
    match op {
        "<" => less(a, b).unwrap_or(false),
        ">" => less(b, a).unwrap_or(false),
        "<=" => less(b, a).map(|x| !x).unwrap_or(false),
        ">=" => less(a, b).map(|x| !x).unwrap_or(false),
        _ => false,
    }
}
/// `Math.round`
pub fn js_round(x: f64) -> f64 {
    if !x.is_finite() {
        return x;
    }
    let r = x.floor();
    if x - r >= 0.5 {
        r + 1.0
    } else {
        r
    }
}

// ------------------------------------------------------------------ dates (UTC)
pub const DAY: f64 = 86_400_000.0;
fn days_from_civil(y: i64, m: i64, d: i64) -> i64 {
    let y = if m <= 2 { y - 1 } else { y };
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = y - era * 400;
    let mp = (m + 9) % 12;
    let doy = (153 * mp + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146097 + doe - 719468
}
/// `Date.UTC(y, m0, d)` with JavaScript's roll-over of months and days
pub fn utc(y: f64, m0: f64, d: f64) -> f64 {
    if !(y.is_finite() && m0.is_finite() && d.is_finite()) {
        return f64::NAN;
    }
    let (y, m0, d) = (y.trunc() as i64, m0.trunc() as i64, d.trunc() as i64);
    let ym = y + m0.div_euclid(12);
    let mn = m0.rem_euclid(12);
    let days = days_from_civil(ym, mn + 1, 1) + (d - 1);
    days as f64 * DAY
}
/// (year, month 0-11, day 1-31) of a UTC time
pub fn parts(t: f64) -> (i64, i64, i64) {
    let z = (t / DAY).floor() as i64 + 719468;
    let era = if z >= 0 { z } else { z - 146096 } / 146097;
    let doe = z - era * 146097;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    (if m <= 2 { y + 1 } else { y }, m - 1, d)
}
pub fn iso(t: f64) -> String {
    let (y, m, d) = parts(t);
    let ms = t.rem_euclid(DAY) as i64;
    format!(
        "{:04}-{:02}-{:02}T{:02}:{:02}:{:02}.{:03}Z",
        y,
        m + 1,
        d,
        ms / 3_600_000,
        (ms / 60_000) % 60,
        (ms / 1000) % 60,
        ms % 1000
    )
}
fn date_string(t: f64) -> String {
    // the container runs in UTC: "Wed Jan 15 2025 00:00:00 GMT+0000 (Coordinated Universal Time)"
    const WD: [&str; 7] = ["Thu", "Fri", "Sat", "Sun", "Mon", "Tue", "Wed"];
    const MO: [&str; 12] = [
        "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
    ];
    let (y, m, d) = parts(t);
    let ms = t.rem_euclid(DAY) as i64;
    let wd = ((t / DAY).floor() as i64).rem_euclid(7) as usize;
    format!(
        "{} {} {:02} {:04} {:02}:{:02}:{:02} GMT+0000 (Coordinated Universal Time)",
        WD[wd],
        MO[m as usize],
        d,
        y,
        ms / 3_600_000,
        (ms / 60_000) % 60,
        (ms / 1000) % 60
    )
}
/// `toDate`: 20250115, "2025-01-15…", "15/1/2025" or a date; None when it is not one
pub fn to_date(v: &V) -> Option<f64> {
    match v {
        V::D(t) => {
            if t.is_nan() {
                None
            } else {
                Some(*t)
            }
        }
        V::U | V::N => None,
        _ => {
            let s0 = to_string(v);
            let s = js_trim(&s0);
            if s.is_empty() {
                return None;
            }
            let b = s.as_bytes();
            let dig = |r: std::ops::Range<usize>| -> Option<f64> {
                let x = s.get(r)?;
                if x.bytes().all(|c| c.is_ascii_digit()) {
                    x.parse().ok()
                } else {
                    None
                }
            };
            if b.len() == 8 && b.iter().all(|c| c.is_ascii_digit()) {
                let t = utc(dig(0..4)?, dig(4..6)? - 1.0, dig(6..8)?);
                return if t.is_nan() { None } else { Some(t) };
            }
            if b.len() >= 10 && b[4] == b'-' && b[7] == b'-' {
                if let (Some(y), Some(m), Some(d)) = (dig(0..4), dig(5..7), dig(8..10)) {
                    let t = utc(y, m - 1.0, d);
                    return if t.is_nan() { None } else { Some(t) };
                }
            }
            let p: Vec<&str> = s.split('/').collect();
            if p.len() == 3
                && (1..=2).contains(&p[0].len())
                && (1..=2).contains(&p[1].len())
                && p[2].len() == 4
                && p.iter().all(|x| x.bytes().all(|c| c.is_ascii_digit()))
            {
                return Some(utc(
                    p[2].parse().ok()?,
                    p[1].parse::<f64>().ok()? - 1.0,
                    p[0].parse().ok()?,
                ));
            }
            None
        }
    }
}
