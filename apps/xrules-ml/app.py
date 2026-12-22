"""xRules ML service — data preparation, training, evaluation and prediction (TOR 4.13.1).

Stateless HTTP service called only by the xRules API. Rows come in as JSON records; trained models go back
as a base64 joblib artifact that the API stores with the model version. Predictions cache loaded artifacts
by version id, so the API sends the artifact only when the service asks for it (409 need_artifact).

  POST /profile   column stats, outliers (IQR / z), correlation matrix, feature relevance to a target
  POST /prepare   apply steps (minmax, standard, robust, center, outliers, drop, keep, derive) → rows + fitted params
  POST /validate  check a training request (settings, search, preparation steps) → errors per field, raw inputs needed
  POST /train     preparation steps + scaling + algorithm, split, optional grid/random search → metrics, artifact
  POST /predict   raw rows → same preparation → predictions (+ probabilities / cluster) using a cached artifact (joblib or PMML)
  POST /describe  the inputs a model version takes (name, type, example)
  POST /pmml/inspect  describe an imported PMML file (see pmml.py)
"""
from __future__ import annotations

import base64
import io
import json
import math
import re
import time
from typing import Any

import joblib
import numpy as np
import pandas as pd
from fastapi import FastAPI, HTTPException
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field
from sklearn.cluster import KMeans
from sklearn.compose import ColumnTransformer
from sklearn.ensemble import GradientBoostingClassifier, GradientBoostingRegressor, RandomForestClassifier, RandomForestRegressor
from sklearn.feature_selection import mutual_info_classif, mutual_info_regression
from sklearn.impute import SimpleImputer
from sklearn.linear_model import LinearRegression, LogisticRegression, Ridge
from sklearn.metrics import (accuracy_score, confusion_matrix, f1_score, mean_absolute_error, mean_squared_error,
                             precision_score, r2_score, recall_score, roc_auc_score, silhouette_score)
from sklearn.model_selection import GridSearchCV, RandomizedSearchCV, train_test_split
from sklearn.pipeline import Pipeline
from sklearn.preprocessing import MinMaxScaler, OneHotEncoder, RobustScaler, StandardScaler
from sklearn.tree import DecisionTreeClassifier, DecisionTreeRegressor

import recipe
from pmml import PmmlError, PmmlModel

app = FastAPI(title="xrules-ml", version="1.1.0")


@app.exception_handler(recipe.RecipeError)
async def _recipe_error(_req, e: recipe.RecipeError):
    return JSONResponse({"detail": str(e)}, status_code=400)


@app.exception_handler(RequestValidationError)
async def _request_error(_req, e: RequestValidationError):
    """Which row or field of the request is wrong, in words ("Row 2 must be a set of fields")."""
    d = e.errors()[0]
    loc = [x for x in d.get("loc", ()) if x != "body"]
    if len(loc) >= 2 and loc[0] == "rows" and isinstance(loc[1], int):
        msg = f"Row {loc[1] + 1} must be a set of fields, e.g. {{\"field\": value}}"
    elif loc[:1] == ["rows"]:
        msg = "rows must be a list of rows"
    else:
        msg = f"{'.'.join(str(x) for x in loc) or 'Request'}: {d.get('msg')}"
    return JSONResponse({"detail": msg}, status_code=422)

