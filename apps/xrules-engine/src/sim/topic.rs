//! A topic's steps run on one applicant, as the API's `execSteps` (apps/xrules-backend/src/platform/topic-run.ts)
//! runs them: calculations and tables in order, reasons collected across steps (later steps can clear them and read
//! "reasons so far"), the top reason by priority, then the decision and the code sent out.

use super::expr::{self, Flavor, Scope, E};
use super::js::{self, Obj, V};
use super::limits::{Broke, Limits};
use super::segments::Segments;
use super::table::{self, Span, Table};
use regex::Regex;
use serde_json::Value;
use std::collections::{HashMap, HashSet};
use std::rc::Rc;
use std::sync::OnceLock;

#[derive(Debug, Clone)]
pub struct Reason {
    pub code: String,
    pub text: Option<String>,
    pub outcome: String,
    pub result: Option<String>,
    pub priority: f64,
}
#[derive(Debug, Clone, Default)]
pub struct NoReason {
    pub outcome: Option<String>,
    pub result: Option<String>,
}
pub struct Catalogue {
    pub list: Vec<Reason>,
    pub by_code: HashMap<String, usize>,
    pub no_reason: NoReason,
}
impl Catalogue {
    pub fn info(&self, c: &str) -> Reason {
        match self.by_code.get(c) {
            Some(i) => self.list[*i].clone(),
            None => Reason {
                code: c.into(),
                text: Some(c.into()),
                outcome: "Decline".into(),
                result: None,
                priority: 9007199254740991.0,
            },
        }
    }
}

pub struct CalcLine {
    pub name: String,
    pub code: Option<E>,
    pub uses: Vec<String>,
    /// takes one date from another (`__days`)
    pub days: bool,
}
pub enum Step {
    Calc {
        lines: Vec<CalcLine>,
    },
    Table(Box<Table>),
    /// a plain table in a plan made before `strict` tables: the DMN executor, then the API's Else row and ARRAY shaping
    Dmn(Box<Dmn>),
    /// a step that fails every time (a setting it needs is missing): it adds nothing
    Fails,
}
pub struct Dmn {
    rule: crate::hub::router::Rule,
    else_value: Option<Vec<(String, Value)>>,
    collect: bool,
    array: bool,
}
thread_local! {
    static RT: tokio::runtime::Runtime = tokio::runtime::Builder::new_current_thread().build().expect("runtime");
    static REG: crate::engines::rules::nodes::NodeRegistry = crate::engines::rules::nodes::NodeRegistry::new();
}
impl Dmn {
    fn load(st: &Value) -> Dmn {
        let def = st.get("engineDef").cloned().unwrap_or(Value::Null);
        let now = chrono::Utc::now();
        let rule = crate::hub::router::Rule {
            id: "sim".into(),
            name: "sim".into(),
            rule_type: "DECISION_TABLE".into(),
            definition: def,
            status: "ACTIVE".into(),
            project_id: String::new(),
            engine: "rules".into(),
            created_at: now,
            updated_at: now,
        };
        let else_value = st.get("elseRow").and_then(|e| e.as_array()).map(|a| {
            a.iter()
                .map(|x| {
                    (
                        x.get("name")
                            .map(|n| js::to_string(&js::from_json(n)))
                            .unwrap_or_default(),
                        x.get("value").cloned().unwrap_or(Value::Null),
                    )
                })
                .collect()
        });
        Dmn {
            rule,
            else_value,
            collect: st.get("dmnPolicy").and_then(|p| p.as_str()) == Some("COLLECT"),
            array: st
                .get("hitPolicy")
                .and_then(|p| p.as_str())
                .map(|p| p.to_uppercase())
                == Some("ARRAY".into()),
        }
    }
    fn run(&self, input: &Obj) -> Option<V> {
        let inp = js::to_json(&V::O(Rc::new(input.clone())));
        let out = REG
            .with(|reg| {
                RT.with(|rt| {
                    rt.block_on(
                        crate::engines::rules::executor::RulesExecutor::new_stateless(reg)
                            .execute(&self.rule, inp),
                    )
                })
            })
            .ok()?;
        // applyElseRow: nothing matched → the Else row's results
        let empty = match &out {
            Value::Null => true,
            Value::Array(a) => a.is_empty(),
            Value::Object(o) => o.values().all(|v| v.is_null()),
            _ => false,
        };
        let out = match (&self.else_value, empty) {
            (Some(ev), true) => {
                let v = Value::Object(ev.iter().map(|(k, x)| (k.clone(), x.clone())).collect());
                if self.collect || out.is_array() {
                    Value::Array(vec![v])
                } else {
                    v
                }
            }
            _ => out,
        };
        // shapeByHitPolicy: ARRAY gives each output as a column of values
        let out = if self.array {
            let rows: Vec<Value> = match out {
                Value::Array(a) => a,
                Value::Object(o) => vec![Value::Object(o)],
                _ => vec![],
            };
            let mut cols: serde_json::Map<String, Value> = serde_json::Map::new();
            for r in rows {
                if let Value::Object(o) = r {
                    for (k, v) in o {
                        if let Value::Array(a) =
                            cols.entry(k).or_insert_with(|| Value::Array(vec![]))
                        {
                            a.push(v);
                        }
                    }
                }
            }
            Value::Object(cols)
        } else {
            out
        };
        Some(js::from_json(&out))
    }
}

