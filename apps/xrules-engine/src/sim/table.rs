//! Decision tables with "or" groups, reason codes and the policy cell language, as the API's evaluator runs them
//! (apps/xrules-backend/src/services/table-eval.ts `evaluateTable` / `matchCell`). Cells are read once when the plan
//! is loaded; a formula inside a cell arrives already compiled by the API.

use super::expr::{self, Flavor, Scope, E};
use super::js::{self, Obj, V};
use regex::Regex;
use serde_json::Value;
use std::collections::HashMap;
use std::rc::Rc;
use std::sync::OnceLock;

fn re(p: &str) -> Regex {
    Regex::new(p).unwrap()
}
macro_rules! rx {
    ($name:ident, $p:expr) => {
        fn $name() -> &'static Regex {
            static R: OnceLock<Regex> = OnceLock::new();
            R.get_or_init(|| re($p))
        }
    };
}
rx!(rx_ci, r"(?i)^(!?C IN|!?C TXT)\s*([\s\S]*)$");
rx!(
    rx_within,
    r"(?i)^WITHIN\s+(?:(DAY|MONTH|YEAR)S?\s+)?(-?\d+(?:\.\d+)?)\s*(?:(DAY|MONTH|YEAR)S?)?$"
);
rx!(
    rx_since,
    r"(?i)^SINCE\s+(DAY|MONTH|YEAR)S?\s*(>=|<=|!=|>|<|=)\s*(-?\d+(?:\.\d+)?)$"
);
// a text that lists codes ("M002:M003", "TH, SG"); an address or a sentence has commas and colons too
rx!(rx_code, r"^[\p{L}\p{M}\p{N}_.\-]*$");
rx!(rx_starts, r"(?i)^STARTS\s*([\s\S]*)$");
rx!(
    rx_btw,
    r"(?i)^(!?BTW(?:\s+LO|\s+RO)?)\s*([\s\S]*?)\s+AND\s*([\s\S]*)$"
);
rx!(
    rx_op,
    r"(?i)^(>=|<=|!=|>|<|=|!IN(?-u:\b)|IN(?-u:\b))\s*([\s\S]*)$"
);
rx!(rx_rel, r"^(\d+)\s*(day|week|month|year)s?\s+ago$");
rx!(rx_rel_in, r"^in\s+(\d+)\s*(day|week|month|year)s?$");
rx!(rx_formula1, r"[*/+×÷()^]|\s-\s");
rx!(rx_formula2, r"^[A-Z_]+\(");
rx!(rx_letter, r"[A-Za-z_]");
rx!(
    rx_cell_day,
    r"^(?:[0-9]{8}|[0-9]{4}-[0-9]{2}-[0-9]{2}|[0-9]{1,2}/[0-9]{1,2}/[0-9]{4})$"
);
rx!(
    rx_plain_number,
    r"^-?(?:0|[1-9]\d{0,2}(?:,\d{3})+|[1-9]\d*)(?:\.\d+)?$|^-?0?\.\d+$"
);

/// table-eval `textHas`: does a text contain another, one of its items when it lists codes, else a part of it
pub fn text_has(text: &str, want: &str) -> bool {
    let between = |c: char| c == ':' || c == ',';
    let want = if text.contains(between) {
        want.trim()
    } else {
        want
    };
    if text.contains(between) && !want.contains(|c: char| between(c) || c.is_whitespace()) {
        let items: Vec<&str> = text.split(between).map(|x| x.trim()).collect();
        if items.iter().all(|x| rx_code().is_match(x)) {
            return items.contains(&want);
        }
    }
    text.contains(want)
}

