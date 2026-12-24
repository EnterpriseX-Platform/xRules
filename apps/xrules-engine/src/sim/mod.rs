//! Large-scale simulation: a topic's steps decided here for millions of rows, version A against version B, without
//! the API's JavaScript in the loop. The API compiles each version into a plan once (POST /sim/plans); then each
//! chunk of rows (sent, or made here from a made-up dataset's seed rows) is decided on every core and only the
//! totals come back, plus a few masked swap samples (POST /sim/run). POST /sim/decide returns full answers for the
//! API to compare row by row with its own evaluator.

pub mod agg;
pub mod expr;
pub mod js;
pub mod limits;
pub mod segments;
pub mod table;
pub mod topic;

use axum::{http::StatusCode, response::IntoResponse, Json};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::sync::{Arc, Mutex, OnceLock};

pub struct Sim {
    /// the versions compared (2 to 4); the first is what the others are compared with
    pub plans: Vec<topic::Plan>,
    pub spec: agg::Spec,
    pub virt: Option<agg::Virtual>,
}

fn cache() -> &'static Mutex<HashMap<String, Arc<Sim>>> {
    static C: OnceLock<Mutex<HashMap<String, Arc<Sim>>>> = OnceLock::new();
    C.get_or_init(|| Mutex::new(HashMap::new()))
}
fn err(code: StatusCode, m: impl Into<String>) -> axum::response::Response {
    (code, Json(json!({ "error": m.into() }))).into_response()
}

pub fn load(body: &Value) -> Result<Sim, String> {
    let plans: Vec<topic::Plan> = match body.get("versions").and_then(|v| v.as_array()) {
        Some(vs) => vs.iter().map(topic::Plan::load).collect::<Result<_, _>>()?,
        None => vec![
            topic::Plan::load(body.get("a").ok_or("plan a missing")?)?,
            topic::Plan::load(body.get("b").ok_or("plan b missing")?)?,
        ],
    };
    if plans.is_empty() || plans.len() > 4 {
        return Err("run 1 to 4 versions".into());
    }
    let spec = agg::Spec::load(body.get("spec").unwrap_or(&Value::Null));
    let virt = body
        .get("virtual")
        .filter(|v| !v.is_null())
        .map(|v| agg::Virtual {
            seeds: v
                .get("seeds")
                .and_then(|s| s.as_array())
                .cloned()
                .unwrap_or_default(),
            spread: v.get("spread").and_then(|x| x.as_f64()).unwrap_or(0.15),
            seed: v.get("seed").and_then(|x| x.as_f64()).unwrap_or(42.0),
        });
    if virt.as_ref().map_or(false, |v| v.seeds.is_empty()) {
        return Err("the made-up dataset has no seed rows".into());
    }
    Ok(Sim { plans, spec, virt })
}

/// POST /api/v1/sim/plans → { id } (the same plan gives the same id; loading checks every formula and cell)
pub async fn post_plan(body: axum::body::Bytes) -> axum::response::Response {
    let id = hex::encode(Sha256::digest(&body));
    if cache().lock().unwrap().contains_key(&id) {
        return Json(json!({ "id": id })).into_response();
    }
    let parsed: Value = match serde_json::from_slice(&body) {
        Ok(v) => v,
        Err(e) => return err(StatusCode::BAD_REQUEST, e.to_string()),
    };
    match tokio::task::spawn_blocking(move || load(&parsed)).await {
        Ok(Ok(sim)) => {
            let mut c = cache().lock().unwrap();
            if c.len() >= 32 {
                c.clear();
            }
            c.insert(id.clone(), Arc::new(sim));
            Json(json!({ "id": id })).into_response()
        }
        Ok(Err(e)) => err(StatusCode::UNPROCESSABLE_ENTITY, e),
        Err(e) => err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()),
    }
}

fn threads(want: Option<u64>) -> usize {
    let n = std::thread::available_parallelism()
        .map(|n| n.get())
        .unwrap_or(1);
    want.map(|w| (w as usize).clamp(1, 64)).unwrap_or(n).min(64)
}

/// rows [from, to): the sent rows, or made from the seed rows
fn rows_of(sim: &Sim, body: &Value) -> Result<(usize, Vec<Value>, usize), String> {
    let from = body.get("from").and_then(|x| x.as_u64()).unwrap_or(0) as usize;
    if let Some(rs) = body.get("rows").and_then(|r| r.as_array()) {
        if rs.is_empty() && sim.virt.is_none() {
            return Err("no rows were sent".into());
        }
        return Ok((from, rs.clone(), from + rs.len()));
    }
    if sim.virt.is_none() {
        return Err("send rows or load a made-up dataset".into());
    }
    let to = body
        .get("to")
        .and_then(|x| x.as_u64())
        .unwrap_or(from as u64) as usize;
    Ok((from, vec![], to.max(from)))
}

