//! The formulas the API compiles (apps/xrules-backend/src/services/expr.ts → JavaScript text) parsed once and run
//! here with JavaScript's meaning. Only that output is accepted: `__get("word")`, literals, operators, `a ? b : c`,
//! calls to the calculation functions and `Math.*`. Anything else is refused when the plan is loaded, and the
//! simulation then stays on the API's own path.

use super::js::{self, V};
use sha2::{Digest, Sha256};
use std::rc::Rc;

#[derive(Debug, Clone)]
pub enum Lit {
    U,
    N,
    B(bool),
    F(f64),
    S(String),
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Flavor {
    /// a calculation line (CALC_FUNCS)
    Calc,
    /// a formula inside a table cell or result (DATE_FUNCS + SMALL_FUNCS)
    Cell,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum F {
    Sum,
    Avg,
    Count,
    Min,
    Max,
    Round,
    RoundDown,
    RoundUp,
    Ln,
    Exp,
    Or,
    And,
    Not,
    If,
    Today,
    Date,
    Days,
    Months,
    Years,
    AddDays,
    DaysLess,
    Left,
    Right,
    Mid,
    Len,
    Upper,
    Lower,
    Trim,
    StartsWith,
    EndsWith,
    Split,
    Item,
    Has,
    Contains,
    Worst,
    CountAtLeast,
    Text,
    Zip,
    AnyPair,
    CountPairs,
    Assign,
    Blank,
    // Math.*
    MFloor,
    MCeil,
    MRound,
    MAbs,
    MMin,
    MMax,
    MPow,
    MSqrt,
    MLog,
    MExp,
    MTrunc,
    MSign,
    MLog10,
}

#[derive(Debug, Clone)]
pub enum E {
    Lit(Lit),
    Get(String),
    /// a word that is a date, read as it was sent
    Date(String),
    Call(F, Vec<E>),
    Arr(Vec<E>),
    Not(Box<E>),
    Neg(Box<E>),
    Pos(Box<E>),
    Bin(&'static str, Box<E>, Box<E>),
    And(Box<E>, Box<E>),
    Or(Box<E>, Box<E>),
    Cond(Box<E>, Box<E>, Box<E>),
    Member(Box<E>, String),
    Index(Box<E>, Box<E>),
}

fn func(name: &str, fl: Flavor) -> Option<F> {
    use F::*;
    let common = match name {
        "TODAY" => Some(Today),
        "DATE" => Some(Date),
        "DAYS" => Some(Days),
        "MONTHS" => Some(Months),
        "YEARS" => Some(Years),
        "ADD_DAYS" => Some(AddDays),
        "__days" => Some(DaysLess),
        "LEFT" => Some(Left),
        "RIGHT" => Some(Right),
        "MID" => Some(Mid),
        "LEN" => Some(Len),
        "UPPER" => Some(Upper),
        "LOWER" => Some(Lower),
        "TRIM" => Some(Trim),
        "STARTSWITH" => Some(StartsWith),
        "ENDSWITH" => Some(EndsWith),
        "SPLIT" => Some(Split),
        "ITEM" => Some(Item),
        "__has" => Some(Has),
        "CONTAINS" => Some(Contains),
        "WORST" => Some(Worst),
        "COUNT_AT_LEAST" => Some(CountAtLeast),
        "TEXT" => Some(Text),
        "ZIP" => Some(Zip),
        "ANY_PAIR" => Some(AnyPair),
        "COUNT_PAIRS" => Some(CountPairs),
        "IF" => Some(If),
        "MIN" => Some(Min),
        "MAX" => Some(Max),
        "ROUND" => Some(Round),
        "OR" => Some(Or),
        "AND" => Some(And),
        "SUM" => Some(Sum),
        "Math.floor" => Some(MFloor),
        "Math.ceil" => Some(MCeil),
        "Math.round" => Some(MRound),
        "Math.abs" => Some(MAbs),
        "Math.min" => Some(MMin),
        "Math.max" => Some(MMax),
        "Math.pow" => Some(MPow),
        "Math.sqrt" => Some(MSqrt),
        "Math.log" => Some(MLog),
        "Math.exp" => Some(MExp),
        "Math.trunc" => Some(MTrunc),
        "Math.sign" => Some(MSign),
        "Math.log10" => Some(MLog10),
        _ => None,
    };
    if common.is_some() {
        return common;
    }
    if fl == Flavor::Calc {
        return match name {
            "AVG" | "AVERAGE" => Some(Avg),
            "COUNT" => Some(Count),
            "ROUNDDOWN" | "ROUND_DOWN" => Some(RoundDown),
            "ROUNDUP" | "ROUND_UP" => Some(RoundUp),
            "LN" => Some(Ln),
            "EXP" => Some(Exp),
            "NOT" => Some(Not),
            "MINIMUM" | "LOWEST" => Some(Min),
            "MAXIMUM" | "HIGHEST" => Some(Max),
            "ASSIGN" => Some(Assign),
            "__blank" => Some(Blank),
            _ => None,
        };
    }
    None
}

// ------------------------------------------------------------------ tokens
#[derive(Debug, Clone, PartialEq)]
enum T {
    Num(f64),
    Str(String),
    Id(String),
    P(&'static str),
}

fn lex(src: &str) -> Result<Vec<T>, String> {
    let c: Vec<char> = src.chars().collect();
    let mut i = 0;
    let mut out = vec![];
    const PUNCT: [&str; 25] = [
        "===", "!==", "==", "!=", "<=", ">=", "&&", "||", "**", "<", ">", "+", "-", "*", "/", "%",
        "!", "?", ":", "(", ")", ",", "[", "]", ".",
    ];
    while i < c.len() {
        let ch = c[i];
        if ch.is_whitespace() {
            i += 1;
            continue;
        }
        if ch.is_ascii_digit() || (ch == '.' && i + 1 < c.len() && c[i + 1].is_ascii_digit()) {
            let st = i;
            while i < c.len() && (c[i].is_ascii_digit() || c[i] == '.') {
                i += 1;
            }
            if i < c.len() && (c[i] == 'e' || c[i] == 'E') {
                let save = i;
                i += 1;
                if i < c.len() && (c[i] == '+' || c[i] == '-') {
                    i += 1;
                }
                if i < c.len() && c[i].is_ascii_digit() {
                    while i < c.len() && c[i].is_ascii_digit() {
                        i += 1;
                    }
                } else {
                    i = save;
                }
            }
            let s: String = c[st..i].iter().collect();
            out.push(T::Num(s.parse().map_err(|_| format!("bad number {}", s))?));
            continue;
        }
        if ch == '"' || ch == '\'' {
            let q = ch;
            i += 1;
            let mut s = String::new();
            while i < c.len() && c[i] != q {
                if c[i] == '\\' && i + 1 < c.len() {
                    i += 1;
                    match c[i] {
                        'n' => s.push('\n'),
                        't' => s.push('\t'),
                        'r' => s.push('\r'),
                        'b' => s.push('\u{8}'),
                        'f' => s.push('\u{c}'),
                        'u' if i + 4 < c.len() => {
                            let h: String = c[i + 1..i + 5].iter().collect();
                            let cp = u32::from_str_radix(&h, 16).map_err(|_| "bad escape")?;
                            i += 4;
                            // a surrogate pair written as two \u escapes
                            if (0xD800..0xDC00).contains(&cp)
                                && i + 6 < c.len()
                                && c[i + 1] == '\\'
                                && c[i + 2] == 'u'
                            {
                                let h2: String = c[i + 3..i + 7].iter().collect();
                                if let Ok(lo) = u32::from_str_radix(&h2, 16) {
                                    if (0xDC00..0xE000).contains(&lo) {
                                        s.push(
                                            char::from_u32(
                                                0x10000 + ((cp - 0xD800) << 10) + (lo - 0xDC00),
                                            )
                                            .unwrap_or('\u{fffd}'),
                                        );
                                        i += 6;
                                        i += 1;
                                        continue;
                                    }
                                }
                            }
                            s.push(char::from_u32(cp).unwrap_or('\u{fffd}'));
                        }
                        x => s.push(x),
                    }
                } else {
                    s.push(c[i]);
                }
                i += 1;
            }
            if i >= c.len() {
                return Err("unclosed text".into());
            }
            i += 1;
            out.push(T::Str(s));
            continue;
        }
        if ch.is_alphabetic() || ch == '_' || ch == '$' {
            let st = i;
            while i < c.len() && (c[i].is_alphanumeric() || c[i] == '_' || c[i] == '$') {
                i += 1;
            }
            out.push(T::Id(c[st..i].iter().collect()));
            continue;
        }
        let rest: String = c[i..(i + 3).min(c.len())].iter().collect();
        match PUNCT.iter().find(|p| rest.starts_with(**p)) {
            Some(p) => {
                out.push(T::P(p));
                i += p.chars().count();
            }
            None => return Err(format!("unexpected '{}'", ch)),
        }
    }
    Ok(out)
}

// ------------------------------------------------------------------ parser (JavaScript precedence)
struct P<'a> {
    t: &'a [T],
    i: usize,
    fl: Flavor,
}
impl<'a> P<'a> {
    fn peek(&self) -> Option<&T> {
        self.t.get(self.i)
    }
    fn is(&self, p: &str) -> bool {
        matches!(self.peek(), Some(T::P(x)) if *x == p)
    }
    fn eat(&mut self, p: &str) -> bool {
        if self.is(p) {
            self.i += 1;
            true
        } else {
            false
        }
    }
    fn expect(&mut self, p: &str) -> Result<(), String> {
        if self.eat(p) {
            Ok(())
        } else {
            Err(format!("expected {}", p))
        }
    }
    fn cond(&mut self) -> Result<E, String> {
        let c = self.or()?;
        if self.eat("?") {
            let a = self.cond()?;
            self.expect(":")?;
            let b = self.cond()?;
            return Ok(E::Cond(Box::new(c), Box::new(a), Box::new(b)));
        }
        Ok(c)
    }
    fn or(&mut self) -> Result<E, String> {
        let mut l = self.and()?;
        while self.eat("||") {
            l = E::Or(Box::new(l), Box::new(self.and()?));
        }
        Ok(l)
    }
    fn and(&mut self) -> Result<E, String> {
        let mut l = self.eq()?;
        while self.eat("&&") {
            l = E::And(Box::new(l), Box::new(self.eq()?));
        }
        Ok(l)
    }
    fn eq(&mut self) -> Result<E, String> {
        let mut l = self.rel()?;
        loop {
            let op = ["===", "!==", "==", "!="].into_iter().find(|p| self.is(p));
            match op {
                Some(op) => {
                    self.i += 1;
                    l = E::Bin(op, Box::new(l), Box::new(self.rel()?));
                }
                None => return Ok(l),
            }
        }
    }
    fn rel(&mut self) -> Result<E, String> {
        let mut l = self.add()?;
        loop {
            let op = ["<=", ">=", "<", ">"].into_iter().find(|p| self.is(p));
            match op {
                Some(op) => {
                    self.i += 1;
                    l = E::Bin(op, Box::new(l), Box::new(self.add()?));
                }
                None => return Ok(l),
            }
        }
    }
    fn add(&mut self) -> Result<E, String> {
        let mut l = self.mul()?;
        loop {
            let op = ["+", "-"].into_iter().find(|p| self.is(p));
            match op {
                Some(op) => {
                    self.i += 1;
                    l = E::Bin(op, Box::new(l), Box::new(self.mul()?));
                }
                None => return Ok(l),
            }
        }
    }
    fn mul(&mut self) -> Result<E, String> {
        let mut l = self.pow()?;
        loop {
            let op = ["*", "/", "%"].into_iter().find(|p| self.is(p));
            match op {
                Some(op) => {
                    self.i += 1;
                    l = E::Bin(op, Box::new(l), Box::new(self.pow()?));
                }
                None => return Ok(l),
            }
        }
    }
    fn pow(&mut self) -> Result<E, String> {
        // -a ** b has no meaning without brackets, as in the API
        let signed = self.is("-") || self.is("+") || self.is("!");
        let l = self.unary()?;
        if self.eat("**") {
            if signed {
                return Err("write brackets around the first value of a power".into());
            }
            return Ok(E::Bin("**", Box::new(l), Box::new(self.pow()?)));
        }
        Ok(l)
    }
    fn unary(&mut self) -> Result<E, String> {
        if self.eat("!") {
            return Ok(E::Not(Box::new(self.unary()?)));
        }
        if self.eat("-") {
            return Ok(E::Neg(Box::new(self.unary()?)));
        }
        if self.eat("+") {
            return Ok(E::Pos(Box::new(self.unary()?)));
        }
        self.postfix()
    }
    fn args(&mut self) -> Result<Vec<E>, String> {
        let mut a = vec![];
        if self.eat(")") {
            return Ok(a);
        }
        loop {
            a.push(self.cond()?);
            if self.eat(")") {
                return Ok(a);
            }
            self.expect(",")?;
        }
    }
    fn postfix(&mut self) -> Result<E, String> {
        let mut e = self.primary()?;
        loop {
            if self.eat(".") {
                match self.peek().cloned() {
                    Some(T::Id(n)) => {
                        self.i += 1;
                        e = E::Member(Box::new(e), n);
                    }
                    _ => return Err("expected a name after '.'".into()),
                }
            } else if self.eat("[") {
                let ix = self.cond()?;
                self.expect("]")?;
                e = E::Index(Box::new(e), Box::new(ix));
            } else if self.is("(") {
                return Err("only named functions can be called".into());
            } else {
                return Ok(e);
            }
        }
    }
    fn primary(&mut self) -> Result<E, String> {
        let t = self.peek().cloned().ok_or("the formula is not finished")?;
        self.i += 1;
        match t {
            T::Num(n) => Ok(E::Lit(Lit::F(n))),
            T::Str(s) => Ok(E::Lit(Lit::S(s))),
            T::P("(") => {
                let e = self.cond()?;
                self.expect(")")?;
                Ok(e)
            }
            T::P("[") => {
                let mut a = vec![];
                if !self.eat("]") {
                    loop {
                        a.push(self.cond()?);
                        if self.eat("]") {
                            break;
                        }
                        self.expect(",")?;
                    }
                }
                Ok(E::Arr(a))
            }
            T::Id(id) => {
                // Math.floor / Math.PI
                let mut name = id.clone();
                if id == "Math" && self.is(".") {
                    if let Some(T::Id(m)) = self.t.get(self.i + 1).cloned() {
                        self.i += 2;
                        name = format!("Math.{}", m);
                        match m.as_str() {
                            "PI" => return Ok(E::Lit(Lit::F(std::f64::consts::PI))),
                            "E" => return Ok(E::Lit(Lit::F(std::f64::consts::E))),
                            _ => {}
                        }
                    }
                }
                match name.as_str() {
                    "true" => return Ok(E::Lit(Lit::B(true))),
                    "false" => return Ok(E::Lit(Lit::B(false))),
                    "null" => return Ok(E::Lit(Lit::N)),
                    "undefined" => return Ok(E::Lit(Lit::U)),
                    "NaN" => return Ok(E::Lit(Lit::F(f64::NAN))),
                    "Infinity" => return Ok(E::Lit(Lit::F(f64::INFINITY))),
                    _ => {}
                }
                if !self.eat("(") {
                    return Err(format!("unknown name {}", name));
                }
                if name == "__get" || name == "__date" {
                    let a = self.args()?;
                    return match a.as_slice() {
                        [E::Lit(Lit::S(p))] if name == "__date" => Ok(E::Date(p.clone())),
                        [E::Lit(Lit::S(p))] => Ok(E::Get(p.clone())),
                        _ => Err(format!("{} takes one word", name)),
                    };
                }
                let f = func(&name, self.fl).ok_or_else(|| format!("unknown function {}", name))?;
                let a = self.args()?;
                Ok(E::Call(f, a))
            }
            other => Err(format!("unexpected {:?}", other)),
        }
    }
}

pub fn parse(src: &str, fl: Flavor) -> Result<E, String> {
    let t = lex(src)?;
    let mut p = P { t: &t, i: 0, fl };
    let e = p.cond()?;
    if p.i != t.len() {
        return Err("text after the end of the formula".into());
    }
    Ok(e)
}

// ------------------------------------------------------------------ running
/// What a formula reads: words, blank checks, ASSIGN's context and the decision date.
pub trait Scope {
    fn get(&self, path: &str) -> V;
    /// a word that is a date: its text is no number, also when it is 20250301
    fn date(&self, path: &str) -> V {
        self.get(path)
    }
    /// a word handed to a text function: a text word keeps its text
    fn text(&self, path: &str) -> V {
        self.get(path)
    }
    fn blank(&self, path: &str) -> bool;
    fn assign_ctx(&self, _name: &str) -> (V, String) {
        (V::U, String::new())
    }
    fn today(&self) -> f64;
}

/// The arguments of a function that are text; the others are positions, lengths and levels (expr.ts `TEXT_ARGS`)
fn text_arg(f: F, i: usize) -> bool {
    use F::*;
    match f {
        Left | Right | Mid | Len | Upper | Lower | Trim | Text | Worst | CountAtLeast => i == 0,
        StartsWith | EndsWith | Contains | Split | Zip => i < 2,
        Item => i == 0 || i == 2,
        AnyPair | CountPairs => i < 3,
        _ => false,
    }
}

/// Does a formula name a word that is a date? The text it gives is a day then
pub fn names_date(e: &E) -> bool {
    match e {
        E::Date(_) => true,
        E::Lit(_) | E::Get(_) => false,
        E::Call(_, a) | E::Arr(a) => a.iter().any(names_date),
        E::Not(x) | E::Neg(x) | E::Pos(x) | E::Member(x, _) => names_date(x),
        E::Bin(_, a, b) | E::And(a, b) | E::Or(a, b) | E::Index(a, b) => {
            names_date(a) || names_date(b)
        }
        E::Cond(a, b, c) => names_date(a) || names_date(b) || names_date(c),
    }
}

pub fn eval(e: &E, s: &dyn Scope, fl: Flavor) -> V {
    match e {
        E::Lit(l) => match l {
            Lit::U => V::U,
            Lit::N => V::N,
            Lit::B(b) => V::B(*b),
            Lit::F(f) => V::F(*f),
            Lit::S(x) => V::s(x),
        },
        E::Get(p) => s.get(p),
        E::Date(p) => s.date(p),
        E::Arr(a) => V::A(Rc::new(a.iter().map(|x| eval(x, s, fl)).collect())),
        E::Not(x) => V::B(!eval(x, s, fl).truthy()),
        E::Neg(x) => V::F(-js::to_number(&eval(x, s, fl))),
        E::Pos(x) => V::F(js::to_number(&eval(x, s, fl))),
        E::And(a, b) => {
            let x = eval(a, s, fl);
            if x.truthy() {
                eval(b, s, fl)
            } else {
                x
            }
        }
        E::Or(a, b) => {
            let x = eval(a, s, fl);
            if x.truthy() {
                x
            } else {
                eval(b, s, fl)
            }
        }
        E::Cond(c, a, b) => {
            if eval(c, s, fl).truthy() {
                eval(a, s, fl)
            } else {
                eval(b, s, fl)
            }
        }
        E::Member(o, k) => eval(o, s, fl).prop(k),
        E::Index(o, i) => {
            let o = eval(o, s, fl);
            let i = eval(i, s, fl);
            let k = match &i {
                V::F(f) if f.fract() == 0.0 && *f >= 0.0 => format!("{}", *f as i64),
                _ => js::to_string(&i),
            };
            o.prop(&k)
        }
        E::Bin(op, a, b) => {
            let x = eval(a, s, fl);
            let y = eval(b, s, fl);
            match *op {
                "+" => js::add(&x, &y),
                "-" => minus(&x, &y),
                "*" => V::F(js::to_number(&x) * js::to_number(&y)),
                "/" => V::F(js::to_number(&x) / js::to_number(&y)),
                "%" => V::F(js::to_number(&x) % js::to_number(&y)),
                "**" => {
                    let (a, b) = (js::to_number(&x), js::to_number(&y));
                    // JavaScript: 1 to a power that is no number, or without end, is no number
                    V::F(if b.is_nan() || (a.abs() == 1.0 && b.is_infinite()) {
                        f64::NAN
                    } else {
                        a.powf(b)
                    })
                }
                "==" => V::B(js::loose_eq(&x, &y)),
                "!=" => V::B(!js::loose_eq(&x, &y)),
                "===" => V::B(js::strict_eq(&x, &y)),
                "!==" => V::B(!js::strict_eq(&x, &y)),
                op => V::B(js::cmp(op, &x, &y)),
            }
        }
        E::Call(f, args) => {
            // IF evaluates both sides in JavaScript too (it is a plain function), so no short cut
            let a: Vec<V> = args
                .iter()
                .enumerate()
                .map(|(i, x)| match x {
                    E::Get(p) if text_arg(*f, i) => s.text(p),
                    _ => eval(x, s, fl),
                })
                .collect();
            call(*f, &a, s, fl)
        }
    }
}

// ------------------------------------------------------------------ functions
fn arg(a: &[V], i: usize) -> V {
    a.get(i).cloned().unwrap_or(V::U)
}
/// execute.service.ts `num`: '' / null / undefined / booleans are not numbers; commas are dropped
pub fn num(x: &V) -> f64 {
    match x {
        V::F(f) => *f,
        V::U | V::N | V::B(_) => f64::NAN,
        V::S(s) if s.is_empty() => f64::NAN,
        _ => js::str_to_num(&js::to_string(x).replace(',', "")),
    }
}
fn flat_deep(a: &[V], out: &mut Vec<V>) {
    for x in a {
        match x {
            V::A(xs) => flat_deep(xs, out),
            _ => out.push(x.clone()),
        }
    }
}
/// SUM(list, "field") reads a field of each item; else every value, lists flattened
fn values(a: &[V]) -> Vec<V> {
    if a.len() == 2 {
        if let (V::A(xs), V::S(f)) = (&a[0], &a[1]) {
            if num(&a[1]).is_nan() {
                return xs.iter().map(|x| x.prop(f)).collect();
            }
        }
    }
    let mut out = vec![];
    flat_deep(a, &mut out);
    out
}
fn nums(a: &[V]) -> Vec<f64> {
    values(a).iter().map(num).filter(|n| !n.is_nan()).collect()
}
fn txt(v: &V) -> String {
    match v {
        V::U | V::N => String::new(),
        V::D(t) => js::iso(*t)[..10].replace('-', ""),
        _ => js::to_string(v),
    }
}
fn cnt(n: &V, d: f64) -> f64 {
    let x = js::to_number(n);
    if matches!(n, V::U | V::N) || n.is_empty_str() || x.is_nan() {
        d
    } else {
        x.floor().max(0.0)
    }
}
fn utf16(s: &str) -> Vec<u16> {
    s.encode_utf16().collect()
}
fn from16(x: &[u16]) -> String {
    String::from_utf16_lossy(x)
}
/// JavaScript's String.prototype.slice on UTF-16 units
fn slice(s: &str, a: f64, b: Option<f64>) -> String {
    let u = utf16(s);
    let n = u.len() as f64;
    let norm = |x: f64| -> usize { (if x < 0.0 { (n + x).max(0.0) } else { x.min(n) }) as usize };
    let a = norm(a);
    let b = norm(b.unwrap_or(n));
    if a >= b {
        String::new()
    } else {
        from16(&u[a..b])
    }
}
fn as_list(v: &V) -> Vec<V> {
    match v {
        V::A(a) => a.as_ref().clone(),
        _ => txt_or_empty(v)
            .split(':')
            .map(|s| s.trim())
            .filter(|s| !s.is_empty())
            .map(V::s)
            .collect(),
    }
}
fn txt_or_empty(v: &V) -> String {
    // String(v ?? '')
    if v.is_nullish() {
        String::new()
    } else {
        js::to_string(v)
    }
}
fn today_or(s: &dyn Scope, b: &V) -> Option<f64> {
    if matches!(b, V::U) {
        Some(s.today())
    } else {
        js::to_date(b)
    }
}
pub fn days(s: &dyn Scope, a: &V, b: &V) -> Option<f64> {
    let x = js::to_date(a)?;
    let y = today_or(s, b)?;
    Some(js::js_round((y - x) / js::DAY))
}
pub fn months(s: &dyn Scope, a: &V, b: &V) -> Option<f64> {
    let x = js::parts(js::to_date(a)?);
    let y = js::parts(today_or(s, b)?);
    Some(((y.0 - x.0) * 12 + (y.1 - x.1) - if y.2 < x.2 { 1 } else { 0 }) as f64)
}
fn opt(x: Option<f64>) -> V {
    x.map(V::F).unwrap_or(V::N)
}
fn hist_digits(t: &V, n: &V) -> Vec<f64> {
    let s = txt(t);
    let len = s.encode_utf16().count() as f64;
    let k = if matches!(n, V::U | V::N) || n.is_empty_str() {
        len
    } else {
        cnt(n, len)
    };
    slice(&s, 0.0, Some(k))
        .chars()
        .filter(|c| c.is_ascii_digit())
        .map(|c| (c as u8 - b'0') as f64)
        .collect()
}
fn pair_hits(s: &dyn Scope, codes: &V, dates: &V, which: &V, dys: &V) -> f64 {
    let cs = as_list(codes);
    let ds = as_list(dates);
    let no_days = matches!(dys, V::U | V::N) || dys.is_empty_str();
    let mut win: Vec<(String, Option<f64>)> = vec![];
    let ws: Vec<String> = match which {
        V::A(a) => a.iter().map(js::to_string).collect(),
        _ => txt_or_empty(which)
            .split(|c: char| c == ',' || c.is_whitespace())
            .map(|x| x.to_string())
            .collect(),
    };
    for w in ws.into_iter().filter(|w| !w.is_empty()) {
        let mut it = w.splitn(2, '=');
        let c = it.next().unwrap_or("").trim().to_string();
        let lim = match it.next() {
            Some(d) => Some(js::str_to_num(d)),
            None => {
                if no_days {
                    None
                } else {
                    Some(js::to_number(dys))
                }
            }
        };
        if let Some(e) = win.iter_mut().find(|e| e.0 == c) {
            e.1 = lim;
        } else {
            win.push((c, lim));
        }
    }
    let mut n = 0.0;
    for (i, c) in cs.iter().enumerate() {
        let key = js::to_string(c).trim().to_string();
        let lim = if !win.is_empty() {
            match win.iter().find(|e| e.0 == key) {
                Some(e) => e.1,
                None => continue,
            }
        } else if matches!(dys, V::U) {
            None
        } else {
            Some(js::to_number(dys))
        };
        match lim {
            None => n += 1.0,
            Some(l) if l.is_nan() => n += 1.0,
            Some(l) => {
                if let Some(ago) = days(s, &ds.get(i).cloned().unwrap_or(V::U), &V::U) {
                    if ago >= 0.0 && ago <= l {
                        n += 1.0;
                    }
                }
            }
        }
    }
    n
}
fn bucket(key: &str, seed: &str) -> f64 {
    let h = Sha256::digest(format!("{}|{}", seed, key).as_bytes());
    u32::from_be_bytes([h[0], h[1], h[2], h[3]]) as f64 / 4294967296.0
}
pub fn pick_arm(arms: &[(String, f64)], key: &str, seed: &str) -> String {
    let pos = |p: f64| if p.is_nan() { 0.0 } else { p.max(0.0) };
    if arms.is_empty() {
        return String::new();
    }
    let total: f64 = arms.iter().map(|a| pos(a.1)).sum();
    if total <= 0.0 {
        return arms[0].0.clone();
    }
    let x = bucket(key, seed) * total;
    let mut acc = 0.0;
    for a in arms {
        acc += pos(a.1);
        if x < acc {
            return a.0.clone();
        }
    }
    arms[arms.len() - 1].0.clone()
}
/// table-eval `__minus`: the days between two dates; a date less a value that was not sent is no number
fn minus(x: &V, y: &V) -> V {
    let told = |v: &V| matches!(v, V::D(_) | V::S(_));
    let none = |v: &V| v.is_nullish() || v.is_empty_str();
    if told(x) || told(y) {
        let (a, b) = (super::table::day_of(x), super::table::day_of(y));
        if let (Some(a), Some(b)) = (a, b) {
            return V::F(js::js_round((a - b) / js::DAY));
        }
        if (told(x) && a.is_some() && none(y)) || (told(y) && b.is_some() && none(x)) {
            return V::F(f64::NAN);
        }
    }
    V::F(js::to_number(x) - js::to_number(y))
}

/// table-eval `__days`: "-" between two date words, no number when either of them is blank
fn less(x: &V, y: &V) -> V {
    let none = |v: &V| v.is_nullish() || v.is_empty_str();
    if none(x) || none(y) {
        return V::F(f64::NAN);
    }
    match (super::table::day_of(x), super::table::day_of(y)) {
        (Some(a), Some(b)) => V::F(js::js_round((a - b) / js::DAY)),
        _ => minus(x, y),
    }
}

fn as_word_value_untyped(v: V) -> V {
    super::table::as_word_value(v, None)
}

pub fn call(f: F, a: &[V], s: &dyn Scope, fl: Flavor) -> V {
    use F::*;
    let small = fl == Flavor::Cell;
    match f {
        Sum => {
            if small {
                // SMALL_FUNCS.SUM: one level of lists, each value read as a word value
                let mut t = 0.0;
                for x in a.iter().flat_map(|x| match x {
                    V::A(xs) => xs.as_ref().clone(),
                    _ => vec![x.clone()],
                }) {
                    let n = js::to_number(&as_word_value_untyped(x));
                    t += if n.is_nan() || n == 0.0 { 0.0 } else { n };
                }
                V::F(t)
            } else {
                V::F(nums(a).iter().sum())
            }
        }
        Avg => {
            let xs = nums(a);
            V::F(if xs.is_empty() {
                0.0
            } else {
                xs.iter().sum::<f64>() / xs.len() as f64
            })
        }
        Count => {
            if a.len() == 1 {
                V::F(match &a[0] {
                    V::A(x) => x.len() as f64,
                    x if x.is_nullish() || x.is_empty_str() => 0.0,
                    _ => 1.0,
                })
            } else {
                V::F(
                    values(a)
                        .iter()
                        .filter(|x| !x.is_nullish() && !x.is_empty_str())
                        .count() as f64,
                )
            }
        }
        Min | Max => {
            if small {
                let mut xs = vec![];
                for x in a {
                    match x {
                        V::A(v) => xs.extend(v.iter().map(js::to_number)),
                        _ => xs.push(js::to_number(x)),
                    }
                }
                return V::F(minmax(&xs, f == Max));
            }
            let xs = nums(a);
            V::F(if xs.is_empty() {
                0.0
            } else {
                minmax(&xs, f == Max)
            })
        }
        Round | RoundDown | RoundUp => {
            let d = match a.get(1) {
                None | Some(V::U) => 0.0,
                Some(x) => js::to_number(x),
            };
            let p = 10f64.powf(d);
            let x = if small {
                js::to_number(&arg(a, 0))
            } else {
                let n = num(&arg(a, 0));
                if n.is_nan() || n == 0.0 {
                    0.0
                } else {
                    n
                }
            };
            let y = x * p;
            V::F(
                match f {
                    RoundDown => y.floor(),
                    RoundUp => y.ceil(),
                    _ => js::js_round(y),
                } / p,
            )
        }
        Ln => {
            let n = num(&arg(a, 0));
            if n > 0.0 {
                V::F(n.ln())
            } else {
                V::N
            }
        }
        Exp => {
            let n = num(&arg(a, 0));
            if n.is_nan() {
                V::N
            } else {
                V::F(n.exp())
            }
        }
        Or => V::B(a.iter().any(|x| x.truthy())),
        And => V::B(a.iter().all(|x| x.truthy())),
        Not => V::B(!arg(a, 0).truthy()),
        If => {
            if arg(a, 0).truthy() {
                arg(a, 1)
            } else {
                arg(a, 2)
            }
        }
        Today => V::D(s.today()),
        Date => js::to_date(&arg(a, 0)).map(V::D).unwrap_or(V::N),
        Days => opt(days(s, &arg(a, 0), &arg(a, 1))),
        Months => opt(months(s, &arg(a, 0), &arg(a, 1))),
        Years => opt(months(s, &arg(a, 0), &arg(a, 1)).map(|m| (m / 12.0).floor())),
        AddDays => match js::to_date(&arg(a, 0)) {
            Some(x) => V::D(x + js::to_number(&arg(a, 1)) * js::DAY),
            None => V::N,
        },
        DaysLess => less(&arg(a, 0), &arg(a, 1)),
        Left => V::s(&slice(&txt(&arg(a, 0)), 0.0, Some(cnt(&arg(a, 1), 1.0)))),
        Right => {
            let t = txt(&arg(a, 0));
            let k = cnt(&arg(a, 1), 1.0);
            V::s(&if k > 0.0 {
                slice(&t, -k, None)
            } else {
                String::new()
            })
        }
        Mid => {
            let t = txt(&arg(a, 0));
            let st = cnt(&arg(a, 1), 1.0).max(1.0);
            V::s(&if matches!(arg(a, 2), V::U) {
                slice(&t, st - 1.0, None)
            } else {
                slice(&t, st - 1.0, Some(st - 1.0 + cnt(&arg(a, 2), 0.0)))
            })
        }
        Len => match &arg(a, 0) {
            V::A(x) => V::F(x.len() as f64),
            x => V::F(txt(x).encode_utf16().count() as f64),
        },
        Upper => V::s(&txt(&arg(a, 0)).to_uppercase()),
        Lower => V::s(&txt(&arg(a, 0)).to_lowercase()),
        Trim => V::s(
            &txt(&arg(a, 0))
                .split_whitespace()
                .collect::<Vec<_>>()
                .join(" "),
        ),
        StartsWith => V::B(txt(&arg(a, 0)).starts_with(&txt(&arg(a, 1)))),
        EndsWith => V::B(txt(&arg(a, 0)).ends_with(&txt(&arg(a, 1)))),
        Split => match &arg(a, 0) {
            V::A(x) => V::A(x.clone()),
            v => {
                let sep = sep_of(a.get(1));
                V::A(Rc::new(
                    txt(v)
                        .split(sep.as_str())
                        .map(|x| x.trim())
                        .filter(|x| !x.is_empty())
                        .map(V::s)
                        .collect(),
                ))
            }
        },
        Item => {
            let xs: Vec<V> = match &arg(a, 0) {
                V::A(x) => x.as_ref().clone(),
                v => {
                    let sep = sep_of(a.get(2));
                    txt(v).split(sep.as_str()).map(|x| V::s(x.trim())).collect()
                }
            };
            let k = js::to_number(&arg(a, 1));
            if !k.is_nan() && k >= 1.0 {
                if k.fract() != 0.0 {
                    return V::N;
                }
                xs.get(k as usize - 1)
                    .cloned()
                    .filter(|x| !matches!(x, V::U))
                    .unwrap_or(V::N)
            } else if k < 0.0 {
                if k.fract() != 0.0 {
                    return V::N;
                }
                let i = xs.len() as f64 + k;
                if i < 0.0 {
                    V::N
                } else {
                    xs.get(i as usize)
                        .cloned()
                        .filter(|x| !matches!(x, V::U))
                        .unwrap_or(V::N)
                }
            } else {
                V::N
            }
        }
        Has => {
            let have: Vec<String> = match &arg(a, 0) {
                V::A(x) => x.iter().map(|y| txt(y).trim().to_lowercase()).collect(),
                _ => vec![],
            };
            let mut want = vec![];
            for x in &a[1.min(a.len())..] {
                match x {
                    V::A(xs) => want.extend(xs.iter().cloned()),
                    _ => want.push(x.clone()),
                }
            }
            V::B(
                want.iter()
                    .any(|x| have.contains(&txt(x).trim().to_lowercase())),
            )
        }
        Contains => {
            let l = arg(a, 0);
            let v = txt(&arg(a, 1));
            let v = v.trim();
            V::B(match &l {
                V::A(xs) => xs.iter().any(|x| txt(x).trim() == v),
                _ => super::table::text_has(&txt(&l), &txt(&arg(a, 1))),
            })
        }
        Worst => V::F(
            hist_digits(&arg(a, 0), &arg(a, 1))
                .into_iter()
                .fold(0.0, f64::max),
        ),
        CountAtLeast => {
            let lv = js::to_number(&arg(a, 1));
            V::F(
                hist_digits(&arg(a, 0), &arg(a, 2))
                    .into_iter()
                    .filter(|d| *d >= lv)
                    .count() as f64,
            )
        }
        Text => match &arg(a, 0) {
            V::D(t) => V::s(&js::iso(*t)[..10].replace('-', "")),
            x => V::s(&txt_or_empty(x)),
        },
        Zip => {
            let x = as_list(&arg(a, 0));
            let y = as_list(&arg(a, 1));
            let na = match a.get(2) {
                None | Some(V::U) => "code".to_string(),
                Some(v) => js::to_string(v),
            };
            let nb = match a.get(3) {
                None | Some(V::U) => "date".to_string(),
                Some(v) => js::to_string(v),
            };
            V::A(Rc::new(
                x.into_iter()
                    .enumerate()
                    .map(|(i, v)| {
                        let mut o = super::js::Obj::new();
                        o.insert(Rc::from(na.as_str()), v);
                        o.insert(
                            Rc::from(nb.as_str()),
                            y.get(i)
                                .cloned()
                                .filter(|z| !matches!(z, V::U))
                                .unwrap_or(V::N),
                        );
                        V::O(Rc::new(o))
                    })
                    .collect(),
            ))
        }
        AnyPair => V::B(pair_hits(s, &arg(a, 0), &arg(a, 1), &arg(a, 2), &arg(a, 3)) > 0.0),
        CountPairs => V::F(pair_hits(s, &arg(a, 0), &arg(a, 1), &arg(a, 2), &arg(a, 3))),
        Assign => {
            let n = txt_or_empty(&arg(a, 0)).trim().to_string();
            let mut arms = vec![];
            let rest = &a[2.min(a.len())..];
            let mut i = 0;
            while i + 1 < rest.len() {
                arms.push((js::to_string(&rest[i]), js::to_number(&rest[i + 1])));
                i += 2;
            }
            let (pinned, whole) = s.assign_ctx(&n);
            if !pinned.is_nullish() && !pinned.is_empty_str() {
                return V::s(&js::to_string(&pinned));
            }
            let key = match &arg(a, 1) {
                V::U | V::N => String::new(),
                x @ (V::A(_) | V::O(_)) => {
                    serde_json::to_string(&js::to_json(x)).unwrap_or_default()
                }
                x => js::to_string(x),
            };
            let k = if key.is_empty() { whole } else { key };
            V::s(&pick_arm(&arms, &k, &n))
        }
        Blank => {
            let p = txt_or_empty(&arg(a, 0));
            V::B(s.blank(&p))
        }
        MFloor => V::F(js::to_number(&arg(a, 0)).floor()),
        MCeil => V::F(js::to_number(&arg(a, 0)).ceil()),
        MRound => V::F(js::js_round(js::to_number(&arg(a, 0)))),
        MAbs => V::F(js::to_number(&arg(a, 0)).abs()),
        MTrunc => V::F(js::to_number(&arg(a, 0)).trunc()),
        MSign => {
            let x = js::to_number(&arg(a, 0));
            V::F(if x.is_nan() {
                x
            } else if x > 0.0 {
                1.0
            } else if x < 0.0 {
                -1.0
            } else {
                x
            })
        }
        MSqrt => V::F(js::to_number(&arg(a, 0)).sqrt()),
        MLog => V::F(js::to_number(&arg(a, 0)).ln()),
        MLog10 => V::F(js::to_number(&arg(a, 0)).log10()),
        MExp => V::F(js::to_number(&arg(a, 0)).exp()),
        MPow => V::F(js::to_number(&arg(a, 0)).powf(js::to_number(&arg(a, 1)))),
        MMin | MMax => {
            let xs: Vec<f64> = a.iter().map(js::to_number).collect();
            V::F(minmax(&xs, f == MMax))
        }
    }
}
fn sep_of(v: Option<&V>) -> String {
    match v {
        None | Some(V::U) => ":".into(),
        Some(x) => {
            let t = txt(x);
            if t.is_empty() {
                ":".into()
            } else {
                t
            }
        }
    }
}
/// Math.min / Math.max: NaN wins, no values give ±Infinity
fn minmax(xs: &[f64], max: bool) -> f64 {
    let mut r = if max {
        f64::NEG_INFINITY
    } else {
        f64::INFINITY
    };
    for &x in xs {
        if x.is_nan() {
            return f64::NAN;
        }
        if (max && x > r) || (!max && x < r) {
            r = x;
        }
    }
    r
}