# ---------------------------------------------------------------- catalogue (UI builds its forms from this)
ALGORITHMS: dict[str, dict[str, Any]] = {
    "linear_regression":   {"task": "regression",     "label": "Linear regression",   "cls": LinearRegression, "params": {}},
    "ridge":               {"task": "regression",     "label": "Ridge regression",    "cls": Ridge, "params": {"alpha": {"type": "float", "default": 1.0, "min": 0}}},
    "decision_tree_reg":   {"task": "regression",     "label": "Decision tree",       "cls": DecisionTreeRegressor, "params": {"max_depth": {"type": "int", "default": 5, "min": 1, "max": 100}, "min_samples_leaf": {"type": "int", "default": 1, "min": 1, "max": 100000}}},
    "random_forest_reg":   {"task": "regression",     "label": "Random forest",       "cls": RandomForestRegressor, "params": {"n_estimators": {"type": "int", "default": 200, "min": 10, "max": 2000}, "max_depth": {"type": "int", "default": 8, "min": 1, "max": 100}}},
    "gradient_boosting_reg": {"task": "regression",   "label": "Gradient boosting",   "cls": GradientBoostingRegressor, "params": {"n_estimators": {"type": "int", "default": 200, "min": 10, "max": 2000}, "learning_rate": {"type": "float", "default": 0.05, "min": 0.001, "max": 1}, "max_depth": {"type": "int", "default": 3, "min": 1, "max": 100}}},
    "logistic_regression": {"task": "classification", "label": "Logistic regression", "cls": LogisticRegression, "params": {"C": {"type": "float", "default": 1.0, "min": 0.0001}, "max_iter": {"type": "int", "default": 1000, "min": 100, "max": 100000}}},
    "decision_tree":       {"task": "classification", "label": "Decision tree",       "cls": DecisionTreeClassifier, "params": {"max_depth": {"type": "int", "default": 5, "min": 1, "max": 100}, "min_samples_leaf": {"type": "int", "default": 1, "min": 1, "max": 100000}}},
    "random_forest":       {"task": "classification", "label": "Random forest",       "cls": RandomForestClassifier, "params": {"n_estimators": {"type": "int", "default": 200, "min": 10, "max": 2000}, "max_depth": {"type": "int", "default": 8, "min": 1, "max": 100}}},
    "gradient_boosting":   {"task": "classification", "label": "Gradient boosting",   "cls": GradientBoostingClassifier, "params": {"n_estimators": {"type": "int", "default": 200, "min": 10, "max": 2000}, "learning_rate": {"type": "float", "default": 0.05, "min": 0.001, "max": 1}, "max_depth": {"type": "int", "default": 3, "min": 1, "max": 100}}},
    "kmeans":              {"task": "clustering",     "label": "K-means clustering",  "cls": KMeans, "params": {"n_clusters": {"type": "int", "default": 4, "min": 2, "max": 100}}},
}
SCALERS = {"minmax": MinMaxScaler, "standard": StandardScaler, "robust": RobustScaler, "center": lambda: StandardScaler(with_std=False), "none": None}
LIMITS = {   # training settings that are the same for every algorithm (the form checks them before sending)
    "testSize": {"type": "float", "default": 0.2, "min": 0.05, "max": 0.5},
    "iterations": {"type": "int", "default": 10, "min": 1, "max": 200},
    "cv": {"type": "int", "default": 3, "min": 2, "max": 10},
    "seed": {"type": "int", "default": 42, "min": 0, "max": 2**32 - 1},
}
MAX_COMBINATIONS = 500


@app.get("/health")
def health():
    return {"status": "ok", "service": "xrules-ml", "sklearn": __import__("sklearn").__version__}


@app.get("/catalogue")
def catalogue():
    return {"algorithms": [{"id": k, "task": v["task"], "label": v["label"], "params": v["params"]} for k, v in ALGORITHMS.items()],
            "scalers": list(SCALERS.keys()), "limits": {**LIMITS, "combinations": {"type": "int", "max": MAX_COMBINATIONS}}}


def _clean(v: Any) -> Any:
    if isinstance(v, (np.floating, float)):
        return None if (math.isnan(v) or math.isinf(v)) else round(float(v), 6)
    if isinstance(v, np.integer):
        return int(v)
    if isinstance(v, dict):
        return {k: _clean(x) for k, x in v.items()}
    if isinstance(v, (list, tuple)):
        return [_clean(x) for x in v]
    return v


def _frame(rows: list[dict]) -> pd.DataFrame:
    if not rows:
        raise HTTPException(400, "No rows")
    df = pd.DataFrame(rows)
    for c in df.columns:  # numbers arrive as strings from CSV/Excel snapshots
        conv = pd.to_numeric(df[c], errors="coerce")
        if conv.notna().sum() >= max(1, int(0.9 * df[c].notna().sum())):
            df[c] = conv
    return df


# ---------------------------------------------------------------- profile (4.13.1.1 / 4.13.1.2)
class ProfileIn(BaseModel):
    rows: list[dict]
    target: str | None = None
    outlier: str = "iqr"          # iqr | zscore