pub fn run(sim: &Sim, body: &Value) -> Result<Value, String> {
    let (from, sent, to) = rows_of(sim, body)?;
    let n = threads(body.get("threads").and_then(|x| x.as_u64())).min((to - from).max(1));
    let t0 = std::time::Instant::now();
    let per = (to - from + n - 1) / n.max(1);
    let results: Vec<Result<(agg::Agg, Vec<Value>, agg::Cols), String>> = std::thread::scope(|s| {
        let hs: Vec<_> = (0..n)
            .map(|k| {
                let (a, b) = (from + k * per, (from + (k + 1) * per).min(to));
                let sent = &sent;
                s.spawn(move || {
                    let mut it: Box<dyn Iterator<Item = (usize, js::V)>> = if sent.is_empty() {
                        let v = sim.virt.as_ref().unwrap();
                        Box::new((a..b).map(move |i| (i, v.row(i))))
                    } else {
                        Box::new((a..b).map(move |i| (i, js::from_json(&sent[i - from]))))
                    };
                    let plans: Vec<&topic::Plan> = sim.plans.iter().collect();
                    agg::aggregate(&plans, &sim.spec, &mut *it)
                })
            })
            .collect();
        hs.into_iter()
            .map(|h| {
                h.join()
                    .unwrap_or_else(|_| Err("a simulation thread stopped".into()))
            })
            .collect()
    });
    let mut g = agg::Agg::new(sim.plans.len());
    let mut samples = vec![];
    let mut cols: agg::Cols = vec![];
    for r in results {
        let (x, s, c) = r?;
        agg::merge(&mut g, &x);
        samples.extend(s);
        // the threads hold consecutive rows: their columns join in order
        if cols.is_empty() {
            cols = c;
        } else {
            for (i, (_, vals)) in c.into_iter().enumerate() {
                cols[i].1.extend(vals);
            }
        }
    }
    let columns: serde_json::Map<String, Value> = cols
        .into_iter()
        .map(|(k, v)| (k, Value::Array(v)))
        .collect();
    Ok(
        json!({ "agg": agg::to_json(&g), "samples": samples, "columns": columns, "threads": n, "seconds": t0.elapsed().as_secs_f64() }),
    )
}

async fn with_sim(
    body: axum::body::Bytes,
    f: fn(&Sim, &Value) -> Result<Value, String>,
) -> axum::response::Response {
    let parsed: Value = match serde_json::from_slice(&body) {
        Ok(v) => v,
        Err(e) => return err(StatusCode::BAD_REQUEST, e.to_string()),
    };
    let id = parsed
        .get("id")
        .and_then(|x| x.as_str())
        .unwrap_or("")
        .to_string();
    let cached = cache().lock().unwrap().get(&id).cloned();
    let sim = match cached {
        Some(s) => s,
        // another copy of the engine took the plan: it comes along with the request and is kept here too
        None => match parsed.get("plan") {
            Some(plan) if !plan.is_null() => {
                let plan = plan.clone();
                match tokio::task::spawn_blocking(move || load(&plan)).await {
                    Ok(Ok(sim)) => {
                        let sim = Arc::new(sim);
                        let mut c = cache().lock().unwrap();
                        if c.len() >= 32 {
                            c.clear();
                        }
                        c.insert(id.clone(), sim.clone());
                        sim
                    }
                    Ok(Err(e)) => return err(StatusCode::UNPROCESSABLE_ENTITY, e),
                    Err(e) => return err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()),
                }
            }
            _ => return err(StatusCode::NOT_FOUND, "plan not loaded"),
        },
    };
    match tokio::task::spawn_blocking(move || f(&sim, &parsed)).await {
        Ok(Ok(v)) => Json(v).into_response(),
        Ok(Err(e)) => err(StatusCode::UNPROCESSABLE_ENTITY, e),
        Err(e) => err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()),
    }
}
/// POST /api/v1/sim/run { id, from, to | rows, threads? } → { agg, samples, threads, seconds }
pub async fn post_run(body: axum::body::Bytes) -> axum::response::Response {
    with_sim(body, run).await
}

