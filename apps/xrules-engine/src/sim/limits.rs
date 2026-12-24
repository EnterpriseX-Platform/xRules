//! The limits every decision must keep, applied to one answer after its last step, as the API applies them
//! (apps/xrules-backend/src/platform/limits-run.ts): one that is only recorded leaves the answer as it is, one that is
//! enforced can only make it stricter. The plan brings the conditions as code, what each needs and how strict every
//! outcome is (limit-words.ts `limitsStep`).

use super::expr::{self, Flavor, E};
use super::js::{self, Obj, V};
use super::table;
use super::topic::calc_one;
use serde_json::Value;
use std::collections::HashMap;
use std::rc::Rc;

/// What an enforced limit does to a decision that breaks it.
struct Enforced {
    rank: f64,
    reason: String,
    text: String,
    outcome: String,
    sent: String,
    priority: f64,
}
pub struct Limit {
    pub id: String,
    code: E,
    types: HashMap<String, String>,
    /// results without which the limit is not looked at
    needs: Vec<String>,
    enforced: Option<Enforced>,
}
pub struct Limits {
    ranks: HashMap<String, f64>,
    pub list: Vec<Limit>,
}

/// The limits a decision broke (their places in the list), and whether one of them changed it.
#[derive(Debug, Default, PartialEq)]
pub struct Broke {
    pub limits: Vec<usize>,
    pub turned: bool,
}

fn text(v: &Value, k: &str) -> String {
    v.get(k).and_then(|x| x.as_str()).unwrap_or("").to_string()
}
fn list<'a>(v: &'a Value, k: &str) -> &'a [Value] {
    match v.get(k) {
        Some(Value::Array(a)) => a,
        _ => &[],
    }
}
fn map<T>(v: &Value, k: &str, f: fn(&Value) -> T) -> HashMap<String, T> {
    match v.get(k) {
        Some(Value::Object(m)) => m.iter().map(|(k, x)| (k.clone(), f(x))).collect(),
        _ => HashMap::new(),
    }
}
fn word(v: &V) -> String {
    if v.is_nullish() {
        return String::new();
    }
    js::to_string(v).trim().to_lowercase()
}
fn blank(v: &V) -> bool {
    v.is_nullish() || v.is_empty_str() || matches!(v, V::F(f) if f.is_nan())
}

impl Limits {
    pub fn load(st: &Value) -> Result<Limits, String> {
        let mut all = vec![];
        for l in list(st, "limits") {
            let id = text(l, "id");
            let code = expr::parse(&text(l, "code"), Flavor::Calc)
                .map_err(|e| format!("Limits · {}: {}", id, e))?;
            let number = |k: &str, or: f64| l.get(k).and_then(|x| x.as_f64()).unwrap_or(or);
            let enforced = l.get("enforce").and_then(|x| x.as_bool()) == Some(true);
            all.push(Limit {
                code,
                types: map(l, "types", |v| v.as_str().unwrap_or("").to_string()),
                needs: list(l, "needs")
                    .iter()
                    .filter_map(|x| x.as_str().map(String::from))
                    .collect(),
                enforced: enforced.then(|| Enforced {
                    rank: number("rank", 2.0),
                    reason: text(l, "reason"),
                    text: text(l, "text"),
                    outcome: text(l, "outcome"),
                    sent: text(l, "sent"),
                    priority: number("priority", 0.0),
                }),
                id,
            });
        }
        Ok(Limits {
            ranks: map(st, "ranks", |v| v.as_f64().unwrap_or(0.0)),
            list: all,
        })
    }

    /// `ctx`: the request and what the steps worked out; `fin`: the answer, changed when an enforced limit is broken.
    /// `count_only`: an answer that was given already is counted, never changed.
    pub fn apply(
        &self,
        ctx: &Obj,
        fin: &mut Obj,
        outputs: &[Option<String>; 3],
        today: f64,
        count_only: bool,
    ) -> Result<Broke, String> {
        let mut scope = ctx.clone();
        for (k, v) in fin.iter() {
            scope.insert(k.clone(), v.clone());
        }
        let mut broke = Broke::default();
        for (i, l) in self.list.iter().enumerate() {
            if l.needs.iter().any(|w| blank(&table::getter(&scope, w))) {
                continue;
            }
            match calc_one(&l.code, &scope, &l.types, today) {
                v @ (V::U | V::N | V::B(_) | V::F(_)) => {
                    if v.truthy() {
                        broke.limits.push(i);
                    }
                }
                // no yes and no no: without the limit there is no decision
                _ if l.enforced.is_some() && !count_only => {
                    return Err(format!("the limit {} can't be worked out", l.id))
                }
                _ => {}
            }
        }
        if !count_only {
            broke.turned = self.enforce(&broke.limits, fin, outputs);
        }
        Ok(broke)
    }