pub struct Plan {
    /// the answer each row already carries (live traffic: what was decided then, in `__recorded`)
    pub recorded: bool,
    pub steps: Vec<Step>,
    /// for each step the days it runs
    pub spans: Vec<Span>,
    /// what every answer must keep, looked at after the last step
    pub limits: Option<Limits>,
    /// the segments the rows of the run are counted by, the same in every version
    pub segments: Option<Segments>,
    pub cat: Catalogue,
    pub types: HashMap<String, String>,
    /// the day every row is decided for, whatever the row or the topic names
    pub day: Option<f64>,
    /// the word the decision date is read from
    pub day_field: Option<String>,
    pub decision_date: Option<Value>,
    pub today: f64,
    pub outcomes: Option<Vec<(String, Option<String>)>>,
    pub nr_outcome: String,
    pub nr_result: Value,
    pub nr_code: Option<String>,
    pub outputs: [Option<String>; 3],
    pub product: Option<String>,
}

fn s_of(v: Option<&Value>) -> Option<String> {
    match v {
        None | Some(Value::Null) => None,
        Some(Value::String(s)) => Some(s.clone()),
        Some(x) => Some(js::to_string(&js::from_json(x))),
    }
}
/// `valid` of a dated step: its first and last day as days since 1970, null where there is none
fn span_of(v: Option<&Value>) -> Span {
    let day = |i: usize| {
        v.and_then(|x| x.get(i))
            .and_then(|x| x.as_f64())
            .map(|d| d * js::DAY)
    };
    (day(0), day(1))
}
fn gets(e: &E, out: &mut Vec<String>) {
    match e {
        E::Get(p) | E::Date(p) => out.push(p.clone()),
        E::Call(_, a) | E::Arr(a) => a.iter().for_each(|x| gets(x, out)),
        E::Not(x) | E::Neg(x) | E::Pos(x) | E::Member(x, _) => gets(x, out),
        E::Bin(_, a, b) | E::And(a, b) | E::Or(a, b) | E::Index(a, b) => {
            gets(a, out);
            gets(b, out)
        }
        E::Cond(a, b, c) => {
            gets(a, out);
            gets(b, out);
            gets(c, out)
        }
        E::Lit(_) => {}
    }
}