/// table-eval `num`: blank is not a number; commas are dropped
pub fn tnum(v: &V) -> f64 {
    match v {
        V::U | V::N => f64::NAN,
        V::S(s) if s.is_empty() => f64::NAN,
        _ => js::str_to_num(&js::to_string(v).replace(',', "")),
    }
}
fn tnum_s(s: &str) -> f64 {
    if s.is_empty() {
        f64::NAN
    } else {
        js::str_to_num(&s.replace(',', ""))
    }
}
fn unq(s: &str) -> String {
    let t = s.trim();
    let t = t.strip_prefix(['"', '\'']).unwrap_or(t);
    t.strip_suffix(['"', '\'']).unwrap_or(t).to_string()
}
fn list(s: &str) -> Vec<String> {
    let t = s.strip_prefix('[').unwrap_or(s);
    let t = t.strip_suffix(']').unwrap_or(t);
    t.split(',').map(unq).filter(|x| !x.is_empty()).collect()
}
/// table-eval `dayOf`: the day a value names, none when it is no day of the calendar (99999999 is an amount)
pub fn day_of(v: &V) -> Option<f64> {
    let d = js::to_date(v)?;
    if matches!(v, V::D(_)) {
        return Some(d);
    }
    let s = js::to_string(v);
    let s = s.trim();
    let ymd: String = if s.contains('/') {
        s.split('/').rev().map(|x| format!("{:0>2}", x)).collect()
    } else {
        s.replace('-', "").chars().take(8).collect()
    };
    let (y, m, day) = js::parts(d);
    (format!("{:04}{:02}{:02}", y, m + 1, day) == ymd).then_some(d)
}
/// The first and the last day something holds, both included, in UTC milliseconds; None = no such day
pub type Span = (Option<f64>, Option<f64>);
/// effective.ts `inForce`
pub fn in_force(span: &Span, today: f64) -> bool {
    let early = span.0.is_some_and(|d| today < d);
    let over = span.1.is_some_and(|d| today >= d + js::DAY);
    !early && !over
}
/// table-eval `cellDay`: the day written in a condition; a date with a time stays text
fn cell_day(s: &str) -> Option<f64> {
    let t = unq(s);
    if rx_cell_day().is_match(&t) {
        day_of(&V::s(&t))
    } else {
        None
    }
}
fn same(a: &V, b: &str) -> bool {
    if let Some(d) = cell_day(b) {
        if let Some(x) = day_of(a) {
            return x == d;
        }
    }
    let n = tnum_s(b);
    if a.is_num() || (!n.is_nan() && !tnum(a).is_nan() && !matches!(a, V::B(_))) {
        tnum(a) == n
    } else {
        js::to_string(a) == unq(b)
    }
}
pub fn blank(c: &Value) -> bool {
    match c {
        Value::Null => true,
        Value::String(s) => matches!(s.trim().to_lowercase().as_str(), "" | "-" | "any"),
        _ => false,
    }
}
pub fn is_else(c: &Value) -> bool {
    matches!(c, Value::String(s) if matches!(s.trim().to_lowercase().as_str(), "else" | "_else_"))
}
/// expr.ts `asWordValue`
pub fn as_word_value(v: V, ty: Option<&str>) -> V {
    let numeric = matches!(
        ty,
        Some("number" | "money" | "integer" | "decimal" | "percent")
    );
    if numeric {
        return match &v {
            V::U | V::N => V::F(0.0),
            V::S(s) if s.is_empty() => V::F(0.0),
            V::S(s) => {
                let n = expr::num(&V::s(s));
                if n.is_nan() {
                    v
                } else {
                    V::F(n)
                }
            }
            _ => v,
        };
    }
    if matches!(ty, Some(t) if t != "text") {
        return v;
    }
    if let V::S(s) = &v {
        let t = s.trim();
        if rx_plain_number().is_match(t) && t.chars().filter(|c| c.is_ascii_digit()).count() <= 15 {
            return V::F(js::str_to_num(&t.replace(',', "")));
        }
    }
    v
}
/// "today", "180 days ago", "in 2 months"
fn rel_date(s: &str) -> Option<(i64, char)> {
    let t = s.trim().to_lowercase();
    if t == "today" {
        return Some((0, 'd'));
    }
    let (m, sign) = if let Some(m) = rx_rel().captures(&t) {
        (m, -1)
    } else if let Some(m) = rx_rel_in().captures(&t) {
        (m, 1)
    } else {
        return None;
    };
    let n: i64 = m[1].parse().ok()?;
    Some((sign * n, m[2].chars().next().unwrap()))
}
fn rel_to_time(r: (i64, char), today: f64) -> f64 {
    let (y, mo, d) = js::parts(today);
    let (n, u) = r;
    match u {
        'd' => today + n as f64 * js::DAY,
        'w' => today + 7.0 * n as f64 * js::DAY,
        'm' => js::utc(y as f64, (mo + n) as f64, d as f64),
        _ => js::utc((y + n) as f64, mo as f64, d as f64),
    }
}
pub fn is_formula_arg(arg: &str, op: &str) -> bool {
    let a = arg.trim();
    if a.is_empty() || !tnum_s(a).is_nan() || rel_date(a).is_some() {
        return false;
    }
    rx_formula1().is_match(a)
        || rx_formula2().is_match(a)
        || (matches!(op, ">" | ">=" | "<" | "<=") && rx_letter().is_match(a))
}

/// A cell read once.
#[derive(Debug)]
pub enum Cell {
    Any,
    Raw(Value),
    CIn {
        neg: bool,
        want: String,
        text: bool,
    },
    Within {
        unit: char,
        n: f64,
    },
    Since {
        unit: char,
        rest: Box<Cell>,
    },
    Starts(String),
    /// a cell whose list form differs ("!= x" over a list is "none is x")
    Text {
        s: String,
        kind: Box<Kind>,
        pos: Option<Box<Cell>>,
        neg: bool,
        nullish: bool,
    },
}
#[derive(Debug)]
pub enum Kind {
    Null,
    NotNull,
    Btw {
        op: String,
        a: f64,
        b: f64,
        days: Option<(f64, f64)>,
    },
    Eq {
        neg: bool,
        arg: String,
        f: Option<E>,
    },
    In {
        neg: bool,
        items: Vec<String>,
    },
    Rel {
        op: String,
        arg: String,
        rel: Option<(i64, char)>,
        f: Option<E>,
        day: Option<f64>,
        n: f64,
    },
    Same(String),
}

pub struct Ctx<'a> {
    pub formulas: &'a HashMap<String, E>,
}