    fn enforce(&self, broke: &[usize], fin: &mut Obj, outputs: &[Option<String>; 3]) -> bool {
        let on: Vec<(&str, &Enforced)> = broke
            .iter()
            .filter_map(|i| {
                let l = &self.list[*i];
                l.enforced.as_ref().map(|e| (l.id.as_str(), e))
            })
            .collect();
        // the strictest, then the priority of its reason, then the id
        let top = on.iter().min_by(|(x, a), (y, b)| {
            b.rank
                .total_cmp(&a.rank)
                .then(a.priority.total_cmp(&b.priority))
                .then(x.cmp(y))
        });
        let Some((_, top)) = top else { return false };
        let was = word(fin.get("outcome").unwrap_or(&V::U));
        let mut reasons: Vec<V> = match fin.get("reasons") {
            Some(V::A(a)) => a.to_vec(),
            _ => vec![],
        };
        let before = reasons.len();
        for (_, e) in &on {
            let code = e.reason.as_str();
            if !reasons.iter().any(|r| r.as_str() == Some(code)) {
                reasons.push(V::s(code));
            }
        }
        if reasons.len() > before {
            let all = V::A(Rc::new(reasons));
            if let Some(k) = &outputs[2] {
                fin.insert(Rc::from(k.as_str()), all.clone());
            }
            fin.insert(Rc::from("reasons"), all);
        }
        let turned = top.rank > self.ranks.get(&was).copied().unwrap_or(0.0)
            && top.outcome.trim().to_lowercase() != was;
        if turned {
            fin.insert(Rc::from("outcome"), V::s(&top.outcome));
            fin.insert(Rc::from("reason"), V::s(&top.reason));
            fin.insert(Rc::from("reasonText"), V::s(&top.text));
            fin.insert(Rc::from("decisionResult"), V::s(&top.sent));
            // also where a step set the word itself: what other systems read must say the same
            for (k, v) in [(&outputs[0], &top.sent), (&outputs[1], &top.outcome)] {
                if let Some(k) = k {
                    fin.insert(Rc::from(k.as_str()), V::s(v));
                }
            }
        }
        turned
    }
}

#[cfg(test)]
mod tests {
    use super::super::agg::{self, Agg, Spec};
    use super::super::topic::Plan;
    use super::*;
    use serde_json::json;

    fn limit(id: &str, code: &str, needs: Value) -> Value {
        json!({ "id": id, "code": code, "types": { "income": "number" }, "needs": needs, "enforce": false })
    }
    fn enforced(id: &str, over: f64, reason: &str, outcome: &str, priority: f64) -> Value {
        let mut l = limit(id, &format!("__get(\"DSR\") > {}", over), json!(["DSR"]));
        let more = json!({
            "enforce": true, "rank": if outcome == "Refer" { 1 } else { 2 }, "reason": reason,
            "text": format!("Text {}", reason), "outcome": outcome, "sent": outcome, "priority": priority
        });
        for (k, v) in more.as_object().unwrap() {
            l[k.as_str()] = v.clone();
        }
        l
    }
    fn step(limits: Vec<Value>) -> Value {
        json!({ "kind": "limits", "name": "Limits", "ranks": { "refer": 1, "decline": 2, "reject": 2 }, "limits": limits })
    }
    fn answer() -> Value {
        json!({ "outcome": "Approve", "reason": null, "reasonText": null, "reasons": [], "decisionResult": "Approve", "DSR": 0.7 })
    }
    fn obj(v: &Value) -> Obj {
        match js::from_json(v) {
            V::O(o) => (*o).clone(),
            _ => Obj::new(),
        }
    }
    fn run(limits: Vec<Value>, ctx: Value, fin: Value) -> Result<(Value, Broke), String> {
        let mut a = answer();
        for (k, v) in fin.as_object().unwrap() {
            a[k.as_str()] = v.clone();
        }
        let mut a = obj(&a);
        let outs = [None, None, None];
        let l = Limits::load(&step(limits))?;
        let broke = l.apply(&obj(&ctx), &mut a, &outs, 0.0, false)?;
        Ok((js::to_json(&V::O(Rc::new(a))), broke))
    }

    // the same rows as src/__tests__/limits-run.test.ts of the API
    #[test]
    fn one_that_is_only_recorded_leaves_the_answer() {
        let l = |code: &str| vec![limit("a", code, json!(["DSR"]))];
        let (o, b) = run(l("__get(\"DSR\") > 0.6"), json!({}), json!({})).unwrap();
        assert_eq!((o, b.limits, b.turned), (answer(), vec![0], false));
        let (_, b) = run(l("__get(\"DSR\") > 0.8"), json!({}), json!({})).unwrap();
        assert_eq!(b, Broke::default());
    }