impl Plan {
    pub fn load(p: &Value) -> Result<Plan, String> {
        let arr = |v: Option<&Value>| v.and_then(|x| x.as_array()).cloned().unwrap_or_default();
        let mut steps = vec![];
        let mut spans = vec![];
        let mut limits = None;
        let mut segments = None;
        for st in arr(p.get("steps")) {
            // a step of a kind of its own, so that an engine from before the limits refuses the plan
            if st.get("kind").and_then(|k| k.as_str()) == Some("limits") {
                limits = Some(Limits::load(&st)?);
                continue;
            }
            // the same for the named segments: an engine from before them would leave their figures out
            if st.get("kind").and_then(|k| k.as_str()) == Some("segments") {
                segments = Some(Segments::load(&st)?);
                continue;
            }
            // a plan with dates has them around a step of a kind of its own: an engine from before them refuses it
            let dated = st.get("kind").and_then(|k| k.as_str()) == Some("dated");
            spans.push(span_of(st.get("valid")));
            let st = if dated {
                st.get("step").cloned().unwrap_or(Value::Null)
            } else {
                st
            };
            let kind = st.get("kind").and_then(|k| k.as_str()).unwrap_or("");
            let name = st
                .get("name")
                .and_then(|n| n.as_str())
                .unwrap_or("")
                .to_string();
            match kind {
                "calc" => {
                    let mut lines = vec![];
                    for l in arr(st.get("lines")) {
                        let ln = l
                            .get("name")
                            .and_then(|n| n.as_str())
                            .unwrap_or("")
                            .to_string();
                        let text = l.get("code").and_then(|c| c.as_str());
                        let days = text.is_some_and(|c| c.contains("__days("));
                        let code = match text {
                            Some(c) => Some(
                                expr::parse(c, Flavor::Calc)
                                    .map_err(|e| format!("{} · {}: {}", name, ln, e))?,
                            ),
                            None => None,
                        };
                        let mut uses = vec![];
                        if let Some(c) = &code {
                            gets(c, &mut uses);
                        }
                        lines.push(CalcLine {
                            name: ln,
                            code,
                            uses,
                            days,
                        });
                    }
                    steps.push(Step::Calc { lines });
                }
                // a table with dates on its lines has a kind of its own for the same reason
                "table" | "table_dated" => {
                    let mut fx = HashMap::new();
                    if let Some(m) = st.get("formulas").and_then(|f| f.as_object()) {
                        for (k, c) in m {
                            fx.insert(
                                k.clone(),
                                expr::parse(c.as_str().unwrap_or(""), Flavor::Cell)
                                    .map_err(|e| format!("{} · {}: {}", name, k, e))?,
                            );
                        }
                    }
                    let mut res = HashMap::new();
                    if let Some(m) = st.get("results").and_then(|f| f.as_object()) {
                        for (k, r) in m {
                            let code = r.get("code").and_then(|c| c.as_str()).unwrap_or("");
                            res.insert(
                                k.clone(),
                                (
                                    expr::parse(code, Flavor::Cell)
                                        .map_err(|e| format!("{} · {}: {}", name, k, e))?,
                                    r.get("namesWord")
                                        .and_then(|b| b.as_bool())
                                        .unwrap_or(false),
                                ),
                            );
                        }
                    }
                    let def = st.get("def").cloned().unwrap_or(Value::Null);
                    steps.push(Step::Table(Box::new(
                        Table::load(&def, &fx, res).map_err(|e| format!("{}: {}", name, e))?,
                    )));
                }
                "fails" => steps.push(Step::Fails),
                "dmn" => steps.push(Step::Dmn(Box::new(Dmn::load(&st)))),
                other => {
                    return Err(format!(
                        "{}: a {} step is not in the batch path",
                        name, other
                    ))
                }
            }
        }
        let mut list = vec![];
        let mut by_code = HashMap::new();
        for r in arr(p.get("catalogue")) {
            let code = s_of(r.get("code")).unwrap_or_default();
            by_code.entry(code.clone()).or_insert(list.len());
            list.push(Reason {
                code,
                text: s_of(r.get("text")),
                outcome: s_of(r.get("outcome")).unwrap_or_else(|| "undefined".into()),
                result: s_of(r.get("result")),
                priority: r
                    .get("priority")
                    .and_then(|x| x.as_f64())
                    .unwrap_or(f64::NAN),
            });
        }
        let t = p.get("topic").cloned().unwrap_or(Value::Null);
        let nr = t.get("noReason").cloned().unwrap_or(Value::Null);
        let outcomes = t
            .get("outcomes")
            .and_then(|o| o.as_array())
            .filter(|a| !a.is_empty())
            .map(|a| {
                a.iter()
                    .map(|o| {
                        (
                            s_of(o.get("name")).unwrap_or_default(),
                            s_of(o.get("sentAs")).filter(|x| !x.is_empty()),
                        )
                    })
                    .collect()
            });
        let outs = t.get("outputs").cloned().unwrap_or(Value::Null);
        let types = p
            .get("types")
            .and_then(|x| x.as_object())
            .map(|m| {
                m.iter()
                    .map(|(k, v)| (k.clone(), v.as_str().unwrap_or("").to_string()))
                    .collect()
            })
            .unwrap_or_default();
        let day = match p.get("day").filter(|d| !d.is_null()) {
            Some(d) => {
                let d = js::to_date(&js::from_json(d));
                Some(d.ok_or("the day of the run is not a date")?)
            }
            None => None,
        };
        Ok(Plan {
            recorded: p.get("recorded").and_then(|r| r.as_bool()).unwrap_or(false),
            steps,
            spans,
            limits,
            segments,
            cat: Catalogue {
                list,
                by_code,
                no_reason: NoReason {
                    outcome: s_of(nr.get("outcome")),
                    result: s_of(nr.get("result")),
                },
            },
            types,
            day,
            day_field: s_of(t.get("decisionDateField")).filter(|f| !f.is_empty()),
            decision_date: t.get("decisionDate").cloned().filter(|d| !d.is_null()),
            today: p.get("today").and_then(|x| x.as_f64()).unwrap_or(0.0),
            outcomes,
            nr_outcome: s_of(nr.get("outcome")).unwrap_or_else(|| "Approve".into()),
            nr_result: nr.get("result").cloned().unwrap_or(Value::Null),
            nr_code: s_of(nr.get("code")).filter(|c| !c.is_empty()),
            outputs: [
                s_of(outs.get("result")),
                s_of(outs.get("decision")),
                s_of(outs.get("reasons")),
            ],
            product: s_of(p.get("product")),
        })
    }