pub fn parse_cell(c: &Value, fx: &HashMap<String, E>) -> Result<Cell, String> {
    if blank(c) || is_else(c) {
        return Ok(Cell::Any);
    }
    let s = match c {
        Value::String(s) => s.trim().to_string(),
        _ => return Ok(Cell::Raw(c.clone())),
    };
    parse_text(&s, fx)
}
fn parse_text(s: &str, fx: &HashMap<String, E>) -> Result<Cell, String> {
    let u = s.to_uppercase();
    if let Some(m) = rx_ci().captures(s) {
        let k = m[1].to_uppercase();
        let w = m[2].trim();
        let w = if (w.starts_with('"') && w.ends_with('"') && w.len() >= 2)
            || (w.starts_with('\'') && w.ends_with('\'') && w.len() >= 2)
        {
            &w[1..w.len() - 1]
        } else {
            w
        };
        return Ok(Cell::CIn {
            neg: k.starts_with('!'),
            want: w.to_lowercase(),
            text: k.ends_with("TXT"),
        });
    }
    if let Some(m) = rx_within().captures(s) {
        let unit = m
            .get(1)
            .or(m.get(3))
            .map(|x| x.as_str().to_uppercase())
            .unwrap_or_else(|| "DAY".into());
        return Ok(Cell::Within {
            unit: unit.chars().next().unwrap(),
            n: m[2].parse().unwrap_or(f64::NAN),
        });
    }
    if let Some(m) = rx_since().captures(s) {
        let rest = parse_text(&format!("{} {}", &m[2], &m[3]), fx)?;
        return Ok(Cell::Since {
            unit: m[1].to_uppercase().chars().next().unwrap(),
            rest: Box::new(rest),
        });
    }
    if let Some(m) = rx_starts().captures(s) {
        let w = m[1].trim();
        let w = if (w.starts_with('"') && w.ends_with('"') && w.len() >= 2)
            || (w.starts_with('\'') && w.ends_with('\'') && w.len() >= 2)
        {
            &w[1..w.len() - 1]
        } else {
            w
        };
        return Ok(Cell::Starts(w.to_lowercase()));
    }
    if s.to_uppercase().starts_with("GROUP:") || s.contains("GROUP:") {
        return Err("value-set groups are not in the batch path".into());
    }
    let nullish = u == "NULL" || u == "!NULL" || u == "NOT NULL";
    let neg = {
        let l = s.to_lowercase();
        l.starts_with("!=") || l.starts_with("!in")
    };
    // over a list: "!= x" / "!IN a,b" ask whether none of the items is
    let pos = if neg && !nullish {
        let p = if s.starts_with("!=") {
            format!("={}", &s[2..])
        } else {
            format!("IN{}", &s[3..])
        };
        Some(Box::new(parse_text(&p, fx)?))
    } else {
        None
    };
    let kind = if u == "NULL" {
        Kind::Null
    } else if u == "!NULL" || u == "NOT NULL" {
        Kind::NotNull
    } else if let Some(m) = rx_btw().captures(s) {
        Kind::Btw {
            op: m[1]
                .to_uppercase()
                .split_whitespace()
                .collect::<Vec<_>>()
                .join(" "),
            a: tnum_s(&m[2]),
            b: tnum_s(&m[3]),
            days: cell_day(&m[2]).zip(cell_day(&m[3])),
        }
    } else if let Some(m) = rx_op().captures(s) {
        let op = m[1].to_uppercase();
        let arg = m[2].to_string();
        let formula = |op: &str| -> Result<Option<E>, String> {
            if is_formula_arg(&arg, op) {
                fx.get(arg.as_str())
                    .cloned()
                    .map(Some)
                    .ok_or_else(|| format!("no compiled formula for \"{}\"", arg))
            } else {
                Ok(None)
            }
        };
        match op.as_str() {
            "=" | "!=" => Kind::Eq {
                neg: op == "!=",
                f: formula(&op)?,
                arg,
            },
            "IN" | "!IN" => Kind::In {
                neg: op == "!IN",
                items: list(&arg),
            },
            _ => Kind::Rel {
                rel: rel_date(&arg),
                f: formula(&op)?,
                day: cell_day(&arg),
                n: tnum_s(&arg),
                op,
                arg,
            },
        }
    } else {
        Kind::Same(s.to_string())
    };
    Ok(Cell::Text {
        s: s.to_string(),
        kind: Box::new(kind),
        pos,
        neg,
        nullish,
    })
}

/// the scope a formula in a cell reads: the table's input (words read as word values)
pub struct CellScope<'a> {
    pub input: &'a Obj,
    pub today: f64,
}
pub fn getter(o: &Obj, p: &str) -> V {
    if let Some(v) = o.get(p) {
        return v.clone();
    }
    let mut it = p.split('.');
    let first = it.next().unwrap_or("");
    let mut cur = o.get(first).cloned().unwrap_or(V::U);
    for k in it {
        if cur.is_nullish() {
            return V::U;
        }
        cur = cur.prop(k);
    }
    cur
}
impl<'a> Scope for CellScope<'a> {
    fn get(&self, p: &str) -> V {
        as_word_value(getter(self.input, p), None)
    }
    fn date(&self, p: &str) -> V {
        getter(self.input, p)
    }
    fn blank(&self, p: &str) -> bool {
        let x = getter(self.input, p);
        x.is_nullish() || x.is_empty_str() || matches!(x, V::F(f) if f.is_nan())
    }
    fn today(&self) -> f64 {
        self.today
    }
}
fn formula_value(e: &E, sc: &CellScope) -> V {
    expr::eval(e, sc, Flavor::Cell)
}
fn ago(unit: char, actual: &V, sc: &CellScope) -> Option<f64> {
    match unit {
        'D' => expr::days(sc, actual, &V::U),
        'M' => expr::months(sc, actual, &V::U),
        _ => expr::months(sc, actual, &V::U).map(|m| (m / 12.0).floor()),
    }
}

