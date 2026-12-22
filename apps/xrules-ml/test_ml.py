"""ML service tests: python -m pytest apps/xrules-ml (needs requirements.txt + pytest + httpx)."""
import base64
import io
import json

import joblib
import numpy as np
import pandas as pd
import pytest
from fastapi.testclient import TestClient
from sklearn.linear_model import LinearRegression

import app as A
import recipe

client = TestClient(A.app)
CATS = ["people", "equipment", "building"]


def rows(n=300, seed=7):
    """Budget-like rows: missing quantities, a few extreme amounts, an id column."""
    rng = np.random.default_rng(seed)
    out = []
    for i in range(n):
        qty, cat = int(rng.integers(1, 60)), CATS[int(rng.integers(0, 3))]
        amount = float(qty * {"people": 15000, "equipment": 40000, "building": 90000}[cat] * rng.uniform(0.8, 1.2))
        out.append({"item_id": f"T{i:04d}", "qty": None if i % 25 == 3 else qty, "amount": amount * (60 if i in (5, 90, 170) else 1), "category": cat,
                    "readiness": round(min(5, max(0, qty / 15 + float(rng.normal(0, .3)))), 2), "ok": "yes" if qty > 25 else "no"})
    return out


STEPS = [{"op": "fillna", "columns": ["qty"], "method": "median"}, {"op": "derive", "name": "unit_cost", "expr": "amount / qty"},
         {"op": "outliers", "columns": ["amount"], "method": "zscore", "action": "remove"}, {"op": "drop", "columns": ["item_id"]}]


def train(**over):
    body = {"rows": rows(), "algorithm": "random_forest", "target": "ok", "features": ["qty", "unit_cost", "category"], "steps": STEPS, "params": {"n_estimators": 20, "max_depth": 4}, **over}
    return client.post("/train", json=body)


# ------------------------------------------------------------ preparation inside the model
def test_values_are_learned_from_the_training_rows_and_reused():
    r = train()
    assert r.status_code == 200, r.text
    rep, art = r.json()["report"], r.json()["artifact"]
    m = joblib.load(io.BytesIO(base64.b64decode(art)))
    fill = m["recipe"][0]["values"]["qty"]
    # one row with qty missing gets the fill value from training, whatever else is in the request
    one = client.post("/predict", json={"versionId": "p1", "artifact": art, "rows": [{"qty": None, "amount": 900000, "category": "people"}]}).json()["results"][0]
    same = client.post("/predict", json={"versionId": "p1", "rows": [{"qty": fill, "amount": 900000, "category": "people"}, {"qty": 1, "amount": 5, "category": "people"}]}).json()["results"][0]
    assert one == same
    # callers send raw columns; the derived one is computed
    assert [i["name"] for i in rep["inputs"]] == ["qty", "amount", "category"]
    assert [p["label"] for p in rep["preparation"]] == ["Fill missing", "New column", "Outliers", "Remove columns"]


def test_outliers_leave_training_only():
    r = train().json()["report"]
    assert r["rows"] == 300 and r["split"]["test"] == 60
    assert r["split"]["train"] + r["removedRows"] == 240 and r["removedRows"] >= 1
    art = train().json()["artifact"]
    got = client.post("/predict", json={"versionId": "p2", "artifact": art, "rows": [{"qty": 5, "amount": 9e9, "category": "people"}] * 3}).json()["results"]
    assert len(got) == 3   # an extreme row still gets its prediction


def test_scaling_step_uses_training_values_and_matches_prepare():
    df = pd.DataFrame({"a": [0.0, 5, 10, 20], "b": [1.0, 2, 3, 4]})
    done, fitted, _ = recipe.fit(df, [{"op": "minmax", "columns": ["a"]}, {"op": "standard", "columns": ["b"]}])
    assert done["a"].tolist() == [0, .25, .5, 1] and abs(done["b"].mean()) < 1e-12
    assert recipe.apply(pd.DataFrame({"a": [40.0], "b": [2.5]}), fitted).iloc[0].tolist() == [2, 0]
    out = client.post("/prepare", json={"rows": df.to_dict("records"), "steps": [{"op": "minmax", "columns": ["a"]}]}).json()
    assert out["fitted"] == [{"op": "minmax", "columns": ["a"], "data_min": [0], "data_max": [20]}]


