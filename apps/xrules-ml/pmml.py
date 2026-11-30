"""PMML import and scoring (no Java). Reads the PMML document, describes it in plain terms
(inputs, outputs, model type, PMML version) and scores rows.

Supported: RegressionModel (regression and classification; normalization none / logit /
softmax / simplemax / probit / cloglog / loglog / cauchit / exp) with numeric and categorical
predictors, MiningField missing-value replacement, and OutputField probability /
predictedValue. Anything else is reported as not supported at import time.
"""
from __future__ import annotations

import math
import xml.etree.ElementTree as ET
from typing import Any

SUPPORTED = {"RegressionModel"}
MODEL_TAGS = {"RegressionModel", "TreeModel", "MiningModel", "Scorecard", "NeuralNetwork", "GeneralRegressionModel",
              "NaiveBayesModel", "SupportVectorMachineModel", "ClusteringModel", "RuleSetModel", "NearestNeighborModel"}


def _local(tag: str) -> str:
    return tag.split("}", 1)[-1]


def _children(el, name):
    return [c for c in el if _local(c.tag) == name]


def _child(el, name):
    for c in el:
        if _local(c.tag) == name:
            return c
    return None


class PmmlError(ValueError):
    pass


class PmmlModel:
    def __init__(self, text: str):
        try:
            root = ET.fromstring(text.encode("utf-8") if isinstance(text, str) else text)
        except ET.ParseError as e:
            raise PmmlError(f"Not a readable PMML file ({e})")
        if _local(root.tag) != "PMML":
            raise PmmlError("Not a PMML file (the top element is not <PMML>)")
        self.pmml_version = root.get("version")
        hdr = _child(root, "Header")
        app = _child(hdr, "Application") if hdr is not None else None
        ts = _child(hdr, "Timestamp") if hdr is not None else None
        self.application = f"{app.get('name')} {app.get('version') or ''}".strip() if app is not None else None
        self.timestamp = (ts.text or "").strip() if ts is not None else None
        dd = _child(root, "DataDictionary")
        self.fields: dict[str, dict] = {}
        for f in _children(dd, "DataField") if dd is not None else []:
            self.fields[f.get("name")] = {"name": f.get("name"), "dataType": f.get("dataType"), "optype": f.get("optype"),
                                          "values": [v.get("value") for v in _children(f, "Value")]}
        models = [c for c in root if _local(c.tag) in MODEL_TAGS]
        if not models:
            raise PmmlError("The PMML file has no model element")
        m = models[0]
        self.model_type = _local(m.tag)
        self.function = m.get("functionName")
        self.algorithm = m.get("algorithmName")
        self.normalization = m.get("normalizationMethod", "none")
        self.supported = self.model_type in SUPPORTED
        ms = _child(m, "MiningSchema")
        self.inputs: list[dict] = []
        self.target: dict | None = None
        for mf in _children(ms, "MiningField") if ms is not None else []:
            name = mf.get("name"); usage = mf.get("usageType", "active")
            meta = dict(self.fields.get(name, {"name": name}))
            if usage in ("target", "predicted"):
                self.target = meta
            elif usage == "active":
                meta["missing"] = mf.get("missingValueReplacement")
                self.inputs.append(meta)
        out = _child(m, "Output")
        self.outputs = [{"name": o.get("name"), "feature": o.get("feature", "predictedValue"), "value": o.get("value"), "dataType": o.get("dataType")}
                        for o in (_children(out, "OutputField") if out is not None else [])]
        self.tables = []
        if self.model_type == "RegressionModel":
            for t in _children(m, "RegressionTable"):
                self.tables.append({
                    "intercept": float(t.get("intercept", 0) or 0), "category": t.get("targetCategory"),
                    "numeric": [(p.get("name"), float(p.get("coefficient")), float(p.get("exponent", 1) or 1)) for p in _children(t, "NumericPredictor")],
                    "categorical": [(p.get("name"), p.get("value"), float(p.get("coefficient"))) for p in _children(t, "CategoricalPredictor")],
                })

    # ------------------------------------------------------------ describe
    def describe(self) -> dict:
        return {"pmmlVersion": self.pmml_version, "application": self.application, "timestamp": self.timestamp,
                "modelType": self.model_type, "function": self.function, "algorithm": self.algorithm,
                "normalization": self.normalization, "supported": self.supported,
                "reason": None if self.supported else f"{self.model_type} is not supported yet (supported: {', '.join(sorted(SUPPORTED))})",
                "inputs": [{"name": i["name"], "type": i.get("dataType"), "kind": i.get("optype"), "missing": i.get("missing")} for i in self.inputs],
                "target": {"name": self.target["name"], "values": self.target.get("values") or []} if self.target else None,
                "outputs": self.outputs or self._default_outputs(),
                "coefficients": [{"category": t["category"], "intercept": t["intercept"],
                                  "terms": [{"input": n, "weight": c} for n, c, _ in t["numeric"]] + [{"input": f"{n} = {v}", "weight": c} for n, v, c in t["categorical"]]}
                                 for t in self.tables]}

    def _default_outputs(self):
        if self.function == "classification":
            return [{"name": f"probability({c['category']})", "feature": "probability", "value": c["category"]} for c in self.tables]
        return [{"name": "predicted", "feature": "predictedValue", "value": None}]

    # ------------------------------------------------------------ score
    def _num(self, row: dict, name: str, meta: dict):
        v = row.get(name)
        if v is None or v == "":
            if meta.get("missing") is not None:
                v = meta["missing"]
            else:
                raise PmmlError(f"Missing input: {name}")
        if meta.get("optype") == "categorical" or meta.get("dataType") == "string":
            return str(v)
        try:
            return float(v)
        except (TypeError, ValueError):
            raise PmmlError(f"Input {name} must be a number (got {v!r})")

    def _y(self, t: dict, x: dict) -> float:
        y = t["intercept"]
        for n, c, e in t["numeric"]:
            y += c * (x[n] ** e)
        for n, v, c in t["categorical"]:
            if str(x[n]) == str(v):
                y += c
        return y

    def score(self, row: dict) -> dict:
        if not self.supported:
            raise PmmlError(f"{self.model_type} is not supported yet")
        x = {i["name"]: self._num(row, i["name"], i) for i in self.inputs}
        ys = [self._y(t, x) for t in self.tables]
        if self.function == "regression":
            y = ys[0]
            y = {"none": y, "logit": 1 / (1 + math.exp(-y)), "exp": math.exp(y), "softmax": y}.get(self.normalization, y)
            res = {"prediction": y}
            res["outputs"] = {o["name"]: y for o in self.outputs} if self.outputs else {"predicted": y}
            return res
        cats = [t["category"] for t in self.tables]
        n = self.normalization
        if n == "softmax":
            mx = max(ys); ex = [math.exp(v - mx) for v in ys]; s = sum(ex); p = [v / s for v in ex]
        elif n == "simplemax":
            s = sum(ys); p = [v / s for v in ys]
        else:
            link = {"logit": lambda v: 1 / (1 + math.exp(-v)), "probit": lambda v: 0.5 * (1 + math.erf(v / math.sqrt(2))),
                    "cloglog": lambda v: 1 - math.exp(-math.exp(v)), "loglog": lambda v: math.exp(-math.exp(-v)),
                    "cauchit": lambda v: 0.5 + math.atan(v) / math.pi, "none": lambda v: v}.get(n)
            if link is None:
                raise PmmlError(f"Normalization {n} is not supported")
            if len(cats) == 2:
                p1 = link(ys[0]); p = [p1, 1 - p1]       # the last table is the reference category
            else:
                p = [link(v) for v in ys[:-1]]; p.append(1 - sum(p))
        probs = {str(c): float(v) for c, v in zip(cats, p)}
        best = max(probs, key=probs.get)
        outs = {}
        for o in self.outputs or self._default_outputs():
            if o["feature"] == "probability":
                outs[o["name"]] = probs.get(str(o["value"])) if o.get("value") is not None else probs[best]
            elif o["feature"] == "predictedValue":
                outs[o["name"]] = best
        pred: Any = best
        try:
            pred = int(best) if self.target and self.target.get("dataType") == "integer" else best
        except ValueError:
            pass
        res = {"prediction": pred, "probability": probs[best], "probabilities": probs, "outputs": outs}
        res.update({f"probability_{c}": v for c, v in probs.items()})   # flat names a calculation can read
        return res