/// full answers of one side, for the API's row-by-row check
pub fn decide(sim: &Sim, body: &Value) -> Result<Value, String> {
    let (from, sent, to) = rows_of(sim, body)?;
    let side = match body.get("side") {
        Some(Value::String(x)) if x == "b" => 1,
        Some(Value::Number(n)) => n.as_u64().unwrap_or(0) as usize,
        _ => 0,
    };
    let plan = sim.plans.get(side).ok_or("no such version")?;
    let mut out = vec![];
    for i in from..to {
        let row = if sent.is_empty() {
            sim.virt.as_ref().unwrap().row(i)
        } else {
            js::from_json(&sent[i - from])
        };
        out.push(match plan.decide(&row) {
            Ok(o) => json!({ "input": js::to_json(&row), "output": js::to_json(&js::V::O(std::rc::Rc::new(o))) }),
            Err(e) => json!({ "input": js::to_json(&row), "error": e }),
        });
    }
    Ok(Value::Array(out))
}
/// POST /api/v1/sim/decide { id, side, from, to | rows } → [{ input, output }]
pub async fn post_decide(body: axum::body::Bytes) -> axum::response::Response {
    with_sim(body, decide).await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn plan() -> Value {
        json!({
            "product": null, "today": 1764547200000.0, "types": { "income": "number" },
            "catalogue": [ { "code": "R01", "text": "Low score", "outcome": "Reject", "result": "RJ", "priority": 1 }, { "code": "R02", "text": "Thin file", "outcome": "Refer", "result": null, "priority": 2 } ],
            "topic": { "decisionDate": null, "noReason": { "outcome": "Approve", "result": "AP", "code": null }, "outcomes": null, "outputs": { "result": null, "decision": null, "reasons": null } },
            "steps": [
                { "kind": "calc", "name": "calc", "lines": [
                    { "name": "line", "code": "__get(\"income\") * 3" },
                    { "name": "band", "code": "((__get(\"score\") >= 700) ? (\"A\") : (\"B\"))" },
                    { "name": "age", "code": "YEARS(__get(\"dob\"))" },
                    { "name": "txt", "code": "__get(\"band\") + __get(\"score\")" },
                    { "name": "cut", "code": "ROUNDDOWN(__get(\"line\") / 7, 2)" } ] },
                { "kind": "table", "name": "reasons", "formulas": { "income * 0.5": "__get(\"income\") * 0.5" }, "results": {},
                  "def": { "hitPolicy": "STANDARD", "inputs": [ { "name": "score" }, { "name": "debt" } ], "outputs": [],
                    "rules": [ { "inputs": ["< 600", "-"], "reasons": ["R01"] }, { "inputs": ["-", "> income * 0.5"], "reasons": ["R02"] } ] } },
                { "kind": "table", "name": "after", "formulas": {}, "results": {},
                  "def": { "hitPolicy": "FIRST_MATCH", "inputs": [ { "name": "reasons so far" } ], "outputs": [ { "name": "flag" } ],
                    "rules": [ { "inputs": ["= R02"], "outputs": ["\"refer\""] }, { "inputs": ["else"], "outputs": ["\"none\""] } ] } }
            ]
        })
    }

    /// table-eval.ts `textHas`: an address has commas and is no list, "M011:M012" is one
    #[test]
    fn contains_reads_a_text_like_the_api() {
        for (text, want, hit) in [
            ("12/5 moo 3, sukhumvit road, bangkok", "sukhumvit", true),
            ("https://example.com/loan", "loan", true),
            ("m011:m012", "m01", false),
            ("m002:m003", "m003", true),
            ("m002:m003", "m003 ", true),
            ("100, 200", "100", true),
            ("ก1,ข2", "ก", false),
            ("ที่1,ข2", "ที่1", true),
            ("m002:m003:m004", "m003:m004", true),
        ] {
            assert_eq!(table::text_has(text, want), hit, "{text} contains {want}");
        }
    }

    /// "^" of a formula arrives as "**"; a sign before it needs brackets, as in the API
    #[test]
    fn works_out_a_power() {
        let with = |code: &str| {
            let mut v = plan();
            v["steps"] = json!([ { "kind": "calc", "name": "c", "lines": [ { "name": "p", "code": code } ] } ]);
            topic::Plan::load(&v)
        };
        for (code, want) in [
            ("__get(\"income\") ** 2", 9.0),
            ("2 * 2 ** 3 ** 2", 1024.0),
            ("(-3) ** 2", 9.0),
        ] {
            let o = with(code)
                .expect("plan loads")
                .decide(&js::from_json(&json!({ "income": 3 })))
                .unwrap();
            assert_eq!(js::to_number(o.get("p").unwrap()), want, "{code}");
        }
        assert!(with("-__get(\"income\") ** 2").is_err());
    }

    /// "every line with its result": a line that did not match sets nothing
    #[test]
    fn a_line_that_did_not_match_sets_nothing() {
        let mut v = plan();
        v["steps"] = json!([ { "kind": "table", "name": "all", "formulas": {}, "results": {},
            "def": { "hitPolicy": "EVALUATE_ALL", "inputs": [ { "name": "score" } ], "outputs": [ { "name": "band" } ],
                "rules": [ { "inputs": [">= 700"], "outputs": ["\"high\""], "reasons": ["R01"] }, { "inputs": ["= 600"], "outputs": ["\"low\""] }, { "inputs": ["else"], "outputs": ["\"none\""] } ] } } ]);
        let p = topic::Plan::load(&v).expect("plan loads");
        for (score, band) in [(720, "high"), (600, "low"), (0, "none")] {
            let o = p
                .decide(&js::from_json(&json!({ "score": score })))
                .unwrap();
            assert_eq!(js::to_json(o.get("band").unwrap()), json!(band));
        }
    }

    #[test]
    fn decides_like_the_api() {
        let p = topic::Plan::load(&plan()).expect("plan loads");
        let row = js::from_json(
            &json!({ "income": "20000", "score": 650, "debt": 15000, "dob": "1990-06-15" }),
        );
        let o = p.decide(&row).unwrap();
        let get = |k: &str| js::to_json(o.get(k).unwrap_or(&js::V::U));
        assert_eq!(get("line"), json!(60000));
        assert_eq!(get("band"), json!("B"));
        assert_eq!(get("txt"), json!("B650"));
        assert_eq!(get("cut"), json!(8571.42));
        assert_eq!(get("age"), json!(35));
        assert_eq!(get("reasons"), json!(["R02"]));
        assert_eq!(get("outcome"), json!("Refer"));
        assert_eq!(get("decisionResult"), json!("Refer"));
        assert_eq!(get("flag"), json!("refer"));
        let o = p
            .decide(&js::from_json(
                &json!({ "income": 50000, "score": 720, "debt": 0 }),
            ))
            .unwrap();
        assert_eq!(js::to_json(o.get("outcome").unwrap()), json!("Approve"));
        assert_eq!(js::to_json(o.get("decisionResult").unwrap()), json!("AP"));
        assert_eq!(js::to_json(o.get("flag").unwrap()), json!("none"));
    }

    /// A step that approves in spite of a reason gives the text of an approval; the reason stays listed
    #[test]
    fn an_approval_gives_its_own_text() {
        for (decision, text) in [("Approve", "Approved"), ("Refer", "Low score")] {
            let mut v = plan();
            v["catalogue"].as_array_mut().unwrap().push(
                json!({ "code": "R00", "text": "Approved", "outcome": "Approve", "result": null, "priority": 999 }),
            );
            v["topic"]["noReason"]["code"] = json!("R00");
            v["steps"] = json!([{ "kind": "table", "name": "last", "formulas": {}, "results": {},
                "def": { "hitPolicy": "STANDARD", "inputs": [ { "name": "score" } ], "outputs": [],
                    "rules": [ { "inputs": ["< 600"], "reasons": ["R01"], "decision": decision } ] } }]);
            let o = topic::Plan::load(&v)
                .expect("plan loads")
                .decide(&js::from_json(&json!({ "score": 500 })))
                .unwrap();
            assert_eq!(js::to_json(o.get("outcome").unwrap()), json!(decision));
            assert_eq!(js::to_json(o.get("reasonText").unwrap()), json!(text));
            assert_eq!(js::to_json(o.get("reasons").unwrap()), json!(["R01"]));
        }
    }

    /// The API compiles only results that name a word or look like a formula: any other text is the result itself,
    /// in a table with groups or reasons too. Such a product was refused before.
    #[test]
    fn a_text_result_is_given_back_as_it_is() {
        let mut p = plan();
        p["steps"] = json!([{ "kind": "table", "name": "segment", "formulas": {}, "results": {},
            "def": { "hitPolicy": "FIRST", "inputs": [ { "name": "customer_type" } ], "outputs": [ { "name": "segment" }, { "name": "journey" } ],
                "rules": [ { "inputs": ["= existing"], "outputs": ["ETB pre-approved", "Express"] }, { "inputs": ["else"], "outputs": ["NTB", "Full documents"] } ] } }]);
        let p = topic::Plan::load(&p).expect("plan loads");
        let o = p
            .decide(&js::from_json(&json!({ "customer_type": "existing" })))
            .unwrap();
        assert_eq!(
            js::to_json(o.get("segment").unwrap()),
            json!("ETB pre-approved")
        );
        let o = p
            .decide(&js::from_json(&json!({ "customer_type": "new" })))
            .unwrap();
        assert_eq!(
            js::to_json(o.get("journey").unwrap()),
            json!("Full documents")
        );
    }

    fn decide_one(step: Value, types: Value, row: Value) -> Value {
        let mut p = plan();
        p["steps"] = json!([step]);
        p["types"] = types;
        let p = topic::Plan::load(&p).expect("plan loads");
        js::to_json(&js::V::O(std::rc::Rc::new(
            p.decide(&js::from_json(&row)).unwrap(),
        )))
    }

    // the same cases as src/__tests__/table-conditions.test.ts of the API
    #[test]
    fn conditions_of_a_plain_table() {
        let hit = |cell: &str, x: Value| {
            let def = json!({ "strict": true, "hitPolicy": "FIRST", "inputs": [{ "name": "x" }], "outputs": [{ "name": "hit" }, { "name": "why" }],
                "rules": [{ "inputs": [cell], "outputs": [1, "w"] }, { "inputs": ["else"], "outputs": [0, ""] }] });
            let step =
                json!({ "kind": "table", "name": "t", "formulas": {}, "results": {}, "def": def });
            decide_one(step, json!({}), json!({ "x": x }))
        };
        for (cell, x, want) in [
            ("= 5", json!(5), 1),
            ("BTW 20 AND 30", json!(25), 1),
            ("> 5", json!(null), 0),
            ("> 5", json!("1,200"), 1),
            ("= 2024-01-01", json!("20240101"), 1),
            ("!= 20240101", json!("2024-01-01"), 0),
            ("IN 20240101, 2024-02-01", json!(20240201), 1),
            ("BTW 2024-01-01 AND 2024-12-31", json!("2024-06-01"), 1),
            ("BTW 20240101 AND 2024-12-31", json!("20250101"), 0),
            (">= 20000000", json!(19999999), 0),
            ("= 10001301", json!(10010101), 0),
            ("India", json!("India"), 1),
            ("In progress", json!("In progress"), 1),
            ("!BTW LO 20 AND 30", json!(20), 1),
        ] {
            assert_eq!(
                hit(cell, x.clone())["hit"],
                json!(want),
                "{} on {}",
                cell,
                x
            );
        }
        let other = hit("= A", json!("B"));
        assert!(other.as_object().unwrap().contains_key("why") && other["why"].is_null());
    }

    #[test]
    fn a_plain_table_is_refused_as_in_the_api() {
        let run = |policy: &str, row: Value| {
            let def = json!({ "strict": true, "hitPolicy": policy, "inputs": [{ "name": "a" }, { "name": "b" }], "outputs": [{ "name": "hit" }],
                "rules": [{ "inputs": ["= A", "> 1"], "outputs": [1] }, { "inputs": ["= A", "> 5"], "outputs": [2] }, { "inputs": ["-", "null"], "outputs": [3] }] });
            decide_one(
                json!({ "kind": "table", "name": "t", "formulas": {}, "results": {}, "def": def }),
                json!({}),
                row,
            )
        };
        assert!(run("FIRST", json!({ "a": "A" })).get("hit").is_none());
        assert_eq!(run("FIRST", json!({ "a": "B" }))["hit"], json!(3));
        assert_eq!(run("FIRST", json!({ "a": "A", "b": 9 }))["hit"], json!(1));
        assert!(run("UNIQUE", json!({ "a": "A", "b": 9 }))
            .get("hit")
            .is_none());
        assert!(run("ANY", json!({ "a": "A", "b": 9 })).get("hit").is_none());
        assert_eq!(run("UNIQUE", json!({ "a": "A", "b": 2 }))["hit"], json!(1));
    }

    // the same cases as src/__tests__/text-words.test.ts of the API
    #[test]
    fn text_words_keep_their_text() {
        let line = |n: &str, c: &str| json!({ "name": n, "code": c });
        let step = json!({ "kind": "calc", "name": "c", "lines": [
            line("copy", "__get(\"rate\")"), line("more", "__get(\"copy\") + 1"), line("len", "LEN(__get(\"copy\"))"),
            line("left", "LEFT(__get(\"phone\"), 5)"), line("sum", "__get(\"phone\") + 1"), line("same", "__get(\"rate\") == 1.5"),
            line("plain", "__get(\"other\")") ] });
        let o = decide_one(
            step,
            json!({ "rate": "text", "phone": "text" }),
            json!({ "rate": "1.50", "phone": "123,456", "other": "1,600" }),
        );
        assert_eq!(o["copy"], json!("1.50"));
        assert_eq!(o["more"], json!(2.5));
        assert_eq!(o["len"], json!(4));
        assert_eq!(o["left"], json!("123,4"));
        assert_eq!(o["sum"], json!(123457));
        assert_eq!(o["same"], json!(true));
        assert_eq!(o["plain"], json!(1600));
    }

    // the same cases as src/__tests__/date-minus.test.ts of the API
    #[test]
    fn days_between_two_dates() {
        let d = "__get(\"p\") - __get(\"u\")";
        let line = |n: &str, c: String| json!({ "name": n, "code": c });
        let step = json!({ "kind": "calc", "name": "c", "lines": [
            line("alone", d.to_string()), line("times", format!("({}) * 10", d)), line("sum", format!("({}) + ({})", d, d)), line("weeks", format!("({}) / 7", d)),
            line("late", format!("IF({} > 5, 1, 0)", d)), line("round", format!("ROUND(({}) / 7, 0)", d)),
            line("made", "DATE(__get(\"p\")) - DATE(__get(\"u\"))".to_string()), line("none", "DATE(__get(\"p\")) - __get(\"gone\")".to_string()),
            line("digits", "__get(\"q\") - __get(\"gone\")".to_string()), line("plain", "__get(\"a\") - 3".to_string()) ] });
        let o = decide_one(
            step,
            json!({ "q": "date" }),
            json!({ "p": "2025-03-01", "u": "2025-02-01", "q": "20250301", "gone": null, "a": 7 }),
        );
        for (k, want) in [
            ("alone", 28),
            ("times", 280),
            ("sum", 56),
            ("weeks", 4),
            ("late", 1),
            ("round", 4),
            ("made", 28),
            ("plain", 4),
        ] {
            assert_eq!(o[k], json!(want), "{}", k);
        }
        assert!(o["none"].is_null() && o["digits"].is_null());
    }

    // the same cases as src/__tests__/date-words.test.ts of the API
    #[test]
    fn two_blank_dates_give_blank() {
        let line = |n: &str, c: &str| json!({ "name": n, "code": c });
        let step = json!({ "kind": "calc", "name": "c", "lines": [
            line("gap", "__days(__get(\"x\"), __get(\"y\"))"),
            line("ten", "(__days(__get(\"x\"), __get(\"y\"))) * 10"),
            line("made", "__days(DATE(__get(\"x\")), DATE(__get(\"y\")))"),
            line("none", "__blank(\"gap\")"),
            line("plain", "__get(\"x\") - __get(\"y\")"),
            line("ratio", "0 / 0"),
            line("ratio_none", "__blank(\"ratio\")") ] });
        let types = json!({ "x": "date", "y": "date" });
        let on = |x: Value, y: Value| {
            let row = json!({ "x": x, "y": y });
            decide_one(step.clone(), types.clone(), row)
        };
        for none in [json!(null), json!("")] {
            let o = on(none.clone(), none);
            assert!(o["gap"].is_null() && o["ten"].is_null());
            assert!(o["made"].is_null());
            assert_eq!(o["none"], json!(true));
            assert_eq!(o["plain"], json!(0));
            assert!(o["ratio"].is_null());
            assert_eq!(o["ratio_none"], json!(false));
        }
        for (x, y) in [
            (json!("20250301"), json!("20250201")),
            (json!("1/3/2025"), json!("2025-02-01")),
            (json!(20250301), json!(20250201)),
        ] {
            let o = on(x, y);
            assert_eq!(o["gap"], json!(28));
            assert_eq!(o["ten"], json!(280));
            assert_eq!(o["made"], json!(28));
            assert_eq!(o["none"], json!(false));
        }
        let o = on(json!("20250301"), json!(null));
        assert!(o["gap"].is_null());
        for code in ["__days", "__date(1)", "__dates(\"x\")"] {
            let mut p = plan();
            let lines = json!([line("r", code)]);
            p["steps"] = json!([{ "kind": "calc", "name": "c", "lines": lines }]);
            assert!(topic::Plan::load(&p).is_err(), "{}", code);
        }
    }

    /// 20250301 in a data field of type date is a day in a condition and in a result
    #[test]
    fn dates_in_the_cells_of_a_table() {
        let ask = |get: &str, applied: Value, due: Value| {
            let code = format!("{}(\"due\")", get);
            let def = json!({
                "hitPolicy": "FIRST_MATCH",
                "inputs": [{ "name": "applied" }],
                "outputs": [{ "name": "hit" }, { "name": "copy" }],
                "rules": [
                    { "inputs": ["> due"], "outputs": [1, "due"] },
                    { "inputs": ["else"], "outputs": [0, "due"] }
                ]
            });
            let results = json!({ "due": { "code": code, "namesWord": true } });
            let step = json!({ "kind": "table", "name": "t", "formulas": { "due": code }, "results": results, "def": def });
            decide_one(step, json!({}), json!({ "applied": applied, "due": due }))
        };
        for (applied, due, want, was) in [
            ("2025-04-01", "20250301", 1, 0),
            ("1/4/2025", "20250301", 1, 0),
            ("20250401", "2025-03-01", 1, 0),
            ("2025-02-01", "20250301", 0, 0),
            ("20250401", "20250301", 1, 1),
        ] {
            let o = ask("__date", json!(applied), json!(due));
            assert_eq!(o["hit"], json!(want), "{} after {}", applied, due);
            assert_eq!(o["copy"], json!(due));
            let o = ask("__get", json!(applied), json!(due));
            assert_eq!(o["hit"], json!(was), "{} after {}", applied, due);
        }
        let o = ask("__date", json!("20250401"), json!(null));
        assert_eq!(o["hit"], json!(0));
        let o = ask("__get", json!("20250401"), json!("20250301"));
        assert_eq!(o["copy"], json!(20250301));
    }

    // the same cases as src/__tests__/decision-day.test.ts of the API
    #[test]
    fn finds_the_decision_date_like_the_api() {
        let ask = |topic: &Value, row: Value| {
            let mut v = plan();
            v["day"] = topic["day"].clone();
            v["topic"]["decisionDate"] = topic["fixed"].clone();
            v["topic"]["decisionDateField"] = topic["field"].clone();
            let line = json!({ "name": "days", "code": "DAYS(\"2025-01-01\")" });
            let step = json!({ "kind": "calc", "name": "c", "lines": [line] });
            v["steps"] =
                json!([{ "kind": "dated", "name": "c", "valid": [null, null], "step": step }]);
            let p = topic::Plan::load(&v).expect("plan loads");
            match p.decide(&js::from_json(&row)) {
                Ok(o) => js::to_json(o.get("days").unwrap()),
                Err(_) => json!("no day"),
            }
        };
        let on = |d: Value| json!({ "application": { "date": d } });
        let own = |d: &str| json!({ "decisionDate": d });
        let field = json!({ "field": "application.date" });
        let fixed = json!({ "fixed": "2025-01-03" });
        let both = json!({ "field": "application.date", "fixed": "2025-01-03" });
        let run = json!({ "field": "application.date", "day": "2025-01-02" });
        assert_eq!(ask(&json!({}), json!({})), json!(334));
        assert_eq!(ask(&fixed, json!({})), json!(2));
        assert_eq!(ask(&fixed, own("2025-01-06")), json!(5));
        assert_eq!(ask(&fixed, own("soon")), json!(334));
        assert_eq!(ask(&field, on(json!("2025-01-11"))), json!(10));
        assert_eq!(ask(&field, on(json!(20250111))), json!(10));
        assert_eq!(ask(&field, on(json!("2025-01-11T23:30"))), json!(10));
        assert_eq!(ask(&field, own("2025-01-06")), json!(5));
        assert_eq!(ask(&field, json!({})), json!("no day"));
        assert_eq!(ask(&both, on(json!(" "))), json!(2));
        assert_eq!(ask(&both, json!({})), json!(2));
        assert_eq!(ask(&both, on(json!("2025-02-31"))), json!("no day"));
        assert_eq!(ask(&both, on(json!([]))), json!("no day"));
        assert_eq!(ask(&run, json!({})), json!(1));
        assert_eq!(ask(&run, own("2025-01-06")), json!(1));
    }

    /// Both days of a dated step are included; outside them it adds nothing
    #[test]
    fn a_dated_step_runs_within_its_days() {
        let line = json!({ "name": "hit", "code": "1" });
        let step = json!({ "kind": "calc", "name": "c", "lines": [line] });
        let on = |day: &str, valid: Value| {
            let mut v = plan();
            v["day"] = json!(day);
            v["steps"] = json!([{ "kind": "dated", "name": "c", "valid": valid, "step": step }]);
            let o = topic::Plan::load(&v).unwrap().decide(&js::V::U).unwrap();
            o.contains_key("hit")
        };
        // 2025-01-10 is day 20098
        for (day, valid, want) in [
            ("2025-01-09", json!([20098, null]), false),
            ("2025-01-10", json!([20098, null]), true),
            ("2025-01-10", json!([null, 20098]), true),
            ("2025-01-11", json!([null, 20098]), false),
        ] {
            assert_eq!(on(day, valid), want, "{}", day);
        }
        let mut v = plan();
        v["steps"][0]["kind"] = json!("dated");
        assert!(topic::Plan::load(&v).is_err());
    }

    /// A line outside its days is not in the table: no match, no second match and no Else line
    #[test]
    fn a_table_is_read_with_the_lines_of_the_day() {
        let mut def = json!({
            "strict": true, "hitPolicy": "UNIQUE",
            "inputs": [{ "name": "x" }], "outputs": [{ "name": "r" }],
            "rules": [
                { "inputs": [">= 5"], "outputs": ["old"], "validTo": "2026-03-31" },
                { "inputs": [">= 5"], "outputs": ["new"], "validFrom": "2026-04-01", "validTo": null },
                { "inputs": ["else"], "outputs": ["before"], "validTo": "20260331" },
                { "inputs": ["else"], "outputs": ["after"], "validFrom": "1/4/2026" }
            ]
        });
        let load = |def: &Value, day: &str| {
            let mut v = plan();
            v["day"] = json!(day);
            v["steps"] = json!([{ "kind": "table_dated", "name": "t", "def": def }]);
            topic::Plan::load(&v)
        };
        for (x, day, want) in [
            (5, "2026-03-31", "old"),
            (5, "2026-04-01", "new"),
            (1, "2026-03-31", "before"),
            (1, "2026-04-01", "after"),
        ] {
            let row = js::from_json(&json!({ "x": x }));
            let o = load(&def, day).unwrap().decide(&row).unwrap();
            assert_eq!(js::to_json(o.get("r").unwrap()), json!(want), "{}", day);
        }
        def["rules"][0]["validTo"] = json!("31/02/2026");
        assert!(load(&def, "2026-04-01").is_err());
    }

    #[test]
    fn js_semantics() {
        use js::*;
        assert!(loose_eq(&V::F(1.0), &V::s("1")));
        assert!(!loose_eq(&V::N, &V::F(0.0)));
        assert_eq!(num_to_string(0.1 + 0.2), "0.30000000000000004");
        assert_eq!(num_to_string(1e21), "1e+21");
        assert_eq!(num_to_string(1e-7), "1e-7");
        assert_eq!(js_round(-2.5), -2.0);
        assert_eq!(js_round(2.5), 3.0);
        assert!(
            str_to_num(" 12 ") == 12.0 && str_to_num("").eq(&0.0) && str_to_num("1,2").is_nan()
        );
    }

    #[test]
    fn made_up_rows_match_the_api() {
        // simulation.ts virtualRow({ seeds: [{a: 100, b: 'x', flag: 1}, {a: 250.5, b: 'y', flag: 0}], spread: 0.15, seed: 7 }, 0)
        let v = agg::Virtual {
            seeds: vec![
                json!({ "a": 100, "b": "x", "flag": 1, "c": { "d": 5.25, "e": "2024-01-01" } }),
                json!({ "a": 250.5, "b": "y", "flag": 0, "c": { "d": 7, "e": "z" } }),
            ],
            spread: 0.15,
            seed: 7.0,
        };
        let rows: Vec<Value> = [0, 1, 2, 99]
            .iter()
            .map(|i| js::to_json(&v.row(*i)))
            .collect();
        let want = json!([{"a":252.8748,"b":"y","flag":0,"c":{"d":7,"e":"2024-01-01"}},{"a":241.8935,"b":"y","flag":0,"c":{"d":7,"e":"z"}},{"a":274.6554,"b":"y","flag":0,"c":{"d":7,"e":"z"}},{"a":244.2191,"b":"y","flag":0,"c":{"d":7,"e":"z"}}]);
        assert_eq!(
            serde_json::to_string(&Value::Array(rows)).unwrap(),
            serde_json::to_string(&want).unwrap()
        );
    }
}