def test_division_by_zero_is_a_missing_value():
    art = train().json()["artifact"]
    assert client.post("/predict", json={"versionId": "p3", "artifact": art, "rows": [{"qty": 0, "amount": 10, "category": "people"}]}).status_code == 200


def test_feature_calculated_from_the_target_is_refused():
    r = train(algorithm="linear_regression", target="amount", params={})
    assert r.status_code == 400 and "unit_cost is calculated from amount" in r.json()["detail"]


def test_columns_only_unused_steps_need_are_not_asked_for():
    art = train(features=["qty", "category"]).json()["artifact"]
    assert client.post("/predict", json={"versionId": "p4", "artifact": art, "rows": [{"qty": 3, "category": "people"}]}).status_code == 200


@pytest.mark.parametrize("algo", list(A.ALGORITHMS))
def test_every_algorithm_trains_with_preparation_and_predicts_its_own_example(algo):
    task = A.ALGORITHMS[algo]["task"]
    r = train(algorithm=algo, target={"regression": "readiness", "classification": "ok"}.get(task), params={k: v["min"] if k == "n_estimators" else v["default"] for k, v in A.ALGORITHMS[algo]["params"].items()})
    assert r.status_code == 200, r.text
    ex = {i["name"]: i["example"] for i in r.json()["report"]["inputs"]}
    p = client.post("/predict", json={"versionId": f"a-{algo}", "artifact": r.json()["artifact"], "rows": [ex]})
    assert p.status_code == 200 and "prediction" in p.json()["results"][0]


# ------------------------------------------------------------ settings
@pytest.mark.parametrize("algo,name", [(a, p) for a, s in A.ALGORITHMS.items() for p in s["params"]])
def test_every_parameter_refuses_text_and_out_of_range(algo, name):
    spec = A.ALGORITHMS[algo]["params"][name]
    base = {"algorithm": algo, "target": None if A.ALGORITHMS[algo]["task"] == "clustering" else "ok", "features": ["qty"]}
    for bad in ["abc", "", -3, "1_0", "nan", True, *([2.5] if spec["type"] == "int" else []), *([spec["max"] + 1] if "max" in spec else [])]:
        errs = client.post("/validate", json={**base, "params": {name: bad}}).json()["errors"]
        assert [e["field"] for e in errs] == [f"params.{name}"], (bad, errs)
        assert errs[0]["message"].startswith("Enter a")
        assert client.post("/train", json={**base, "rows": rows(20), "params": {name: bad}}).status_code == 400
    assert client.post("/validate", json={**base, "params": {name: str(spec["default"])}}).json()["errors"] == []


@pytest.mark.parametrize("over,field", [
    ({"testSize": 0}, "testSize"), ({"testSize": "abc"}, "testSize"), ({"testSize": 0.9}, "testSize"), ({"scaler": "x"}, "scaler"), ({"seed": -1}, "seed"),
    ({"search": {"params": {"max_depth": [3, "abc"]}}}, "search.max_depth"), ({"search": {"params": {"max_depth": 3}}}, "search.max_depth"),
    ({"search": {"params": {"max_depth": [-3]}}}, "search.max_depth"), ({"search": {"params": {"depth": [3]}}}, "search.depth"),
    ({"search": {"type": "random", "params": {"max_depth": [3]}, "iterations": 0}}, "search.iterations"), ({"search": {"type": "bayes", "params": {"max_depth": [3]}}}, "search.type"),
    ({"search": {"params": {"max_depth": list(range(1, 60)), "n_estimators": list(range(10, 60))}}}, "search"), ({"search": {"params": {"max_depth": [3]}, "cv": 1}}, "search.cv"),
    ({"target": None}, "target"), ({"features": []}, "features"), ({"features": ["ok"]}, "features"), ({"algorithm": "magic"}, "algorithm")])