@app.post("/profile")
def profile(body: ProfileIn):
    df = _frame(body.rows)
    num = df.select_dtypes(include="number")
    cols = []
    for c in df.columns:
        s = df[c]
        info: dict[str, Any] = {"name": c, "type": "number" if c in num.columns else "text", "missing": int(s.isna().sum()), "unique": int(s.nunique())}
        if c in num.columns and s.notna().any():
            q1, q3 = s.quantile(0.25), s.quantile(0.75)
            if body.outlier == "zscore":
                z = (s - s.mean()) / (s.std() or 1)
                mask = z.abs() > 3
            else:
                iqr = q3 - q1
                mask = (s < q1 - 1.5 * iqr) | (s > q3 + 1.5 * iqr)
            info.update(min=s.min(), max=s.max(), mean=s.mean(), std=s.std(), q1=q1, median=s.median(), q3=q3,
                        outliers=int(mask.sum()), outlierRows=[int(i) for i in s[mask].index[:20]])
        cols.append(info)
    corr = num.corr().round(4) if num.shape[1] > 1 else pd.DataFrame()
    relevance = None
    if body.target and body.target in df.columns:
        X = num.drop(columns=[body.target], errors="ignore").fillna(num.median(numeric_only=True))
        y = df[body.target]
        if X.shape[1]:
            if y.dtype.kind in "fi" and y.nunique() > 10:
                mi = mutual_info_regression(X, y.fillna(y.median()), random_state=0)
            else:
                mi = mutual_info_classif(X, y.astype(str), random_state=0)
            relevance = sorted([{"feature": f, "score": float(v)} for f, v in zip(X.columns, mi)], key=lambda r: -r["score"])
    return _clean({"rows": len(df), "columns": cols, "correlation": {"columns": list(corr.columns), "matrix": corr.values.tolist()}, "relevance": relevance})


# ---------------------------------------------------------------- prepare (4.13.1.1 – 4.13.1.3)
class Step(BaseModel):
    op: str                        # minmax | standard | robust | center | outliers | drop | keep | derive | fillna
    columns: list[str] = Field(default_factory=list)
    method: str | None = None      # outliers: iqr | zscore ; fillna: mean | median | zero
    action: str | None = None      # outliers: remove | clip | flag
    name: str | None = None        # derive
    expr: str | None = None        # derive: pandas eval expression, e.g. "amount / qty"


class PrepareIn(BaseModel):
    rows: list[dict]
    steps: list[Step]


@app.post("/prepare")
def prepare(body: PrepareIn):
    df, fitted, _removed = recipe.fit(_frame(body.rows), [st.model_dump() for st in body.steps])
    return _clean({"rows": df.astype(object).where(df.notna(), None).to_dict(orient="records"), "columns": list(df.columns), "fitted": recipe.summary(fitted)})


# ---------------------------------------------------------------- train + evaluate (4.13.1.4 – 4.13.1.7)
class TrainSettings(BaseModel):
    """Everything about a training run except the rows. Values are checked by _check (not by type), so each
    mistake is reported on its own field instead of failing the run."""
    algorithm: str
    target: str | None = None
    features: list[str]
    steps: list[Step] = Field(default_factory=list)   # preparation steps of the Data Set, learned on the training rows
    params: dict[str, Any] = Field(default_factory=dict)
    scaler: str = "standard"                 # minmax | standard | robust | center | none
    testSize: Any = None
    search: dict[str, Any] | None = None     # {"type": "grid"|"random", "params": {"max_depth": [3,5,8]}, "cv": 3, "iterations": 10}
    seed: Any = None


class TrainIn(TrainSettings):
    rows: list[dict]


_NUM = re.compile(r"[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?")


def _to_number(v: Any) -> float | None:
    """A finite number, also when written as text ("12.5"); None when it is not one."""
    if isinstance(v, bool) or v is None:
        return None
    if isinstance(v, str):
        v = v.strip()
        if not _NUM.fullmatch(v):
            return None
    try:
        x = float(v)
    except (TypeError, ValueError, OverflowError):
        return None
    return x if math.isfinite(x) else None


def _setting(v: Any, spec: dict) -> tuple[Any, str | None]:
    """(value, None) or (None, what to enter instead)."""
    x = _to_number(v)
    lo, hi, whole = spec.get("min"), spec.get("max"), spec["type"] == "int"
    if x is not None and (lo is None or x >= lo) and (hi is None or x <= hi) and (not whole or x.is_integer()):
        return (int(x) if whole else x), None
    span = f" from {lo} to {hi}" if lo is not None and hi is not None else f", {lo} or more" if lo is not None else ""
    return None, f"Enter a {'whole ' if whole else ''}number{span}"