    fn sent_as(&self, outcome: &str) -> V {
        if let Some(os) = &self.outcomes {
            if let Some(r) = os
                .iter()
                .find(|o| o.0.to_lowercase() == outcome.to_lowercase())
            {
                return V::s(r.1.as_deref().unwrap_or(&r.0));
            }
        }
        V::s(outcome)
    }

    /// the decision date of a row, as decision-day.ts finds it: the day of the run, the row's own "decision date" word,
    /// the word the topic reads it from, the topic's day, else today
    fn today_for(&self, input: &Obj) -> Result<f64, String> {
        if let Some(d) = self.day {
            return Ok(d);
        }
        static R: OnceLock<Regex> = OnceLock::new();
        let r = R.get_or_init(|| {
            Regex::new(r"(?i)^(_|as[ _-]?of[ _-]?)?decision[ _-]?date$|^as[ _-]?of$").unwrap()
        });
        static WS: OnceLock<Regex> = OnceLock::new();
        let ws = WS.get_or_init(|| Regex::new(r"\s+").unwrap());
        let own = input
            .iter()
            .find(|(k, _)| r.is_match(&ws.replace_all(k, " ")))
            .map(|(_, v)| v.clone())
            .filter(|v| v.truthy());
        if let Some(d) = own.as_ref().and_then(js::to_date) {
            return Ok(d);
        }
        let fixed = self
            .decision_date
            .as_ref()
            .map(js::from_json)
            .filter(|v| v.truthy());
        if let Some(f) = &self.day_field {
            let v = table::getter(input, f);
            let blank = v.is_nullish() || v.as_str().is_some_and(|s| s.trim().is_empty());
            if !blank {
                let day = match &v {
                    V::A(_) | V::O(_) => None,
                    _ => table::day_of(&v),
                };
                return day.ok_or_else(|| format!("\"{}\" is not a date", f));
            }
            if fixed.is_none() {
                return Err(format!("\"{}\" is missing", f));
            }
        }
        // a row that names a day nobody can read is decided today, not on the topic's day
        let fixed = fixed.filter(|_| own.is_none());
        Ok(fixed.as_ref().and_then(js::to_date).unwrap_or(self.today))
    }

    /// One applicant through every step. Returns the final output (outcome, reason, reasons and every word set).
    pub fn decide(&self, input: &V) -> Result<Obj, String> {
        self.decide_counted(input).map(|(o, _)| o)
    }

