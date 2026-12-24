//! Segments of a project named for a run: which requests are in one, by conditions that all hold. The API has the same test
//! (apps/xrules-backend/src/platform/segment-match.ts); both are held to one list of cases, tests/fixtures/segments.json.

use super::js::{self, V};
use serde_json::Value;
use std::cmp::Ordering;

/// The rows that are not in the segment.
pub const OTHERS: &str = "All others";

/// A value a condition names, read once (the threads of a run share it).
struct Word {
    flag: bool,
    yes: Option<bool>,
    figure: Option<f64>,
    text: String,
}
enum Bound {
    Number(f64),
    Day(String),
}
enum Test {
    Filled,
    Empty,
    Is(Vec<Word>),
    Not(Vec<Word>),
    Above(Bound),
    From(Bound),
    Below(Bound),
    UpTo(Bound),
    Between(Bound, Bound),
}
struct Rule {
    field: String,
    test: Test,
}
pub struct Segment {
    /// the name of its figures in the totals
    pub key: String,
    pub name: String,
    rules: Vec<Rule>,
}
pub struct Segments {
    pub list: Vec<Segment>,
}

fn name_of(v: &Value, k: &str) -> String {
    v.get(k).and_then(|x| x.as_str()).unwrap_or("").to_string()
}
/// A space for `trim()` of JavaScript: the byte order mark is one there, the "next line" sign is none.
fn space(c: char) -> bool {
    c == '\u{feff}' || (c != '\u{85}' && c.is_whitespace())
}
fn trim(s: &str) -> &str {
    s.trim_matches(space)
}
fn digits(s: &str) -> bool {
    !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit())
}
/// `num` of drift.ts: a number, or a text that is one (no exponent, no plus sign)
fn num(v: &V) -> Option<f64> {
    match v {
        V::F(f) if f.is_finite() => Some(*f),
        V::S(s) => {
            let t = trim(s);
            let plain = t.strip_prefix('-').unwrap_or(t);
            let ok = match plain.split_once('.') {
                Some((whole, part)) => digits(whole) && digits(part),
                None => digits(plain),
            };
            if ok {
                t.parse().ok()
            } else {
                None
            }
        }
        _ => None,
    }
}
/// A number, or a text that is one; "007" is a code.
fn figure(v: &V) -> Option<f64> {
    if let V::S(s) = v {
        let t = trim(s);
        let plain = t.strip_prefix('-').unwrap_or(t).as_bytes();
        if plain.len() > 1 && plain[0] == b'0' && plain[1].is_ascii_digit() {
            return None;
        }
    }
    num(v)
}
/// The first day a text starts with, as text; days compare as text.
fn day(v: &V) -> Option<String> {
    let V::S(s) = v else {
        return None;
    };
    let b = trim(s).as_bytes();
    let fits = |(i, c): (usize, &u8)| {
        if i == 4 || i == 7 {
            *c == b'-'
        } else {
            c.is_ascii_digit()
        }
    };
    if b.len() < 10 || !b.iter().take(10).enumerate().all(fits) {
        return None;
    }
    if b.get(10).is_some_and(|c| c.is_ascii_digit()) {
        return None;
    }
    Some(String::from_utf8_lossy(&b[..10]).into_owned())
}
fn text(v: &V) -> String {
    trim(&js::to_string(v)).to_lowercase()
}
fn yes_no(text: &str) -> Option<bool> {
    match text {
        "true" | "yes" | "1" => Some(true),
        "false" | "no" | "0" => Some(false),
        _ => None,
    }
}
impl Word {
    fn load(v: &Value) -> Word {
        let v = js::from_json(v);
        let text = text(&v);
        Word {
            flag: matches!(v, V::B(_)),
            yes: yes_no(&text),
            figure: figure(&v),
            text,
        }
    }
    fn is(&self, v: &V) -> bool {
        if matches!(v, V::U | V::N | V::A(_) | V::O(_)) {
            return false;
        }
        if self.flag || matches!(v, V::B(_)) {
            return self.yes.is_some() && self.yes == yes_no(&text(v));
        }
        match (figure(v), self.figure) {
            (Some(x), Some(y)) => x == y,
            _ => text(v) == self.text,
        }
    }
}
fn blank(v: &V) -> bool {
    match v {
        V::U | V::N => true,
        V::S(s) => trim(s).is_empty(),
        V::A(a) => a.iter().all(blank),
        _ => false,
    }
}
/// The field is one of the values, or one of the entries of its list is.
fn has(v: &V, words: &[Word]) -> bool {
    match v {
        V::A(a) => a.iter().any(|x| words.iter().any(|w| w.is(x))),
        x => words.iter().any(|w| w.is(x)),
    }
}
/// Less than, at or above a bound; None when the two do not compare.
fn against(v: &V, b: &Bound) -> Option<Ordering> {
    match b {
        Bound::Number(n) => num(v).and_then(|x| x.partial_cmp(n)),
        Bound::Day(d) => day(v).map(|x| x.cmp(d)),
    }
}