def _check(b: TrainSettings) -> tuple[list[dict], dict]:
    """Every wrong setting as { field, message }, and the settings as numbers."""
    errors: list[dict] = []
    val: dict[str, Any] = {"params": {}, "search": None}

    def bad(field: str, message: str):
        errors.append({"field": field, "message": message})

    algo = ALGORITHMS.get(b.algorithm)
    if not algo:
        bad("algorithm", f"Unknown algorithm {b.algorithm}")
        return errors, val
    clustering = algo["task"] == "clustering"
    if b.scaler not in SCALERS:
        bad("scaler", f"Scaling must be one of {', '.join(SCALERS)}")
    for k, v in b.params.items():
        if v is None:
            continue
        if k not in algo["params"]:
            bad(f"params.{k}", f"{algo['label']} has no parameter {k}")
            continue
        val["params"][k], msg = _setting(v, algo["params"][k])
        if msg:
            bad(f"params.{k}", msg)
    for k in ("testSize", "seed"):
        raw = getattr(b, k)
        val[k], msg = _setting(LIMITS[k]["default"] if raw is None else raw, LIMITS[k])
        if msg and not (k == "testSize" and clustering):
            bad(k, msg)
    if not b.features:
        bad("features", "Choose at least one feature")
    if not clustering and not b.target:
        bad("target", "Choose the target column")

    sp = (b.search or {}).get("params")
    if sp and clustering:
        bad("search", "Parameter search needs a target to compare results")
    elif sp:
        grid: dict[str, list] = {}
        combos = 1
        if not isinstance(sp, dict):
            bad("search", 'List the values to try per parameter, e.g. { "max_depth": [3, 6, 10] }')
            sp = {}
        for k, vs in sp.items():
            if k not in algo["params"]:
                bad(f"search.{k}", f"{algo['label']} has no parameter {k}")
                continue
            if not isinstance(vs, list) or not vs:
                bad(f"search.{k}", f"{k} needs a list of values, e.g. [{algo['params'][k]['default']}]")
                continue
            grid[k] = []
            for v in vs:
                x, msg = _setting(v, algo["params"][k])
                if msg:
                    bad(f"search.{k}", f"{k}: {msg[0].lower()}{msg[1:]} (got {json.dumps(v, ensure_ascii=False, default=str)[:60]})")
                    break
                grid[k].append(x)
            combos *= len(vs)
        kind = b.search.get("type") or "grid"
        if kind not in ("grid", "random"):
            bad("search.type", "Search type must be grid or random")
        cv, msg = _setting(b.search["cv"] if b.search.get("cv") is not None else LIMITS["cv"]["default"], LIMITS["cv"])
        if msg:
            bad("search.cv", msg)
        it, msg = _setting(b.search["iterations"] if b.search.get("iterations") is not None else LIMITS["iterations"]["default"], LIMITS["iterations"])
        if msg and kind == "random":
            bad("search.iterations", msg)
        if kind == "grid" and combos > MAX_COMBINATIONS:
            bad("search", f"{combos:,} combinations is more than {MAX_COMBINATIONS}; try fewer values or a random search")
        val["search"] = {"type": kind, "params": grid, "cv": cv, "iterations": it}

    steps = [st.model_dump() for st in b.steps]
    val["inputs"] = recipe.required(steps, b.features)
    if b.target:
        for f in b.features:
            if f == b.target:
                bad("features", f"{f} is the target and cannot also be a feature")
            elif b.target in recipe.required(steps, [f]):
                bad("features", f"{f} is calculated from {b.target}, the target, which is not known when predicting")
    return errors, val


@app.post("/validate")
def validate(body: TrainSettings):
    errors, val = _check(body)
    return {"errors": errors, "inputs": val.get("inputs", [])}


def _model_columns(df: pd.DataFrame, features: list[str]) -> pd.DataFrame:
    """The columns the pipeline takes: numbers as float, everything else as text, blanks as missing."""
    X = pd.DataFrame(index=df.index)
    for c in features:
        s = df[c]
        X[c] = s.astype(float) if pd.api.types.is_numeric_dtype(s) else s.map(lambda v: np.nan if pd.isna(v) else str(v)).astype(object)
    return X