    /// The same, with the limits it broke.
    pub fn decide_counted(&self, input: &V) -> Result<(Obj, Broke), String> {
        let mut input_obj: Obj = match input {
            V::O(o) => (**o).clone(),
            _ => Obj::new(),
        };
        if self.recorded {
            let V::O(o) = input.prop("__recorded") else {
                return Err("no recorded answer".into());
            };
            let mut fin = (*o).clone();
            let Some(l) = &self.limits else {
                return Ok((fin, Broke::default()));
            };
            input_obj.shift_remove("__recorded");
            let today = self.today_for(&input_obj).unwrap_or(self.today);
            let broke = l.apply(&input_obj, &mut fin, &self.outputs, today, true)?;
            return Ok((fin, broke));
        }
        if let Some(p) = input_obj
            .get("product")
            .and_then(|p| p.as_str())
            .map(|p| p.trim())
            .filter(|p| !p.is_empty())
        {
            if self.product.as_deref() != Some(p) {
                return Err(format!(
                    "product {} has its own settings: not in the batch path",
                    p
                ));
            }
        }
        let today = self.today_for(&input_obj)?;
        let mut ctx = input_obj;
        let mut out = Obj::new();
        let mut codes: Vec<String> = vec![];
        let mut decision: Option<String> = None;
        let so_far = |ctx: &mut Obj, codes: &Vec<String>| {
            let infos: Vec<Reason> = codes.iter().map(|c| self.cat.info(c)).collect();
            let top = infos.iter().min_by(|a, b| {
                a.priority
                    .partial_cmp(&b.priority)
                    .unwrap_or(std::cmp::Ordering::Equal)
            });
            let mut outs: Vec<V> = vec![];
            let mut seen = HashSet::new();
            for i in &infos {
                if seen.insert(i.outcome.clone()) {
                    outs.push(V::s(&i.outcome));
                }
            }
            ctx.insert(
                Rc::from("reasons so far"),
                V::A(Rc::new(codes.iter().map(|c| V::s(c)).collect())),
            );
            ctx.insert(Rc::from("outcomes so far"), V::A(Rc::new(outs)));
            ctx.insert(
                Rc::from("top reason so far"),
                top.map(|t| V::s(&t.code)).unwrap_or(V::N),
            );
            ctx.insert(
                Rc::from("top outcome so far"),
                top.map(|t| V::s(&t.outcome)).unwrap_or(V::N),
            );
        };
        so_far(&mut ctx, &codes);
        for (st, span) in self.steps.iter().zip(&self.spans) {
            let o = match st {
                _ if !table::in_force(span, today) => None,
                Step::Fails => None,
                Step::Calc { lines } => Some(self.run_calc(lines, &ctx, today)),
                Step::Table(t) => t.evaluate(&ctx, today, &self.cat),
                Step::Dmn(d) => d.run(&ctx),
            };
            if let Some(o) = o {
                self.take(&o, &mut ctx, &mut out, &mut codes, &mut decision);
            }
            so_far(&mut ctx, &codes);
        }
        // the final answer
        let infos: Vec<Reason> = codes.iter().map(|c| self.cat.info(c)).collect();
        let top = infos
            .iter()
            .min_by(|a, b| {
                a.priority
                    .partial_cmp(&b.priority)
                    .unwrap_or(std::cmp::Ordering::Equal)
            })
            .cloned();
        let set_by_step: HashSet<String> = out.keys().map(|k| k.to_string()).collect();
        let mut fin = out;
        fin.insert(
            Rc::from("reasons"),
            V::A(Rc::new(codes.iter().map(|c| V::s(c)).collect())),
        );
        fin.insert(
            Rc::from("reason"),
            top.as_ref().map(|t| V::s(&t.code)).unwrap_or(V::N),
        );
        // no reason raised, or a step approved in spite of them: the catalogue's default entry (the topic's "no reason" code) gives the text
        let plain = self
            .nr_code
            .as_ref()
            .and_then(|c| self.cat.by_code.get(c))
            .and_then(|i| self.cat.list[*i].text.as_deref());
        let approved = decision
            .as_ref()
            .is_some_and(|d| d.trim().to_lowercase() == self.nr_outcome.trim().to_lowercase());
        let rtext = match (plain, top.as_ref().and_then(|t| t.text.as_deref())) {
            (Some(p), _) if approved => V::s(p),
            (_, Some(t)) => V::s(t),
            (Some(p), None) => V::s(p),
            (None, None) => V::N,
        };
        fin.insert(Rc::from("reasonText"), rtext);
        let outcome = match (&decision, &top) {
            (Some(d), _) => V::s(d),
            (None, Some(t)) => V::s(&t.outcome),
            (None, None) => V::s(&self.nr_outcome),
        };
        let dres = match (&decision, &top) {
            (Some(d), _) => {
                if self.outcomes.is_some() {
                    self.sent_as(d)
                } else {
                    V::s(d)
                }
            }
            (None, Some(t)) => match t.result.as_deref().filter(|r| !r.is_empty()) {
                Some(r) => V::s(r),
                None => self.sent_as(&t.outcome),
            },
            (None, None) => js::from_json(&self.nr_result),
        };
        fin.insert(Rc::from("outcome"), outcome.clone());
        fin.insert(Rc::from("decisionResult"), dres.clone());
        // a step that sets the result word itself keeps its value (topic-run.ts, 37a8d2f)
        if let Some(k) = &self.outputs[0] {
            if !set_by_step.contains(k.as_str()) {
                fin.insert(Rc::from(k.as_str()), dres);
            }
        }
        if let Some(k) = &self.outputs[1] {
            fin.insert(Rc::from(k.as_str()), outcome);
        }
        if let Some(k) = &self.outputs[2] {
            fin.insert(
                Rc::from(k.as_str()),
                V::A(Rc::new(codes.iter().map(|c| V::s(c)).collect())),
            );
        }
        let broke = match &self.limits {
            Some(l) => l.apply(&ctx, &mut fin, &self.outputs, today, false)?,
            None => Broke::default(),
        };
        Ok((fin, broke))
    }

