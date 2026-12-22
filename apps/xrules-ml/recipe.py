"""Preparation steps as one object: learned on the training rows, applied unchanged to new rows.

Used by /prepare (new snapshot) and by /train and /predict (the steps travel inside the model version), so a
column computed or scaled for training is computed and scaled the same way for a prediction.

Learned values (fill value, scaling, outlier limits) come from the rows given to fit(). Removing outlier rows
happens in fit() only: apply() never drops a row. The fitted recipe is a plain list of dicts (stored in the artifact).
"""
from __future__ import annotations

import ast
import re
from typing import Any

import numpy as np
import pandas as pd

SCALERS = ("minmax", "standard", "robust", "center")
OPS = (*SCALERS, "outliers", "drop", "keep", "derive", "fillna")
FLAG = "_outlier"


class RecipeError(ValueError):
    """The steps or the data do not fit together; the message is meant for the user."""


def names_in(expr: str) -> set[str]:
    """Column names a formula reads: `amount / qty` → {amount, qty}; names in backticks may hold spaces."""
    quoted: dict[str, str] = {}

    def keep(m):
        k = f"_bt{len(quoted)}_"
        quoted[k] = m.group(1)
        return k

    src = re.sub(r"`([^`]+)`", keep, expr.strip())
    try:
        tree = ast.parse(src, mode="eval")
    except SyntaxError:
        raise RecipeError(f"The formula \"{expr}\" cannot be read") from None
    calls = {id(n.func) for n in ast.walk(tree) if isinstance(n, ast.Call)}
    return {quoted.get(n.id, n.id) for n in ast.walk(tree) if isinstance(n, ast.Name) and id(n) not in calls}


def required(steps: list[dict], columns: list[str]) -> list[str]:
    """Raw columns needed to end up with `columns` after the steps (in first-use order)."""
    need = list(dict.fromkeys(columns))
    for st in reversed(steps):
        made = st["name"] if st["op"] == "derive" else FLAG if st["op"] == "outliers" and st.get("action") == "flag" else None
        if made is None or made not in need:
            continue
        i = need.index(made)
        src = sorted(names_in(st["expr"])) if st["op"] == "derive" else list(st.get("columns") or [])
        need = list(dict.fromkeys(need[:i] + src + need[i + 1:]))
    return need


def _numeric(df: pd.DataFrame, cols: list[str], op: str) -> None:
    bad = [c for c in cols if not pd.api.types.is_numeric_dtype(df[c])]
    if bad:
        raise RecipeError(f"{op}: {', '.join(bad)} {'is' if len(bad) == 1 else 'are'} not numeric")


def _derive(df: pd.DataFrame, st: dict) -> pd.Series:
    try:
        v = df.eval(st["expr"], engine="python")
    except Exception as e:  # noqa: BLE001 - pandas raises many kinds; all mean "this formula does not work here"
        raise RecipeError(f"{st['name']} = {st['expr']}: {e}") from None
    if not isinstance(v, pd.Series):
        v = pd.Series(v, index=df.index)
    return v.replace([np.inf, -np.inf], np.nan) if pd.api.types.is_numeric_dtype(v) else v   # a division by zero has no value


def fit(df: pd.DataFrame, steps: list[dict]) -> tuple[pd.DataFrame, list[dict], int]:
    """Run the steps on the training rows. Returns the prepared rows, the fitted steps and how many rows were removed."""
    df = df.copy()
    fitted: list[dict] = []
    removed = 0
    for st in steps:
        op, wanted = st["op"], list(st.get("columns") or [])
        if op not in OPS:
            raise RecipeError(f"Unknown step {op}")
        cols = [c for c in wanted if c in df.columns]
        f: dict[str, Any] = {"op": op, "columns": cols}
        if op in SCALERS:
            if not cols:
                raise RecipeError(f"{op}: choose numeric columns")
            _numeric(df, cols, op)
            shift, scale = {}, {}
            for c in cols:
                s = df[c]
                if op == "minmax":
                    a, b = s.min(), s.max() - s.min()
                elif op == "robust":
                    a, b = s.median(), s.quantile(0.75) - s.quantile(0.25)
                else:
                    a, b = s.mean(), (s.std(ddof=0) if op == "standard" else 1)
                shift[c], scale[c] = float(a), float(b) or 1.0
                df[c] = (s - shift[c]) / scale[c]
            f.update(shift=shift, scale=scale)
        elif op == "outliers":
            _numeric(df, cols, op)
            f.update(method=st.get("method") or "iqr", action=st.get("action") or "remove", limits={}, found={})
            keep = pd.Series(True, index=df.index)
            flag = pd.Series(False, index=df.index)
            for c in cols:
                s = df[c]
                if f["method"] == "zscore":
                    mu, sd = s.mean(), (s.std() or 1)
                    lo, hi = mu - 3 * sd, mu + 3 * sd
                else:
                    q1, q3 = s.quantile(0.25), s.quantile(0.75)
                    lo, hi = q1 - 1.5 * (q3 - q1), q3 + 1.5 * (q3 - q1)
                out = (s < lo) | (s > hi)
                f["limits"][c], f["found"][c] = [float(lo), float(hi)], int(out.sum())
                if f["action"] == "clip":
                    df[c] = s.clip(lo, hi)
                elif f["action"] == "flag":
                    flag |= out
                else:
                    keep &= ~out
            if f["action"] == "flag":
                df[FLAG] = flag
            removed += int((~keep).sum())
            df = df[keep]
        elif op == "drop":
            df = df.drop(columns=cols)
        elif op == "keep":
            df = df[cols]
        elif op == "fillna":
            f.update(method=st.get("method") or "mean", values={})
            if f["method"] != "zero":
                _numeric(df, cols, op)
            for c in cols:
                v = 0.0 if f["method"] == "zero" else df[c].median() if f["method"] == "median" else df[c].mean()
                f["values"][c] = float(v)
                df[c] = df[c].fillna(v)
        else:  # derive
            if not st.get("name") or not st.get("expr"):
                raise RecipeError("A new column needs a name and a formula")
            names_in(st["expr"])   # one readable formula, nothing else
            f = {"op": op, "name": st["name"], "expr": st["expr"]}
            df[st["name"]] = _derive(df, st)
        fitted.append(f)
    return df, fitted, removed