def _describe_inputs(df: pd.DataFrame, names: list[str]) -> list[dict]:
    """Name, type and a typical value (middle number / most frequent text) of each raw input."""
    out = []
    for c in names:
        s = df[c].dropna()
        number = pd.api.types.is_numeric_dtype(df[c])
        ex: Any = None
        if len(s):
            ex = float(s.astype(float).quantile(0.5, interpolation="nearest")) if number else str(s.mode().iloc[0])
            if number and float(ex).is_integer():
                ex = int(ex)
        out.append({"name": c, "type": "number" if number else "text", "example": ex})
    return out


def _run(what: str, fn, *args):
    """scikit-learn raises ValueError / TypeError for data it cannot use: that is the caller's data, not a server fault."""
    try:
        return fn(*args)
    except (ValueError, TypeError) as e:
        text = (str(e).strip().splitlines() or [type(e).__name__])[0][:300]
        raise HTTPException(400, f"{what}: {text}") from None


def _pipeline(df: pd.DataFrame, features: list[str], scaler: str, model) -> Pipeline:
    num = [c for c in features if pd.api.types.is_numeric_dtype(df[c])]
    cat = [c for c in features if c not in num]
    steps = []
    if num:
        sc = SCALERS.get(scaler)
        steps.append(("num", Pipeline([("impute", SimpleImputer(strategy="median"))] + ([("scale", sc())] if sc else [])), num))
    if cat:
        steps.append(("cat", Pipeline([("impute", SimpleImputer(strategy="most_frequent")), ("onehot", OneHotEncoder(handle_unknown="ignore"))]), cat))
    return Pipeline([("prep", ColumnTransformer(steps)), ("model", model)])


def _importance(pipe: Pipeline, features: list[str]) -> list[dict]:
    model = pipe.named_steps["model"]
    try:
        names = list(pipe.named_steps["prep"].get_feature_names_out())
    except Exception:  # noqa: BLE001
        names = features
    vals = None
    if hasattr(model, "feature_importances_"):
        vals = model.feature_importances_
    elif hasattr(model, "coef_"):
        c = np.asarray(model.coef_)
        vals = np.abs(c).mean(axis=0) if c.ndim > 1 else np.abs(c)
    if vals is None or len(vals) != len(names):
        return []
    tot = float(np.sum(vals)) or 1.0
    return sorted([{"feature": n.split("__", 1)[-1], "score": float(v) / tot} for n, v in zip(names, vals)], key=lambda r: -r["score"])[:30]