pub fn match_cell(c: &Cell, actual: &V, sc: &CellScope) -> bool {
    match c {
        Cell::Any => true,
        Cell::Raw(v) => {
            let cv = js::from_json(v);
            js::strict_eq(actual, &cv) || js::to_string(actual) == js::to_string(&cv)
        }
        Cell::CIn { neg, want, text } => {
            let has = if want.is_empty() {
                false
            } else {
                match actual {
                    V::A(xs) => xs.iter().any(|x| {
                        (if x.is_nullish() {
                            String::new()
                        } else {
                            js::to_string(x)
                        })
                        .trim()
                        .to_lowercase()
                            == *want
                    }),
                    V::S(s) if !*text && (s.contains(':') || s.contains(',')) => s
                        .split([':', ','])
                        .any(|x| x.trim().to_lowercase() == *want),
                    x => text_has(
                        &(if x.is_nullish() {
                            String::new()
                        } else {
                            js::to_string(x)
                        })
                        .to_lowercase(),
                        want,
                    ),
                }
            };
            if *neg {
                !has
            } else {
                has
            }
        }
        Cell::Within { unit, n } if !matches!(actual, V::A(_)) => match ago(*unit, actual, sc) {
            Some(a) => a >= 0.0 && a <= *n,
            None => false,
        },
        Cell::Since { unit, rest } if !matches!(actual, V::A(_)) => match ago(*unit, actual, sc) {
            Some(a) => match_cell(rest, &V::F(a), sc),
            None => false,
        },
        Cell::Starts(w) => {
            !w.is_empty()
                && (if actual.is_nullish() {
                    String::new()
                } else {
                    js::to_string(actual)
                })
                .to_lowercase()
                .starts_with(w.as_str())
        }
        Cell::Within { .. } | Cell::Since { .. } => {
            // over a list: any item
            if let V::A(xs) = actual {
                xs.iter().any(|x| match_cell(c, x, sc))
            } else {
                false
            }
        }
        Cell::Text {
            s,
            kind,
            pos,
            neg,
            nullish,
        } => {
            // a list (the reasons so far): "is" / "is one of" hold when any item does, "is not" when none does
            if let V::A(xs) = actual {
                if !*nullish {
                    let p: &Cell = pos.as_deref().unwrap_or(c);
                    let any = xs.iter().any(|x| match_cell(p, x, sc));
                    return if *neg { !any } else { any };
                }
            }
            let empty = match actual {
                V::U | V::N => true,
                V::S(x) => x.is_empty(),
                V::A(x) => x.is_empty(),
                // what came to no number goes to a caller as blank
                V::F(x) => x.is_nan(),
                _ => false,
            };
            match kind.as_ref() {
                Kind::Null => empty,
                Kind::NotNull => !empty,
                Kind::Btw { op, a, b, days } => {
                    let day = days.and_then(|(a, b)| day_of(actual).map(|v| (v, a, b)));
                    let (v, a, b) = day.unwrap_or_else(|| (tnum(actual), *a, *b));
                    if v.is_nan() {
                        return op.starts_with('!');
                    }
                    let inside = match op.trim_start_matches('!') {
                        "BTW LO" => v > a && v <= b,
                        "BTW RO" => v >= a && v < b,
                        _ => v >= a && v <= b,
                    };
                    if op.starts_with('!') {
                        !inside
                    } else {
                        inside
                    }
                }
                Kind::Eq { neg, arg, f } => {
                    let hit = match f {
                        // a formula that comes to nothing is its own text ("m^2")
                        Some(e) => match formula_value(e, sc) {
                            V::U => same(actual, arg),
                            V::F(n) if n.is_nan() => same(actual, arg),
                            v => same(actual, &js::to_string(&v)),
                        },
                        None => same(actual, arg),
                    };
                    if *neg {
                        !hit
                    } else {
                        hit
                    }
                }
                Kind::In { neg, items } => {
                    let hit = items.iter().any(|x| same(actual, x));
                    if *neg {
                        !hit
                    } else {
                        // "In progress" as a text
                        hit || matches!(actual, V::S(x) if x.as_ref() == s.as_str())
                    }
                }
                Kind::Rel {
                    op, rel, f, day, n, ..
                } => {
                    let made = f.as_ref().map(|e| formula_value(e, sc));
                    let mut rd = rel.map(|r| rel_to_time(r, sc.today));
                    if let (None, Some(V::D(t))) = (rd, &made) {
                        rd = Some(*t);
                    }
                    // a formula that names a date gives its text: a day all the same
                    let named = day.or_else(|| match (&made, f) {
                        (Some(v @ V::S(_)), Some(e)) if expr::names_date(e) => day_of(v),
                        _ => None,
                    });
                    let days = match (rd, named) {
                        (Some(y), _) => match js::to_date(actual) {
                            Some(x) => Some((x, y)),
                            None => return false,
                        },
                        (None, Some(y)) => day_of(actual).map(|x| (x, y)),
                        _ => None,
                    };
                    if let Some((x, y)) = days {
                        return match op.as_str() {
                            ">" => x > y,
                            ">=" => x >= y,
                            "<" => x < y,
                            _ => x <= y,
                        };
                    }
                    let mut a = *n;
                    if a.is_nan() {
                        if let Some(v) = &made {
                            a = tnum(v);
                        }
                    }
                    let v = tnum(actual);
                    if v.is_nan() || a.is_nan() {
                        return false;
                    }
                    match op.as_str() {
                        ">" => v > a,
                        ">=" => v >= a,
                        "<" => v < a,
                        _ => v <= a,
                    }
                }
                Kind::Same(x) => same(actual, x),
            }
        }
    }
}

