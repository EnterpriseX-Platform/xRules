//! Table lines of a calculation: Points table (score card), Lookup table and Grid (two-way matrix).
//!
//! Same rules as the API's evaluator (apps/xrules-backend/src/services/rule-tables.ts); both are checked against
//! tests/fixtures/rule_tables.json.
//!
//! A condition cell is `{}` (any value), `{lo, hi, loInc, hiInc}` (a range of numbers, either end may be left out;
//! loInc defaults to true, hiInc to false) or `{in: [..], not}` (one of the values, or none of them).

use serde_json::{Map, Value};

fn to_num(v: &Value) -> Option<f64> {
    match v {
        Value::Number(n) => n.as_f64(),
        Value::String(s) => {
            let t = s.replace(',', "");
            let t = t.trim();
            if t.is_empty() {
                return None;
            }
            // same shape the API accepts: digits with an optional point and exponent
            let ok = {
                let b = t.strip_prefix('-').unwrap_or(t);
                let (mant, exp) = match b.find(['e', 'E']) {
                    Some(i) => (&b[..i], Some(&b[i + 1..])),
                    None => (b, None),
                };
                let mant_ok = !mant.is_empty()
                    && mant.chars().all(|c| c.is_ascii_digit() || c == '.')
                    && mant.matches('.').count() <= 1
                    && mant != ".";
                let exp_ok = exp.map_or(true, |e| {
                    let e = e.strip_prefix(['+', '-']).unwrap_or(e);
                    !e.is_empty() && e.chars().all(|c| c.is_ascii_digit())
                });
                mant_ok && exp_ok
            };
            if ok {
                t.parse::<f64>().ok()
            } else {
                None
            }
        }
        _ => None,
    }
}

fn text(v: &Value) -> String {
    match v {
        Value::String(s) => s.trim().to_string(),
        Value::Number(n) => {
            let f = n.as_f64().unwrap_or(0.0);
            if f.fract() == 0.0 && f.abs() < 1e15 {
                format!("{}", f as i64)
            } else {
                format!("{}", f)
            }
        }
        Value::Bool(b) => b.to_string(),
        Value::Null => String::new(),
        other => other.to_string(),
    }
}

fn num_field(c: &Map<String, Value>, k: &str) -> Option<f64> {
    c.get(k)
        .and_then(|v| if v.is_null() { None } else { v.as_f64() })
}

fn in_list(c: &Map<String, Value>) -> Option<&Vec<Value>> {
    c.get("in")
        .and_then(|v| v.as_array())
        .filter(|a| !a.is_empty())
}

/// A cell that takes any value.
pub fn is_any(c: &Value) -> bool {
    match c.as_object() {
        None => true,
        Some(m) => {
            in_list(m).is_none() && num_field(m, "lo").is_none() && num_field(m, "hi").is_none()
        }
    }
}

/// Does a value meet a condition cell.
pub fn match_cond(c: &Value, v: &Value) -> bool {
    if is_any(c) {
        return true;
    }
    let m = c.as_object().unwrap();
    if let Some(list) = in_list(m) {
        let empty = v.is_null() || matches!(v, Value::String(s) if s.is_empty());
        let hit = !empty
            && list.iter().any(|x| match (to_num(v), to_num(x)) {
                (Some(a), Some(b)) => a == b,
                _ => text(v) == text(x),
            });
        let not = m.get("not").and_then(|x| x.as_bool()).unwrap_or(false);
        return if not { !hit } else { hit };
    }
    let n = match to_num(v) {
        Some(n) => n,
        None => return false,
    };
    if let Some(lo) = num_field(m, "lo") {
        let inc = m.get("loInc").and_then(|x| x.as_bool()).unwrap_or(true);
        if (inc && !(n >= lo)) || (!inc && !(n > lo)) {
            return false;
        }
    }
    if let Some(hi) = num_field(m, "hi") {
        let inc = m.get("hiInc").and_then(|x| x.as_bool()).unwrap_or(false);
        if (inc && !(n <= hi)) || (!inc && !(n < hi)) {
            return false;
        }
    }
    true
}