@app.post("/train")
def train(body: TrainIn):
    t0 = time.time()
    errors, val = _check(body)
    if errors:
        raise HTTPException(400, "; ".join(f"{e['field'].split('.')[-1]}: {e['message']}" if e["field"].startswith("params.") else e["message"] for e in errors))
    algo = ALGORITHMS[body.algorithm]
    task, features, steps = algo["task"], list(dict.fromkeys(body.features)), [st.model_dump() for st in body.steps]
    df = _frame(body.rows)
    raw = recipe.required(steps, features)
    missing = [c for c in dict.fromkeys(raw + ([] if task == "clustering" else recipe.required(steps, [body.target]))) if c not in df.columns]
    if missing:
        raise HTTPException(400, f"Columns not in the data: {', '.join(missing)}")
    params = dict(val["params"])
    if "random_state" in algo["cls"]().get_params() and (task in ("classification", "clustering") or body.algorithm != "ridge"):
        params.setdefault("random_state", val["seed"])
    if body.algorithm == "kmeans":
        params.setdefault("n_init", 10)
    report: dict[str, Any] = {"task": task, "algorithm": body.algorithm, "features": features, "scaler": body.scaler, "params": params}

    if task == "clustering":
        prepared, fitted, removed = recipe.fit(df, steps)
        if len(prepared) < 10:
            raise HTTPException(400, f"Need at least 10 rows after preparation (have {len(prepared)})")
        if params.get("n_clusters", 8) >= len(prepared):
            raise HTTPException(400, f"n_clusters must be smaller than the number of rows ({len(prepared)})")
        X = _model_columns(prepared, features)
        pipe = _pipeline(X, features, body.scaler, algo["cls"](**params))
        _run("Training", pipe.fit, X)
        labels = pipe.named_steps["model"].labels_
        Xt = pipe.named_steps["prep"].transform(X)
        report["rows"] = len(df)
        report["metrics"] = {"silhouette": float(silhouette_score(Xt, labels)) if 1 < len(set(labels)) < len(labels) else None, "inertia": float(pipe.named_steps["model"].inertia_)}
        report["clusters"] = [{"cluster": int(k), "size": int(v)} for k, v in zip(*np.unique(labels, return_counts=True))]
    else:
        # which rows have a target (and which class) once prepared; the learned values below come from the training rows only
        whole, _, _ = recipe.fit(df, [s for s in steps if not (s["op"] == "outliers" and (s.get("action") or "remove") == "remove")])
        if body.target not in whole.columns:
            raise HTTPException(400, f"Columns not in the data: {body.target}")
        y = whole[body.target].dropna()
        if len(y) < 10:
            raise HTTPException(400, f"Need at least 10 rows with a target value (have {len(y)})")
        if task == "regression" and not pd.api.types.is_numeric_dtype(y):
            raise HTTPException(400, f"{body.target} is text; {algo['label']} ({task}) needs a numeric target")
        as_y = (lambda s: s.astype(str)) if task == "classification" else (lambda s: s.astype(float))
        y = as_y(y)
        if task == "classification" and y.nunique() < 2:
            raise HTTPException(400, f"{body.target} has one value only; a classification needs at least two")
        strat = y if task == "classification" and y.value_counts().min() >= 2 else None
        tr, te = _run("Test share", lambda: train_test_split(y.index, test_size=val["testSize"], random_state=val["seed"], stratify=strat))
        ptr, fitted, removed = recipe.fit(df.loc[tr], steps)
        ptr = ptr.dropna(subset=[body.target])
        if len(ptr) < 5:
            raise HTTPException(400, f"Only {len(ptr)} training rows are left after the preparation steps")
        pte = recipe.apply(df.loc[te], fitted).dropna(subset=[body.target])
        Xtr, Xte, ytr, yte = _model_columns(ptr, features), _model_columns(pte, features), as_y(ptr[body.target]), as_y(pte[body.target])
        pipe = _pipeline(Xtr, features, body.scaler, algo["cls"](**params))
        search = val["search"]
        if search:
            grid = {f"model__{k}": v for k, v in search["params"].items()}
            scoring = "f1_weighted" if task == "classification" else "r2"
            if search["type"] == "random":
                s = RandomizedSearchCV(pipe, grid, n_iter=min(search["iterations"], math.prod(len(v) for v in grid.values())), cv=search["cv"], scoring=scoring, random_state=val["seed"])
            else:
                s = GridSearchCV(pipe, grid, cv=search["cv"], scoring=scoring)
            _run("Parameter search", s.fit, Xtr, ytr)
            pipe = s.best_estimator_
            report["search"] = {"type": search["type"], "best": {k.replace("model__", ""): v for k, v in s.best_params_.items()}, "bestScore": float(s.best_score_), "tried": len(s.cv_results_["params"]),
                                "combinations": math.prod(len(v) for v in grid.values()), "cv": search["cv"], **({"iterations": search["iterations"]} if search["type"] == "random" else {})}
            report["params"] = {**params, **report["search"]["best"]}
        else:
            _run("Training", pipe.fit, Xtr, ytr)
        pred = _run("Evaluation", pipe.predict, Xte)
        report["rows"] = len(y)
        report["split"] = {"train": len(Xtr), "test": len(Xte)}
        if task == "classification":
            labels = sorted(y.unique().tolist())
            m = {"accuracy": accuracy_score(yte, pred), "precision": precision_score(yte, pred, average="weighted", zero_division=0),
                 "recall": recall_score(yte, pred, average="weighted", zero_division=0), "f1": f1_score(yte, pred, average="weighted", zero_division=0)}
            if len(labels) == 2 and hasattr(pipe, "predict_proba"):
                try:
                    m["auc"] = roc_auc_score(yte, pipe.predict_proba(Xte)[:, 1])
                except Exception:  # noqa: BLE001
                    pass
            report["metrics"] = m
            report["confusion"] = {"labels": labels, "matrix": confusion_matrix(yte, pred, labels=labels).tolist()}
        else:
            report["metrics"] = {"mae": mean_absolute_error(yte, pred), "rmse": math.sqrt(mean_squared_error(yte, pred)), "r2": r2_score(yte, pred) if len(yte) > 1 else None}
            report["samples"] = [{"actual": float(a), "predicted": float(p)} for a, p in list(zip(yte.tolist(), pred.tolist()))[:200]]
        report["importance"] = _importance(pipe, features)
    inputs = _describe_inputs(df, raw)
    report.update(inputs=inputs, preparation=recipe.describe(fitted), removedRows=removed)
    report["trainMs"] = int((time.time() - t0) * 1000)
    buf = io.BytesIO(); joblib.dump({"pipeline": pipe, "features": features, "task": task, "recipe": fitted, "inputs": inputs}, buf)
    return JSONResponse(_clean({"report": report, "artifact": base64.b64encode(buf.getvalue()).decode()}))