def apply(df: pd.DataFrame, fitted: list[dict], want: list[str] | None = None) -> pd.DataFrame:
    """The fitted steps on new rows: same formulas, same learned values, no row removed.

    `want` = the columns needed at the end; new columns that do not lead to them are left out, so a caller does
    not have to send what only those need. A column a step works on but the rows do not have (the target) is skipped.
    """
    df = df.copy()
    skip: set[int] = set()
    if want is not None:
        need = set(want)
        for i in range(len(fitted) - 1, -1, -1):
            st = fitted[i]
            if st["op"] == "derive":
                if st["name"] in need:
                    need = (need - {st["name"]}) | names_in(st["expr"])
                else:
                    skip.add(i)
    for i, st in enumerate(fitted):
        if i in skip:
            continue
        op = st["op"]
        cols = [c for c in st.get("columns", []) if c in df.columns]
        if op in SCALERS:
            for c in cols:
                df[c] = (df[c] - st["shift"][c]) / st["scale"][c]
        elif op == "outliers":
            if st["action"] == "clip":
                for c in cols:
                    df[c] = df[c].clip(*st["limits"][c])
            elif st["action"] == "flag":
                flag = pd.Series(False, index=df.index)
                for c in cols:
                    flag |= (df[c] < st["limits"][c][0]) | (df[c] > st["limits"][c][1])
                df[FLAG] = flag
        elif op == "fillna":
            for c in cols:
                df[c] = df[c].fillna(st["values"][c])
        elif op == "drop":
            df = df.drop(columns=cols)
        elif op == "keep":
            df = df[cols]
        elif op == "derive":
            df[st["name"]] = _derive(df, st)
    return df


def summary(fitted: list[dict]) -> list[dict]:
    """The fitted values per step and column, as shown on the Prepare tab and kept with the snapshot."""
    out: list[dict] = []
    for f in fitted:
        if f["op"] in SCALERS:
            a, b = [f["shift"][c] for c in f["columns"]], [f["scale"][c] for c in f["columns"]]
            p: dict[str, Any] = {"op": f["op"], "columns": f["columns"]}
            if f["op"] == "minmax":
                p.update(data_min=a, data_max=[x + y for x, y in zip(a, b)])
            elif f["op"] == "robust":
                p.update(center=a, scale=b)
            else:
                p.update(mean=a, **({"scale": b} if f["op"] == "standard" else {}))
            out.append(p)
        elif f["op"] == "outliers":
            out += [{"op": "outliers", "column": c, "low": f["limits"][c][0], "high": f["limits"][c][1], "found": f["found"][c], "action": f["action"]} for c in f["columns"]]
        elif f["op"] == "fillna":
            out.append({"op": "fillna", "columns": f["columns"], "method": f["method"], "values": [f["values"][c] for c in f["columns"]]})
    return out


LABELS = {"outliers": "Outliers", "minmax": "Min-Max scaling", "standard": "Standard scaling", "robust": "Robust scaling",
          "center": "Centering", "fillna": "Fill missing", "derive": "New column", "drop": "Remove columns", "keep": "Keep only columns"}


def _n(v: float) -> str:
    return f"{v:,.0f}" if abs(v) >= 1000 else f"{v:.4f}".rstrip("0").rstrip(".")


def describe(fitted: list[dict]) -> list[dict]:
    """What each step does with the values it learned, one line per step (evaluation report)."""
    out = []
    for f in fitted:
        op, cols = f["op"], f.get("columns", [])
        if op == "derive":
            text = f"{f['name']} = {f['expr']}"
        elif op == "fillna":
            text = "; ".join(f"{c} with {f['method']}{'' if f['method'] == 'zero' else ' ' + _n(f['values'][c])}" for c in cols)
        elif op in SCALERS:
            a, b = {"minmax": ("min", "range"), "robust": ("median", "IQR")}.get(op, ("mean", "sd"))
            text = "; ".join(f"{c} ({a} {_n(f['shift'][c])}{'' if op == 'center' else f', {b} ' + _n(f['scale'][c])})" for c in cols)
        elif op == "outliers":
            does = {"clip": "clipped to the limit", "flag": "flagged"}.get(f["action"], "row removed, training rows only")
            text = "; ".join(f"{c} outside {_n(f['limits'][c][0])} … {_n(f['limits'][c][1])}: {does}" for c in cols)
        else:
            text = ", ".join(cols)
        out.append({"op": op, "label": LABELS[op], "text": text})
    return out