// ------------------------------------------------------------------ lines and the table
#[derive(Debug)]
pub struct Cond {
    pub name: String,
    pub cell: Cell,
    /// "count:" / "any:" / "all:" with WHERE parts, or two lists read side by side
    pub list: Option<ListCond>,
}
#[derive(Debug)]
pub struct ListCond {
    pub kind: String,
    pub path: String,
    pub conds: Vec<(String, Cell)>,
    pub count: Cell,
    pub is_where: bool,
}
#[derive(Debug)]
pub struct Group {
    pub any: bool,
    pub cells: Vec<Cond>,
}
#[derive(Debug)]
pub struct Row {
    pub groups: Vec<Group>,
    pub outputs: Vec<Value>,
    pub reasons: Vec<String>,
    pub clear: Vec<String>,
    pub decision: Option<String>,
    pub is_else: bool,
    pub span: Span,
}
impl Row {
    /// a line outside its days is as if it were not in the table
    fn on(&self, today: f64) -> bool {
        in_force(&self.span, today)
    }
}
/// One end of the days a line holds (effective.ts): none when it is blank, an error when it is no date
fn day_at(line: &Value, key: &str) -> Result<Option<f64>, String> {
    let v = match line.get(key) {
        None | Some(Value::Null) => return Ok(None),
        Some(v) => js::from_json(v),
    };
    if js::to_string(&v).trim().is_empty() {
        return Ok(None);
    }
    match day_of(&v) {
        Some(d) => Ok(Some(d)),
        None => Err(format!("\"{}\" is not a date", js::to_string(&v))),
    }
}
pub struct Table {
    pub outs: Vec<String>,
    pub policy: String,
    pub first: bool,
    pub rows: Vec<Row>,
    pub uses_reasons: bool,
    /// a plain table: refused as the API refuses it (execute.service.ts `executeDmnLocally`), blank Else results are null
    pub strict: bool,
    pub results: HashMap<String, (E, bool)>,
}