# ---------------------------------------------------------------- predict
_cache: dict[str, dict] = {}


class VersionIn(BaseModel):
    versionId: str
    artifact: str | None = None


class PredictIn(VersionIn):
    rows: list[dict]


def _version(body: VersionIn) -> dict | None:
    """The loaded model version; None = the API has to send the artifact (409 need_artifact)."""
    m = _cache.get(body.versionId)
    if m is None and body.artifact:
        raw = base64.b64decode(body.artifact)
        if raw.lstrip()[:1] == b"<":
            try:
                m = {"pmml": PmmlModel(raw.decode("utf-8"))}
            except PmmlError as e:
                raise HTTPException(400, str(e))
        else:
            m = _wrap(joblib.load(io.BytesIO(raw)))
        if len(_cache) > 50:
            _cache.pop(next(iter(_cache)))
        _cache[body.versionId] = m
    return m


def _inputs_of(m: dict) -> list[dict]:
    """Inputs of a loaded version. Versions trained before inputs were kept: read from the pipeline's own imputers."""
    if "pmml" in m:
        return [{"name": i["name"], "type": "text" if i.get("optype") == "categorical" or i.get("dataType") == "string" else "number", "example": None} for i in m["pmml"].inputs]
    if m.get("inputs"):
        return m["inputs"]
    known: dict[str, dict] = {}
    prep = m["pipeline"].named_steps.get("prep") if isinstance(m["pipeline"], Pipeline) else None
    for name, tr, cols in getattr(prep, "transformers_", []):
        if name in ("num", "cat") and hasattr(tr, "named_steps"):
            for c, v in zip(cols, tr.named_steps["impute"].statistics_):
                known[c] = {"name": c, "type": "number" if name == "num" else "text", "example": v}
    return [known.get(f, {"name": f, "type": None, "example": None}) for f in m["features"]]


def _input_frame(rows: list[dict], inputs: list[dict]) -> pd.DataFrame:
    """Rows as the model takes them; a value of the wrong kind is reported with its row and field."""
    if not rows:
        raise HTTPException(400, "Send at least one row")
    missing = [i["name"] for i in inputs if not any(i["name"] in r for r in rows)]
    if missing:
        raise HTTPException(400, f"Missing input fields: {', '.join(missing)}")
    errors, cols = [], {}
    for i in inputs:
        name, vals = i["name"], []
        for n, r in enumerate(rows):
            v = r.get(name)
            if v is None or v == "" or (isinstance(v, float) and math.isnan(v)):
                v = np.nan
            elif i["type"] == "number":
                x = float(v) if isinstance(v, bool) else _to_number(v)
                if x is None:
                    errors.append({"row": n + 1, "field": name, "message": f"must be a number (got {json.dumps(v, ensure_ascii=False)[:60]})"})
                    x = np.nan
                v = x
            elif i["type"] == "text":
                if isinstance(v, (dict, list)):
                    errors.append({"row": n + 1, "field": name, "message": "must be a single value"})
                    v = np.nan
                else:
                    v = str(v)
            vals.append(v)
        cols[name] = pd.Series(vals, dtype=float if i["type"] == "number" else object)
    if errors:
        errors.sort(key=lambda e: e["row"])
        text = "; ".join(f"Row {e['row']}: {e['field']} {e['message']}" for e in errors[:5]) + (f"; and {len(errors) - 5} more" if len(errors) > 5 else "")
        raise HTTPException(400, {"message": text, "errors": errors[:100]})
    df = pd.DataFrame(cols)
    for i in inputs:
        if i["type"] is None:    # a plain scikit-learn file does not say what its inputs are
            c = df[i["name"]]
            num = pd.to_numeric(c, errors="coerce")
            df[i["name"]] = num if num.notna().equals(c.notna()) else c
    return df