/// Read a word: a flat key ("Application.Gender") or a path through nested objects.
pub fn get_word<'a>(input: &'a Value, path: &str) -> &'a Value {
    if let Some(v) = input.get(path) {
        return v;
    }
    let mut cur = input;
    for k in path.split('.') {
        match cur.get(k) {
            Some(v) => cur = v,
            None => return &Value::Null,
        }
    }
    cur
}

/// The result of a table line: its value, every output it sets, and the reasons of the points that applied.
#[derive(Debug, Clone, PartialEq)]
pub struct TableResult {
    pub value: Value,
    pub outputs: Map<String, Value>,
    pub reasons: Vec<String>,
}

fn round9(x: f64) -> f64 {
    (x * 1e9).round() / 1e9
}

fn number(x: f64) -> Value {
    if x.fract() == 0.0 && x.abs() < 9e15 {
        Value::from(x as i64)
    } else {
        serde_json::Number::from_f64(x)
            .map(Value::Number)
            .unwrap_or(Value::Null)
    }
}

/// Work out a table line. `name` is the line's result.
pub fn eval_table(t: &Value, input: &Value, name: &str) -> TableResult {
    let kind = t.get("kind").and_then(|k| k.as_str()).unwrap_or("");
    let empty = vec![];
    let arr = |v: Option<&Value>| -> Vec<Value> {
        v.and_then(|x| x.as_array()).cloned().unwrap_or_default()
    };
    let mut outputs = Map::new();
    match kind {
        "points" => {
            let mut total = t.get("base").and_then(|b| b.as_f64()).unwrap_or(0.0);
            let mut reasons = vec![];
            for a in t.get("attrs").and_then(|x| x.as_array()).unwrap_or(&empty) {
                let v = get_word(input, a.get("word").and_then(|w| w.as_str()).unwrap_or(""));
                if let Some(b) = a
                    .get("bins")
                    .and_then(|x| x.as_array())
                    .unwrap_or(&empty)
                    .iter()
                    .find(|b| match_cond(b.get("when").unwrap_or(&Value::Null), v))
                {
                    total += b.get("points").and_then(|p| p.as_f64()).unwrap_or(0.0);
                    if let Some(r) = b
                        .get("reason")
                        .and_then(|r| r.as_str())
                        .filter(|r| !r.is_empty())
                    {
                        reasons.push(r.to_string());
                    }
                }
            }
            let v = number(round9(total));
            outputs.insert(name.to_string(), v.clone());
            TableResult {
                value: v,
                outputs,
                reasons,
            }
        }
        "lookup" => {
            let inputs: Vec<String> = arr(t.get("inputs"))
                .iter()
                .map(|x| x.as_str().unwrap_or("").to_string())
                .collect();
            let mut outs: Vec<String> = arr(t.get("outputs"))
                .iter()
                .map(|x| x.as_str().unwrap_or("").to_string())
                .collect();
            if outs.is_empty() {
                outs.push(name.to_string());
            }
            let best = t.get("policy").and_then(|p| p.as_str()) == Some("best");
            let vals: Vec<&Value> = inputs.iter().map(|w| get_word(input, w)).collect();
            let rows = arr(t.get("rows"));
            let mut at: Option<usize> = None;
            let mut top = 0usize;
            for (i, r) in rows.iter().enumerate() {
                if at.is_some() && !best {
                    break;
                }
                let when = arr(r.get("when"));
                let ok = (0..inputs.len())
                    .all(|j| match_cond(when.get(j).unwrap_or(&Value::Null), vals[j]));
                if !ok {
                    continue;
                }
                let s = when.iter().filter(|c| !is_any(c)).count();
                if at.is_none() || (best && s > top) {
                    at = Some(i);
                    top = s;
                }
            }
            let then = match at {
                Some(i) => arr(rows[i].get("then")),
                None => arr(t.get("otherwise")),
            };
            for (j, o) in outs.iter().enumerate() {
                outputs.insert(o.clone(), then.get(j).cloned().unwrap_or(Value::Null));
            }
            let v = outputs.get(&outs[0]).cloned().unwrap_or(Value::Null);
            outputs.insert(name.to_string(), v.clone());
            TableResult {
                value: v,
                outputs,
                reasons: vec![],
            }
        }
        "grid" => {
            let rv = get_word(input, t.get("row").and_then(|x| x.as_str()).unwrap_or(""));
            let cv = get_word(input, t.get("col").and_then(|x| x.as_str()).unwrap_or(""));
            let r = arr(t.get("rows")).iter().position(|c| match_cond(c, rv));
            let c = arr(t.get("cols")).iter().position(|x| match_cond(x, cv));
            let v = match (r, c) {
                (Some(r), Some(c)) => t
                    .get("values")
                    .and_then(|x| x.get(r))
                    .and_then(|x| x.get(c))
                    .cloned()
                    .unwrap_or(Value::Null),
                _ => t.get("otherwise").cloned().unwrap_or(Value::Null),
            };
            outputs.insert(name.to_string(), v.clone());
            TableResult {
                value: v,
                outputs,
                reasons: vec![],
            }
        }
        _ => TableResult {
            value: Value::Null,
            outputs,
            reasons: vec![],
        },
    }
}