    fn take(
        &self,
        o: &V,
        ctx: &mut Obj,
        out: &mut Obj,
        codes: &mut Vec<String>,
        decision: &mut Option<String>,
    ) {
        match o {
            V::A(xs) => {
                for x in xs.iter() {
                    // "every line with its result": the lines that did not match set nothing
                    if let V::O(m) = x {
                        if let Some(V::B(false)) = m.get("_match") {
                            continue;
                        }
                    }
                    self.take(x, ctx, out, codes, decision);
                }
            }
            V::O(m) => {
                if let Some(V::A(cl)) = m.get("clear") {
                    let specs: Vec<String> = cl.iter().map(js::to_string).collect();
                    clear_reasons(codes, &specs, &self.cat);
                }
                for (k, v) in m.iter() {
                    let k: &str = k;
                    if k == "reasons" {
                        if let V::A(rs) = v {
                            for c in rs.iter() {
                                let c = js::to_string(c);
                                if !codes.contains(&c) {
                                    codes.push(c);
                                }
                            }
                            continue;
                        }
                    }
                    if k == "setDecision" {
                        if let V::S(d) = v {
                            if !d.trim().is_empty() {
                                *decision = Some(d.trim().to_string());
                                continue;
                            }
                        }
                    }
                    if matches!(
                        k,
                        "reasons"
                            | "reason"
                            | "reasonText"
                            | "outcome"
                            | "decisionResult"
                            | "clear"
                            | "setDecision"
                            | "_errors"
                            | "_trace"
                            | "_unknown"
                            | "lines"
                            | "_match"
                    ) {
                        if k == "lines" {
                            self.take(v, ctx, out, codes, decision);
                        }
                        continue;
                    }
                    ctx.insert(Rc::from(k), v.clone());
                    out.insert(Rc::from(k), v.clone());
                }
            }
            _ => {}
        }
    }

    fn run_calc(&self, lines: &[CalcLine], input: &Obj, today: f64) -> V {
        // the step's own results sit over the run's words (no copy of every word per step)
        let mut sc = CalcScope {
            base: input,
            ctx: Obj::new(),
            made: HashSet::new(),
            copies: HashSet::new(),
            gaps: HashSet::new(),
            limit: false,
            types: &self.types,
            today,
        };
        let mut out = Obj::new();
        let mut bad: HashSet<String> = HashSet::new();
        for l in lines {
            let name = l.name.trim();
            match &l.code {
                None => {
                    // a line the API could not compile (or with no formula): it sets nothing and later lines that use it fail
                    if !name.is_empty() {
                        bad.insert(name.to_string());
                    }
                }
                Some(code) => {
                    if l.uses.iter().any(|u| bad.contains(u)) {
                        bad.insert(name.to_string());
                        continue;
                    }
                    let copied = match code {
                        E::Get(p) if sc.is_text(p) => Some(sc.raw(p)),
                        _ => None,
                    };
                    if copied.is_some() {
                        sc.copies.insert(name.to_string());
                    } else {
                        sc.copies.remove(name);
                    }
                    let v = copied.unwrap_or_else(|| expr::eval(code, &sc, Flavor::Calc));
                    if l.days {
                        sc.gaps.insert(name.to_string());
                    } else {
                        sc.gaps.remove(name);
                    }
                    sc.made.insert(name.to_string());
                    sc.ctx.insert(Rc::from(name), v.clone());
                    out.insert(Rc::from(name), v);
                }
            }
        }
        V::O(Rc::new(out))
    }
}