@app.post("/describe")
def describe(body: VersionIn):
    m = _version(body)
    if m is None:
        return JSONResponse({"error": "need_artifact"}, status_code=409)
    return _clean({"inputs": _inputs_of(m)})


@app.post("/predict")
def predict(body: PredictIn):
    m = _version(body)
    if m is None:
        return JSONResponse({"error": "need_artifact"}, status_code=409)
    if "pmml" in m:
        out = []
        for n, r in enumerate(body.rows):   # full precision: scores are compared with the reference scorer
            try:
                out.append(m["pmml"].score(r))
            except (PmmlError, OverflowError) as e:
                raise HTTPException(400, f"{f'Row {n + 1}: ' if len(body.rows) > 1 else ''}{e if isinstance(e, PmmlError) else 'the values are out of range'}")
        return {"results": out}
    df = _input_frame(body.rows, _inputs_of(m))
    if m.get("recipe"):
        df = recipe.apply(df, m["recipe"], want=m["features"])
    X = _model_columns(df, m["features"]) if "inputs" in m else df[m["features"]]
    pipe: Pipeline = m["pipeline"]
    pred = _run("The model could not use these rows", pipe.predict, X)
    out = []
    proba = pipe.predict_proba(X) if m["task"] == "classification" and hasattr(pipe, "predict_proba") else None
    classes = list(pipe.classes_) if proba is not None else None
    for i, p in enumerate(pred):
        r: dict[str, Any] = {"prediction": p.item() if hasattr(p, "item") else p}
        if proba is not None:
            r["probability"] = float(max(proba[i])); r["probabilities"] = {str(c): float(v) for c, v in zip(classes, proba[i])}
            r.update({f"probability_{c}": float(v) for c, v in zip(classes, proba[i])})
        out.append(r)
    return _clean({"results": out})


class PmmlIn(BaseModel):
    pmml: str


@app.post("/pmml/inspect")
def pmml_inspect(body: PmmlIn):
    """Read an uploaded PMML file: model type, PMML version, inputs, outputs, coefficients."""
    try:
        return _clean(PmmlModel(body.pmml).describe())
    except PmmlError as e:
        raise HTTPException(400, str(e))


def _wrap(obj: Any) -> dict:
    """A trained-in-xRules artifact is {pipeline, features, task}; a plain scikit-learn pickle is wrapped the same way."""
    if isinstance(obj, dict) and "pipeline" in obj:
        return obj
    if not hasattr(obj, "predict"):
        raise HTTPException(400, "The file is not a model (no predict method)")
    feats = [str(f) for f in getattr(obj, "feature_names_in_", [])] or [f"x{i + 1}" for i in range(int(getattr(obj, "n_features_in_", 0) or 0))]
    task = "classification" if hasattr(obj, "predict_proba") and hasattr(obj, "classes_") else "regression"
    return {"pipeline": obj, "features": feats, "task": task}


class PickleIn(BaseModel):
    artifact: str


@app.post("/pickle/inspect")
def pickle_inspect(body: PickleIn):
    """Read an uploaded scikit-learn pickle / joblib file: estimator, inputs, task, classes."""
    try:
        m = _wrap(joblib.load(io.BytesIO(base64.b64decode(body.artifact))))
    except HTTPException:
        raise
    except Exception as e:  # noqa: BLE001
        raise HTTPException(400, f"Not a readable scikit-learn model file ({type(e).__name__}: {e})")
    est = m["pipeline"]
    final = est.steps[-1][1] if hasattr(est, "steps") else est
    return _clean({"modelType": type(final).__name__, "algorithm": f"{type(final).__module__}.{type(final).__name__}", "function": m["task"],
                   "inputs": [{"name": f, "type": "double"} for f in m["features"]],
                   "target": {"name": "prediction", "values": [str(c) for c in getattr(est, "classes_", [])]} if m["task"] == "classification" else None,
                   "outputs": ([{"name": f"probability({c})", "feature": "probability", "value": str(c)} for c in getattr(est, "classes_", [])] if m["task"] == "classification" else [])
                   + [{"name": "prediction", "feature": "predictedValue"}], "supported": True})