/// A rule whose definition is `{ table, name? }` runs here: the output is the table's outputs.
pub fn execute_table_rule(definition: &Value, input: &Value) -> Option<Value> {
    let t = definition.get("table")?;
    let name = definition
        .get("name")
        .and_then(|n| n.as_str())
        .unwrap_or("result");
    let r = eval_table(t, input, name);
    let mut out = r.outputs;
    if !r.reasons.is_empty() {
        out.insert(format!("{}_reasons", name), Value::from(r.reasons));
    }
    Some(Value::Object(out))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The fixture the API's tests run too: both evaluators must give the same values.
    #[test]
    fn shared_fixture() {
        let fx: Value =
            serde_json::from_str(include_str!("../../../tests/fixtures/rule_tables.json")).unwrap();
        let cases = fx["cases"].as_array().unwrap();
        assert!(cases.len() >= 10);
        for c in cases {
            let t = &fx["tables"][c["table"].as_str().unwrap()];
            let r = eval_table(t, &c["input"], c["name"].as_str().unwrap());
            let same = |a: &Value, b: &Value| match (a.as_f64(), b.as_f64()) {
                (Some(x), Some(y)) => (x - y).abs() < 1e-9,
                _ => a == b,
            };
            assert!(
                same(&r.value, &c["value"]),
                "{} {} -> {:?}",
                c["table"],
                c["input"],
                r.value
            );
            for (k, v) in c["outputs"].as_object().unwrap() {
                assert!(
                    same(r.outputs.get(k).unwrap_or(&Value::Null), v),
                    "{} output {} {}",
                    c["table"],
                    k,
                    c["input"]
                );
            }
            if let Some(rs) = c.get("reasons").and_then(|x| x.as_array()) {
                let want: Vec<String> =
                    rs.iter().map(|x| x.as_str().unwrap().to_string()).collect();
                assert_eq!(r.reasons, want);
            }
        }
    }

    #[test]
    fn table_rule_definition() {
        let def = serde_json::json!({ "name": "mue", "table": { "kind": "grid", "row": "y", "col": "x", "rows": [{ "hi": 2 }, { "lo": 2 }], "cols": [{}], "values": [[5], [7]] } });
        let out = execute_table_rule(&def, &serde_json::json!({ "y": 3 })).unwrap();
        assert_eq!(out["mue"], Value::from(7));
    }
}