/// What the request holds itself under a name: a field, or a place in a list.
fn own(v: &V, k: &str) -> V {
    match v {
        V::O(o) => o.get(k).cloned().unwrap_or(V::U),
        V::A(a) if k == "length" => V::F(a.len() as f64),
        V::A(a) => k
            .parse::<usize>()
            .ok()
            .filter(|i| i.to_string() == k)
            .and_then(|i| a.get(i).cloned())
            .unwrap_or(V::U),
        _ => V::U,
    }
}
/// A field: under the whole name first, else step by step.
fn value_of(input: &V, field: &str) -> V {
    match own(input, field) {
        V::U => field.split('.').fold(input.clone(), |v, k| own(&v, k)),
        v => v,
    }
}
/// What the caller sent: an API call is kept as { params, query, body }.
fn request(input: &V) -> V {
    if let V::O(o) = input {
        if o.contains_key("query") || o.contains_key("params") {
            let body = o.get("body").cloned().unwrap_or(V::U);
            if matches!(body, V::O(_) | V::A(_)) {
                return body;
            }
        }
    }
    input.clone()
}

impl Bound {
    fn load(v: Option<&Value>) -> Result<Bound, String> {
        match v {
            Some(Value::String(d)) => Ok(Bound::Day(d.clone())),
            Some(Value::Number(n)) => Ok(Bound::Number(n.as_f64().unwrap_or(f64::NAN))),
            _ => Err("a condition of a segment has no number or day".into()),
        }
    }
}
impl Rule {
    fn load(r: &Value) -> Result<Rule, String> {
        let value = r.get("value").unwrap_or(&Value::Null);
        let bound = || Bound::load(Some(value));
        let words: Vec<Word> = match value {
            Value::Array(a) => a.iter().map(Word::load).collect(),
            x => vec![Word::load(x)],
        };
        let test = match name_of(r, "op").as_str() {
            "filled" => Test::Filled,
            "empty" => Test::Empty,
            "eq" | "in" => Test::Is(words),
            "ne" | "notin" => Test::Not(words),
            "gt" => Test::Above(bound()?),
            "gte" => Test::From(bound()?),
            "lt" => Test::Below(bound()?),
            "lte" => Test::UpTo(bound()?),
            "between" => Test::Between(Bound::load(value.get(0))?, Bound::load(value.get(1))?),
            other => return Err(format!("a segment has an unknown condition {}", other)),
        };
        Ok(Rule {
            field: name_of(r, "field"),
            test,
        })
    }
    fn holds(&self, input: &V) -> bool {
        let v = value_of(input, &self.field);
        let none = blank(&v);
        let at = |b: &Bound| against(&v, b);
        match &self.test {
            Test::Filled => !none,
            Test::Empty => none,
            Test::Not(words) => none || !has(&v, words),
            _ if none => false,
            Test::Is(words) => has(&v, words),
            Test::Above(b) => at(b).is_some_and(|o| o.is_gt()),
            Test::From(b) => at(b).is_some_and(|o| o.is_ge()),
            Test::Below(b) => at(b).is_some_and(|o| o.is_lt()),
            Test::UpTo(b) => at(b).is_some_and(|o| o.is_le()),
            Test::Between(from, to) => {
                at(from).is_some_and(|o| o.is_ge()) && at(to).is_some_and(|o| o.is_lt())
            }
        }
    }
}
impl Segment {
    fn load(s: &Value) -> Result<Segment, String> {
        let rules = s
            .get("rules")
            .and_then(|r| r.as_array())
            .ok_or("a segment has no conditions")?
            .iter()
            .map(Rule::load)
            .collect::<Result<_, _>>()?;
        Ok(Segment {
            key: name_of(s, "key"),
            name: name_of(s, "name"),
            rules,
        })
    }
    fn matches(&self, input: &V) -> bool {
        self.rules.iter().all(|r| r.holds(input))
    }
}
impl Segments {
    pub fn load(st: &Value) -> Result<Segments, String> {
        let list = st
            .get("list")
            .and_then(|l| l.as_array())
            .ok_or("the segments step has no list")?
            .iter()
            .map(Segment::load)
            .collect::<Result<_, _>>()?;
        Ok(Segments { list })
    }
    /// For each segment the name its figures have, and whether the row is in it or among the others.
    pub fn places(&self, input: &V) -> Vec<(&str, &str)> {
        let i = request(input);
        self.list
            .iter()
            .map(|s| {
                let place = if s.matches(&i) {
                    s.name.as_str()
                } else {
                    OTHERS
                };
                (s.key.as_str(), place)
            })
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const CASES: &str = include_str!("../../tests/fixtures/segments.json");

    fn step(rules: &Value) -> Value {
        json!({ "kind": "segments", "name": "Segments", "list": [{ "key": "segment:s1", "name": "Picked", "rules": rules }] })
    }

    /// The cases of the API's own test (src/__tests__/segment-match.test.ts)
    #[test]
    fn the_same_rows_as_the_api() {
        let cases: Value = serde_json::from_str(CASES).unwrap();
        let mut seen = 0;
        for c in cases.as_array().unwrap() {
            let s = Segments::load(&step(&c["rules"])).unwrap();
            for (list, want) in [("in", "Picked"), ("out", OTHERS)] {
                for row in c[list].as_array().unwrap() {
                    let places = s.places(&js::from_json(row));
                    assert_eq!(places, [("segment:s1", want)], "{} {}", c["rules"], row);
                    seen += 1;
                }
            }
        }
        assert!(seen > 100, "{seen}");
    }

    #[test]
    fn a_condition_it_does_not_know_is_refused() {
        for rules in [
            json!([{ "field": "x", "op": "like", "value": "a" }]),
            json!([{ "field": "x", "op": "gt" }]),
            json!([{ "field": "x", "op": "between", "value": [1] }]),
            Value::Null,
        ] {
            assert!(Segments::load(&step(&rules)).is_err(), "{rules}");
        }
        assert!(Segments::load(&json!({ "kind": "segments" })).is_err());
    }
}