fn clear_reasons(codes: &mut Vec<String>, specs: &[String], cat: &Catalogue) {
    static R: OnceLock<Regex> = OnceLock::new();
    let r = R.get_or_init(|| Regex::new(r"(?i)^outcome\s*[:=]?\s*(.+)$").unwrap());
    codes.retain(|c| {
        !specs.iter().any(|sp| {
            let t = sp.trim();
            if t.eq_ignore_ascii_case("all") {
                return true;
            }
            match r.captures(t) {
                Some(m) => cat.info(c).outcome.to_lowercase() == m[1].trim().to_lowercase(),
                None => t == c,
            }
        })
    });
}

/// One formula with types of its own, as a calculation with this one line works it out.
pub(super) fn calc_one(code: &E, base: &Obj, types: &HashMap<String, String>, today: f64) -> V {
    let sc = CalcScope {
        base,
        ctx: Obj::new(),
        made: HashSet::new(),
        copies: HashSet::new(),
        gaps: HashSet::new(),
        limit: true,
        types,
        today,
    };
    match code {
        E::Get(p) if sc.is_text(p) => sc.raw(p),
        _ => expr::eval(code, &sc, Flavor::Calc),
    }
}

struct CalcScope<'a> {
    base: &'a Obj,
    ctx: Obj,
    made: HashSet<String>,
    /// results that are the plain copy of a text word: they go on as that word
    copies: HashSet<String>,
    /// results of a line with `__days`: without the dates they are blank, where any other NaN is not
    gaps: HashSet<String>,
    /// the condition of a limit: every NaN is blank
    limit: bool,
    types: &'a HashMap<String, String>,
    today: f64,
}
impl<'a> CalcScope<'a> {
    /// getter over the step's results, then the run's words
    fn raw(&self, p: &str) -> V {
        if let Some(v) = self.ctx.get(p) {
            return v.clone();
        }
        if self.base.contains_key(p) {
            return self.base.get(p).cloned().unwrap_or(V::U);
        }
        let first = p.split('.').next().unwrap_or("");
        let root = if self.ctx.contains_key(first) {
            &self.ctx
        } else {
            self.base
        };
        table::getter(root, p)
    }
    fn is_text(&self, p: &str) -> bool {
        if self.made.contains(p) {
            self.copies.contains(p)
        } else {
            self.types.get(p).map_or(false, |t| t == "text")
        }
    }
    /// every word as one map (ASSIGN without a key reads them all)
    fn merged(&self) -> Obj {
        let mut m = self.base.clone();
        for (k, v) in self.ctx.iter() {
            m.insert(k.clone(), v.clone());
        }
        m
    }
}
impl<'a> Scope for CalcScope<'a> {
    fn get(&self, p: &str) -> V {
        let raw = self.raw(p);
        if self.copies.contains(p) {
            table::as_word_value(raw, Some("text"))
        } else if self.made.contains(p) {
            raw
        } else {
            table::as_word_value(
                raw,
                self.types
                    .get(p)
                    .map(|s| s.as_str())
                    .filter(|s| !s.is_empty()),
            )
        }
    }
    fn text(&self, p: &str) -> V {
        if self.is_text(p) {
            self.raw(p)
        } else {
            self.get(p)
        }
    }
    fn blank(&self, p: &str) -> bool {
        let x = self.raw(p);
        let nan = matches!(x, V::F(f) if f.is_nan());
        x.is_nullish() || x.is_empty_str() || (nan && (self.limit || self.gaps.contains(p)))
    }
    fn assign_ctx(&self, name: &str) -> (V, String) {
        let all = self.merged();
        let pinned = match all.get(format!("Split.{}", name).as_str()) {
            Some(v) if !v.is_nullish() => v.clone(),
            _ => all.get("Split").map(|s| s.prop(name)).unwrap_or(V::U),
        };
        // JSON.stringify(Object.fromEntries(Object.entries(ctx).filter(([p]) => p.includes('.')).sort()))
        let mut ks: Vec<(&Rc<str>, &V)> = all.iter().filter(|(k, _)| k.contains('.')).collect();
        ks.sort_by(|a, b| a.0.encode_utf16().cmp(b.0.encode_utf16()));
        let o: serde_json::Map<String, Value> = ks
            .into_iter()
            .filter(|(_, v)| !matches!(v, V::U))
            .map(|(k, v)| (k.to_string(), js::to_json(v)))
            .collect();
        (
            pinned,
            serde_json::to_string(&Value::Object(o)).unwrap_or_default(),
        )
    }
    fn today(&self) -> f64 {
        self.today
    }
}