fn cond_of(name: &str, cell: &Value, fx: &HashMap<String, E>) -> Result<Cond, String> {
    if name.contains("[]") || name.starts_with('@') {
        return Err("lists with [] and aggregates are not in the batch path".into());
    }
    let (q, path) = match name.split_once(':') {
        Some((k, p)) if matches!(k, "any" | "all" | "count") => {
            (Some(k.to_string()), p.to_string())
        }
        _ => (None, name.to_string()),
    };
    let text = match cell {
        Value::String(s) => s.clone(),
        Value::Null => String::new(),
        x => x.to_string(),
    };
    let where_ = regex_where().is_match(&text);
    if let Some(k) = &q {
        if k == "count" || where_ || path.contains('+') {
            let (conds, count) = if where_ {
                where_parts(&text)
            } else {
                (
                    vec![],
                    if k == "count" {
                        text.clone()
                    } else {
                        String::new()
                    },
                )
            };
            let conds = conds
                .into_iter()
                .map(|(f, c)| Ok((f, parse_text(c.trim(), fx)?)))
                .collect::<Result<Vec<_>, String>>()?;
            let count = parse_text(
                if count.is_empty() {
                    "> 0"
                } else {
                    count.trim()
                },
                fx,
            )?;
            return Ok(Cond {
                name: name.into(),
                cell: Cell::Any,
                list: Some(ListCond {
                    kind: k.clone(),
                    path,
                    conds,
                    count,
                    is_where: where_,
                }),
            });
        }
        // any:/all: over a plain list word
        return Ok(Cond {
            name: name.into(),
            cell: parse_cell(cell, fx)?,
            list: Some(ListCond {
                kind: k.clone(),
                path,
                conds: vec![],
                count: Cell::Any,
                is_where: false,
            }),
        });
    }
    Ok(Cond {
        name: name.into(),
        cell: parse_cell(cell, fx)?,
        list: None,
    })
}
fn regex_where() -> &'static Regex {
    static R: OnceLock<Regex> = OnceLock::new();
    R.get_or_init(|| re(r"(?i)^\s*WHERE\b"))
}
fn where_parts(cell: &str) -> (Vec<(String, String)>, String) {
    static W: OnceLock<Regex> = OnceLock::new();
    let body = W
        .get_or_init(|| re(r"(?i)^WHERE\b\s*"))
        .replace(cell.trim(), "")
        .to_string();
    let mut conds = vec![];
    let mut count = String::new();
    static C: OnceLock<Regex> = OnceLock::new();
    static Q: OnceLock<Regex> = OnceLock::new();
    static S: OnceLock<Regex> = OnceLock::new();
    for part in body.split(';').map(|x| x.trim()).filter(|x| !x.is_empty()) {
        if let Some(m) = C
            .get_or_init(|| re(r"(?i)^COUNT\s*([\s\S]*)$"))
            .captures(part)
        {
            count = m[1].trim().to_string();
            continue;
        }
        let m = Q
            .get_or_init(|| re(r#"^"([^"]+)"\s*([\s\S]*)$"#))
            .captures(part)
            .or_else(|| S.get_or_init(|| re(r"^(\S+)\s*([\s\S]*)$")).captures(part));
        if let Some(m) = m {
            conds.push((m[1].to_string(), m[2].to_string()));
        }
    }
    (conds, count)
}

impl Table {
    pub fn load(
        def: &Value,
        formulas: &HashMap<String, E>,
        results: HashMap<String, (E, bool)>,
    ) -> Result<Table, String> {
        if def
            .get("perItem")
            .and_then(|p| p.get("list"))
            .map_or(false, |l| !l.is_null())
        {
            return Err("tables run per list item are not in the batch path".into());
        }
        let arr = |v: Option<&Value>| v.and_then(|x| x.as_array()).cloned().unwrap_or_default();
        let cols: Vec<String> = arr(def.get("inputs"))
            .iter()
            .map(|c| {
                c.get("name")
                    .and_then(|n| n.as_str())
                    .unwrap_or("")
                    .to_string()
            })
            .collect();
        let outs: Vec<String> = arr(def.get("outputs"))
            .iter()
            .map(|c| {
                c.get("name")
                    .map(|n| js::to_string(&js::from_json(n)))
                    .unwrap_or_default()
            })
            .collect();
        let policy = def
            .get("hitPolicy")
            .and_then(|p| p.as_str())
            .unwrap_or("STANDARD")
            .to_uppercase();
        let first = matches!(policy.as_str(), "FIRST" | "FIRST_MATCH" | "UNIQUE" | "ANY");
        let mut rows = vec![];
        let mut uses_reasons = false;
        let strict = def.get("strict").and_then(|s| s.as_bool()) == Some(true);
        for r in arr(def.get("rules")) {
            let inputs = arr(r.get("inputs"));
            let is_else_row = inputs.iter().any(is_else);
            let mut main = Group {
                any: r.get("match").and_then(|m| m.as_str()) == Some("any"),
                cells: vec![],
            };
            for (i, c) in cols.iter().enumerate() {
                let cell = inputs.get(i).cloned().unwrap_or(Value::Null);
                if blank(&cell) || is_else(&cell) {
                    continue;
                }
                main.cells.push(cond_of(c, &cell, formulas)?);
            }
            for m in arr(r.get("more")) {
                let name = m
                    .get("name")
                    .map(|n| js::to_string(&js::from_json(n)))
                    .unwrap_or_default();
                let cell = m.get("cell").cloned().unwrap_or(Value::Null);
                if name.is_empty() || name == "undefined" || blank(&cell) {
                    continue;
                }
                main.cells.push(cond_of(&name, &cell, formulas)?);
            }
            let mut groups = vec![];
            if !main.cells.is_empty() {
                groups.push(main);
            }
            for g in arr(r.get("or")) {
                let mut gg = Group {
                    any: g.get("match").and_then(|m| m.as_str()) == Some("any"),
                    cells: vec![],
                };
                if let Some(w) = g.get("when").and_then(|w| w.as_object()) {
                    for (name, cell) in w {
                        if blank(cell) {
                            continue;
                        }
                        gg.cells.push(cond_of(name, cell, formulas)?);
                    }
                }
                if !gg.cells.is_empty() {
                    groups.push(gg);
                }
            }
            let strs = |k: &str| {
                arr(r.get(k))
                    .iter()
                    .map(|x| js::to_string(&js::from_json(x)))
                    .collect::<Vec<_>>()
            };
            let reasons = strs("reasons");
            let clear = strs("clear");
            let decision = r
                .get("decision")
                .and_then(|d| d.as_str())
                .map(|d| d.trim().to_string())
                .filter(|d| !d.is_empty());
            if !reasons.is_empty() || !clear.is_empty() || decision.is_some() {
                uses_reasons = true;
            }
            rows.push(Row {
                groups,
                outputs: arr(r.get("outputs")),
                reasons,
                clear,
                decision,
                is_else: is_else_row,
                span: (day_at(&r, "validFrom")?, day_at(&r, "validTo")?),
            });
        }
        Ok(Table {
            outs,
            policy,
            first,
            rows,
            uses_reasons,
            strict,
            results,
        })
    }

    fn result_value(&self, cell: &Value, sc: &CellScope) -> V {
        let s = match cell {
            Value::String(s) => s,
            _ => return js::from_json(cell),
        };
        let t = s.trim();
        if t.is_empty() || !tnum_s(t).is_nan() {
            return js::from_json(cell);
        }
        if t.len() >= 2
            && ((t.starts_with('"') && t.ends_with('"') && !t[1..t.len() - 1].contains('"'))
                || (t.starts_with('\'') && t.ends_with('\'') && !t[1..t.len() - 1].contains('\'')))
        {
            return V::s(&t[1..t.len() - 1]);
        }
        match self.results.get(t) {
            // the API decided it is a plain value (no word, no formula)
            None => js::from_json(cell),
            Some((e, names_word)) => {
                let v = formula_value(e, sc);
                if matches!(v, V::U) || matches!(v, V::F(f) if f.is_nan()) {
                    if *names_word {
                        V::N
                    } else {
                        js::from_json(cell)
                    }
                } else {
                    v
                }
            }
        }
    }
    fn value(&self, r: &Row, sc: &CellScope) -> Obj {
        let mut o = Obj::new();
        for (i, n) in self.outs.iter().enumerate() {
            let c = r.outputs.get(i).cloned().unwrap_or(Value::Null);
            if matches!(&c, Value::Null) || matches!(&c, Value::String(s) if s.trim().is_empty()) {
                if self.strict && r.is_else {
                    o.insert(Rc::from(n.as_str()), V::N);
                }
                continue;
            }
            let v = self.result_value(&c, sc);
            o.insert(Rc::from(n.as_str()), v);
        }
        o
    }

    /// None: a strict table that is refused (the step fails and sets nothing)
    /// a line that gets to a field the row does not hold, or lines that disagree under UNIQUE / ANY
    fn refused(&self, input: &Obj, sc: &CellScope) -> bool {
        let mut hits: Vec<V> = vec![];
        for r in self.rows.iter().filter(|r| !r.is_else && r.on(sc.today)) {
            let mut ok = true;
            for c in r.groups.iter().flat_map(|g| &g.cells) {
                let v = getter(input, &c.name);
                let asks_blank = matches!(&c.cell, Cell::Text { nullish: true, .. });
                if matches!(v, V::U) && !asks_blank {
                    return true;
                }
                if !match_cell(&c.cell, &v, sc) {
                    ok = false;
                    break;
                }
            }
            if ok && matches!(self.policy.as_str(), "UNIQUE" | "ANY") {
                hits.push(V::O(Rc::new(self.value(r, sc))));
            }
        }
        let text = |v: &V| js::to_json(v).to_string();
        (self.policy == "UNIQUE" && hits.len() > 1)
            || hits.iter().any(|h| text(h) != text(&hits[0]))
    }

    pub fn evaluate(&self, input: &Obj, today: f64, cat: &super::topic::Catalogue) -> Option<V> {
        let sc = CellScope { input, today };
        let else_row = self.rows.iter().position(|r| r.is_else && r.on(today));
        if self.strict && self.refused(input, &sc) {
            return None;
        }
        let mut hits: Vec<usize> = vec![];
        let mut all: Vec<V> = vec![];
        let eval_all = self.policy == "EVALUATE_ALL";
        for (i, r) in self.rows.iter().enumerate() {
            if Some(i) == else_row || !r.on(today) {
                continue;
            }
            let ok = row_matches(r, input, &sc);
            if eval_all {
                let mut o = Obj::new();
                o.insert(Rc::from("_match"), V::B(ok));
                for (k, v) in self.value(r, &sc) {
                    o.insert(k, v);
                }
                all.push(V::O(Rc::new(o)));
            }
            if ok {
                hits.push(i);
                if self.first {
                    break;
                }
            }
        }
        if hits.is_empty() {
            if let Some(e) = else_row {
                hits.push(e);
                if eval_all {
                    let mut o = Obj::new();
                    o.insert(Rc::from("_match"), V::B(true));
                    for (k, v) in self.value(&self.rows[e], &sc) {
                        o.insert(k, v);
                    }
                    all.push(V::O(Rc::new(o)));
                }
            }
        }
        let result = if eval_all {
            V::A(Rc::new(all))
        } else if self.first {
            hits.first()
                .map(|h| V::O(Rc::new(self.value(&self.rows[*h], &sc))))
                .unwrap_or(V::N)
        } else if self.policy == "ARRAY" {
            let mut cols: Vec<(Rc<str>, Vec<V>)> = vec![];
            for h in &hits {
                for (k, v) in self.value(&self.rows[*h], &sc) {
                    match cols.iter_mut().find(|c| c.0 == k) {
                        Some(c) => c.1.push(v),
                        None => cols.push((k, vec![v])),
                    }
                }
            }
            V::O(Rc::new(
                cols.into_iter()
                    .map(|(k, v)| (k, V::A(Rc::new(v))))
                    .collect(),
            ))
        } else {
            V::A(Rc::new(
                hits.iter()
                    .map(|h| V::O(Rc::new(self.value(&self.rows[*h], &sc))))
                    .collect(),
            ))
        };
        if !self.uses_reasons {
            return Some(result);
        }
        let mut codes: Vec<String> = vec![];
        let mut clears: Vec<String> = vec![];
        for h in &hits {
            for c in &self.rows[*h].reasons {
                if !codes.contains(c) {
                    codes.push(c.clone());
                }
            }
            for c in &self.rows[*h].clear {
                if !clears.contains(c) {
                    clears.push(c.clone());
                }
            }
        }
        let decided = hits
            .iter()
            .rev()
            .find_map(|h| self.rows[*h].decision.clone());
        let mut o = Obj::new();
        let top = codes.iter().map(|c| cat.info(c)).min_by(|a, b| {
            a.priority
                .partial_cmp(&b.priority)
                .unwrap_or(std::cmp::Ordering::Equal)
        });
        let none = &cat.no_reason;
        let reasons = V::A(Rc::new(codes.iter().map(|c| V::s(c)).collect()));
        let mut extra: Vec<(&str, V)> = vec![];
        if !clears.is_empty() {
            extra.push((
                "clear",
                V::A(Rc::new(clears.iter().map(|c| V::s(c)).collect())),
            ));
        }
        if let Some(d) = decided {
            extra.push(("setDecision", V::s(&d)));
        }
        let (reason, rtext, outcome, dres) = match &top {
            Some(t) => (
                V::s(&t.code),
                t.text.as_deref().map(V::s).unwrap_or(V::N),
                V::s(&t.outcome),
                if t.result.as_deref().map_or(false, |r| !r.is_empty()) {
                    V::s(t.result.as_deref().unwrap())
                } else {
                    V::s(&t.outcome)
                },
            ),
            None => (
                V::N,
                V::N,
                V::s(none.outcome.as_deref().unwrap_or("Approve")),
                V::s(
                    none.result
                        .as_deref()
                        .filter(|r| !r.is_empty())
                        .or(none.outcome.as_deref())
                        .unwrap_or("Approve"),
                ),
            ),
        };
        let fields = [
            ("reasons", reasons),
            ("reason", reason),
            ("reasonText", rtext),
            ("outcome", outcome),
            ("decisionResult", dres),
        ];
        if self.outs.is_empty() {
            for (k, v) in fields {
                o.insert(Rc::from(k), v);
            }
        } else if let V::O(r) = &result {
            for (k, v) in r.iter() {
                o.insert(k.clone(), v.clone());
            }
            for (k, v) in fields {
                o.insert(Rc::from(k), v);
            }
        } else {
            o.insert(Rc::from("lines"), result);
            for (k, v) in fields {
                o.insert(Rc::from(k), v);
            }
        }
        for (k, v) in extra {
            o.insert(Rc::from(k), v);
        }
        Some(V::O(Rc::new(o)))
    }
}

/// table-eval `get` for a column word (no lists, aggregates or value sets on this path)
fn word(input: &Obj, p: &str) -> V {
    getter(input, p)
}
fn as_items(v: V) -> Vec<V> {
    match v {
        V::A(a) => a.as_ref().clone(),
        V::U | V::N => vec![],
        V::S(s) if s.is_empty() => vec![],
        V::S(s) => s
            .split([':', ','])
            .map(|x| x.trim())
            .filter(|x| !x.is_empty())
            .map(V::s)
            .collect(),
        x => vec![x],
    }
}
fn list_items(path: &str, input: &Obj) -> Vec<V> {
    if path.contains('+') {
        let ps: Vec<&str> = path.split('+').map(|p| p.trim()).collect();
        let cols: Vec<Vec<V>> = ps.iter().map(|p| as_items(word(input, p))).collect();
        let keys: Vec<&str> = ps
            .iter()
            .map(|p| p.rsplit('.').next().unwrap_or(p))
            .collect();
        let n = cols.iter().map(|c| c.len()).max().unwrap_or(0);
        return (0..n)
            .map(|i| {
                let mut o = Obj::new();
                for (j, k) in keys.iter().enumerate() {
                    o.insert(
                        Rc::from(*k),
                        cols[j]
                            .get(i)
                            .cloned()
                            .filter(|x| !matches!(x, V::U))
                            .unwrap_or(V::N),
                    );
                }
                V::O(Rc::new(o))
            })
            .collect();
    }
    as_items(word(input, path.trim_end_matches("[]")))
}
fn item_field(item: &V, f: &str) -> V {
    match item {
        V::O(o) => {
            if let Some(v) = o.get(f) {
                return v.clone();
            }
            let last = f.rsplit('.').next().unwrap_or(f);
            if let Some(v) = o.get(last) {
                return v.clone();
            }
            let rel = match f.find("[].") {
                Some(i) => &f[i + 3..],
                None => f,
            };
            getter(o, rel)
        }
        x => x.clone(),
    }
}
fn cell_holds(c: &Cond, input: &Obj, sc: &CellScope) -> bool {
    match &c.list {
        None => match_cell(&c.cell, &word(input, &c.name), sc),
        Some(l) if l.kind == "count" || l.is_where || l.path.contains('+') => {
            let items = list_items(&l.path, input);
            let ok = |it: &V| {
                l.conds
                    .iter()
                    .all(|(f, cell)| match_cell(cell, &item_field(it, f), sc))
            };
            match l.kind.as_str() {
                "all" => !items.is_empty() && items.iter().all(ok),
                "any" => items.iter().any(ok),
                _ => match_cell(
                    &l.count,
                    &V::F(items.iter().filter(|x| ok(x)).count() as f64),
                    sc,
                ),
            }
        }
        Some(l) => {
            // any:/all: over the word's items as resolveAll gives them (a plain path: one value)
            let es = vec![word(input, &l.path)];
            if l.kind == "all" {
                es.iter().all(|e| match_cell(&c.cell, e, sc))
            } else {
                es.iter().any(|e| match_cell(&c.cell, e, sc))
            }
        }
    }
}
fn row_matches(r: &Row, input: &Obj, sc: &CellScope) -> bool {
    if r.groups.is_empty() {
        return true;
    }
    r.groups.iter().any(|g| {
        if g.any {
            g.cells.iter().any(|c| cell_holds(c, input, sc))
        } else {
            g.cells.iter().all(|c| cell_holds(c, input, sc))
        }
    })
}