    #[test]
    fn an_enforced_one_changes_an_approval_and_the_words_of_the_product() {
        let mut l = enforced("a", 0.6, "L1", "Decline", 10.0);
        l["sent"] = json!("D9");
        let mut a = obj(&answer());
        for (k, v) in [("reasons", json!(["R1"])), ("final", json!("Approve"))] {
            a.insert(Rc::from(k), js::from_json(&v));
        }
        let outs = ["final", "answer", "codes"].map(|x| Some(x.to_string()));
        let l = Limits::load(&step(vec![l])).unwrap();
        let b = l.apply(&Obj::new(), &mut a, &outs, 0.0, false).unwrap();
        assert!(b.turned);
        let o = js::to_json(&V::O(Rc::new(a)));
        for (k, want) in [
            ("outcome", json!("Decline")),
            ("reason", json!("L1")),
            ("reasonText", json!("Text L1")),
            ("decisionResult", json!("D9")),
            ("reasons", json!(["R1", "L1"])),
            ("final", json!("D9")),
            ("answer", json!("Decline")),
            ("codes", json!(["R1", "L1"])),
        ] {
            assert_eq!(o[k], want, "{k}");
        }
    }

    #[test]
    fn it_never_makes_a_decision_milder() {
        for (to, was, now, turned) in [
            ("Refer", "Reject", "Reject", false),
            ("Decline", "Refer", "Decline", true),
            ("Refer", "refer", "refer", false),
            ("Refer", "Fast lane", "Refer", true),
        ] {
            let l = vec![enforced("a", 0.6, "L1", to, 10.0)];
            let (o, b) = run(l, json!({}), json!({ "outcome": was })).unwrap();
            assert_eq!((&o["outcome"], b.turned), (&json!(now), turned), "{was}");
            assert_eq!(o["reasons"], json!(["L1"]), "{was}");
        }
    }

    #[test]
    fn of_several_the_strictest_counts() {
        let l = vec![
            enforced("d", 0.6, "L1", "Refer", 1.0),
            enforced("c", 0.5, "L3", "Decline", 5.0),
            enforced("b", 0.4, "L2", "Decline", 5.0),
            enforced("a", 0.3, "L2", "Decline", 9.0),
        ];
        let (o, b) = run(l, json!({}), json!({})).unwrap();
        assert_eq!(b.limits, vec![0, 1, 2, 3]);
        assert_eq!(o["reason"], json!("L2"));
        assert_eq!(o["reasons"], json!(["L1", "L3", "L2"]));
    }

    #[test]
    fn a_result_that_was_not_worked_out_is_not_looked_at() {
        for dsr in [json!(null), json!("")] {
            let mut l = enforced("a", 0.0, "L1", "Decline", 1.0);
            l["code"] = json!("__get(\"DSR\") < 0.9");
            let (_, b) = run(vec![l], json!({}), json!({ "DSR": dsr })).unwrap();
            assert_eq!(b, Broke::default());
        }
        let l = vec![limit("b", "__blank(\"DSR\")", json!([]))];
        let (_, b) = run(l, json!({}), json!({ "DSR": null })).unwrap();
        assert_eq!(b.limits, vec![0]);
        let l = vec![limit("c", "__get(\"income\") < 10", json!([]))];
        assert_eq!(run(l, json!({}), json!({})).unwrap().1.limits, vec![0]);
    }

    #[test]
    fn an_enforced_one_without_a_yes_or_no_stops_the_decision() {
        let mut l = enforced("a", 0.6, "L1", "Decline", 10.0);
        l["code"] = json!("\"yes\"");
        let e = run(vec![l], json!({}), json!({})).unwrap_err();
        assert!(e.contains("can't be worked out"), "{e}");
        let l = vec![limit("a", "\"yes\"", json!([]))];
        assert_eq!(run(l, json!({}), json!({})).unwrap().1, Broke::default());
    }

    /// per version of a simulation: how many decisions broke each limit and how many a limit changed; an answer that was
    /// given already is counted and stays
    #[test]
    fn a_simulation_counts_them_per_version() {
        let limits = || step(vec![enforced("a", 0.6, "L1", "Decline", 1.0)]);
        let decided = Plan::load(&json!({
            "today": 0, "steps": [
                { "kind": "calc", "name": "calc", "lines": [{ "name": "DSR", "code": "__get(\"x\") / 10" }] },
                limits()
            ]
        }));
        let recorded = Plan::load(&json!({ "recorded": true, "steps": [limits()] }));
        let (decided, recorded) = (decided.unwrap(), recorded.unwrap());
        let spec = Spec::load(&json!({ "approve": ["Approve"] }));
        let rows: Vec<V> = [(9, 0.9), (8, 0.1), (1, 0.7)]
            .iter()
            .map(|(x, dsr)| {
                let then = json!({ "outcome": "Approve", "DSR": dsr });
                js::from_json(&json!({ "x": x, "__recorded": then }))
            })
            .collect();
        let mut it = rows.into_iter().enumerate();
        let (g, _, _) = agg::aggregate(&[&decided, &recorded], &spec, &mut it).unwrap();
        let mut all = Agg::new(2);
        agg::merge(&mut all, &g);
        agg::merge(&mut all, &g);
        let out = agg::to_json(&all);
        for (v, approved, turned) in [(0usize, 2.0, 4.0), (1, 6.0, 0.0)] {
            assert_eq!(out["v"][v]["limits"]["a"].as_f64(), Some(4.0));
            assert_eq!(out["v"][v]["turned"].as_f64(), Some(turned));
            assert_eq!(out["v"][v]["approved"].as_f64(), Some(approved));
        }
    }
}