def test_other_settings(over, field):
    errs = client.post("/validate", json={"algorithm": "random_forest", "target": "ok", "features": ["qty"], **over}).json()["errors"]
    assert [e["field"] for e in errs] == [field]


def test_random_search_runs_the_chosen_number_of_rounds():
    r = train(search={"type": "random", "params": {"max_depth": [2, 3, 4, 5, 6], "n_estimators": [10, 15, 20]}, "iterations": 4}).json()["report"]["search"]
    assert (r["type"], r["tried"], r["iterations"], r["combinations"]) == ("random", 4, 4, 15)
    g = train(search={"params": {"max_depth": [2, 3, 4]}}).json()["report"]["search"]
    assert (g["type"], g["tried"]) == ("grid", 3)


# ------------------------------------------------------------ prediction input
def test_wrong_kind_names_row_and_field():
    art = train(algorithm="random_forest_reg", target="readiness").json()["artifact"]
    call = lambda rs: client.post("/predict", json={"versionId": "t1", "artifact": art, "rows": rs})
    r = call([{"qty": 1, "amount": 2, "category": "people"}, {"qty": 3, "amount": "abc", "category": "people"}])
    assert r.status_code == 400 and r.json()["detail"] == {"message": 'Row 2: amount must be a number (got "abc")', "errors": [{"row": 2, "field": "amount", "message": 'must be a number (got "abc")'}]}
    assert call([{"amount": "12.5", "qty": "3", "category": "people"}]).status_code == 200
    assert call([{"amount": 3, "category": "x"}]).json()["detail"] == "Missing input fields: qty"
    assert call([]).json()["detail"] == "Send at least one row"
    assert call([1]).json()["detail"].startswith("Row 1 must be a set of fields")
    assert call([{"amount": {"a": 1}, "qty": 1, "category": ["x"]}]).status_code == 400


def old_artifact():
    """As stored by versions trained before preparation travelled with the model."""
    df = A._frame([{"AMT": i * 10.0, "QTY": i, "GROUP": "A" if i % 2 else "B"} for i in range(1, 40)])
    pipe = A._pipeline(df, ["QTY", "GROUP"], "robust", LinearRegression()).fit(df[["QTY", "GROUP"]], df["AMT"])
    buf = io.BytesIO(); joblib.dump({"pipeline": pipe, "features": ["QTY", "GROUP"], "task": "regression"}, buf)
    return base64.b64encode(buf.getvalue()).decode()


def test_versions_trained_before_keep_working():
    art = old_artifact()
    assert client.post("/describe", json={"versionId": "o1"}).status_code == 409
    d = client.post("/describe", json={"versionId": "o1", "artifact": art}).json()["inputs"]
    assert d == [{"name": "QTY", "type": "number", "example": 20}, {"name": "GROUP", "type": "text", "example": "A"}]
    ok = client.post("/predict", json={"versionId": "o1", "rows": [{"QTY": 7, "GROUP": "A"}]}).json()["results"][0]["prediction"]
    assert abs(ok - 70) < 1e-6
    assert "Row 1: QTY must be a number" in client.post("/predict", json={"versionId": "o1", "rows": [{"QTY": "abc", "GROUP": "A"}]}).json()["detail"]["message"]


def test_plain_sklearn_file():
    lr = LinearRegression().fit(pd.DataFrame({"a": [1.0, 2, 3], "b": [1.0, 0, 1]}), [1, 2, 3])
    buf = io.BytesIO(); joblib.dump(lr, buf); art = base64.b64encode(buf.getvalue()).decode()
    assert client.post("/predict", json={"versionId": "s1", "artifact": art, "rows": [{"a": "2", "b": 0}]}).status_code == 200
    r = client.post("/predict", json={"versionId": "s1", "rows": [{"a": "x", "b": 0}]})
    assert r.status_code == 400 and json.dumps(r.json())


def test_clustering():
    r = train(algorithm="kmeans", target=None, params={"n_clusters": 3})
    assert r.status_code == 200 and len(r.json()["report"]["clusters"]) == 3
