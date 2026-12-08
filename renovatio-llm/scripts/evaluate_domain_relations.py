#!/usr/bin/env python3
"""Reproducible offline gate for cobol.domain.entities.v1; never promotes model output."""

import argparse
import hashlib
import json
import math
import statistics
import time
import urllib.request
from pathlib import Path

import jsonschema
import yaml

ROOT = Path(__file__).resolve().parents[1]
CORPUS = ROOT / "evaluation/domain-relations-v1.json"
GATE = ROOT / "evaluation/domain-relations-gate-v1.json"
PROMPT = ROOT / "src/main/resources/prompts/cobol.domain.entities.v1.yaml"
SCHEMA = ROOT / "src/main/resources/schemas/domain-entities.v1.schema.json"


def digest(value):
    return hashlib.sha256(value).hexdigest()


def messages(prompt, facts):
    result = [{"role": "system", "content": prompt["system"]}]
    for example in prompt["fewShot"]:
        result.append({"role": "user", "content": json.dumps(example["input"], sort_keys=True, separators=(",", ":"))})
        result.append({"role": "assistant", "content": json.dumps(example["output"], sort_keys=True, separators=(",", ":"))})
    result.append({"role": "user", "content": json.dumps(facts, sort_keys=True, separators=(",", ":"))})
    return result


def output_relations(output, facts):
    files = {fact["fd"]: fact for fact in facts["facts"] if "fd" in fact}
    field_owners = {}
    for fd, file in files.items():
        for field in file["fields"]:
            field_owners.setdefault(field, set()).add(fd)
    owners = {}
    for entity in output["entities"]:
        names = entity["sourceFacts"]
        if len(names) != 1 or names[0] not in files or entity["name"] in owners:
            raise ValueError("entity has invented or ambiguous source fact")
        if not set(entity["fields"]).issubset(files[names[0]]["fields"]):
            raise ValueError("entity invents fields")
        owners[entity["name"]] = names[0]
    moves = [(fact["move"]["source"], fact["move"]["target"])
             for fact in facts["facts"] if "move" in fact]
    result = []
    for relation in output["relations"]:
        source_fd = owners.get(relation["fromEntity"])
        target_fd = owners.get(relation["toEntity"])
        field = relation["evidenceField"]
        if not source_fd or not target_fd or source_fd == target_fd:
            raise ValueError("relation has invented or identical endpoint")
        if files[source_fd]["assignTo"] == files[target_fd]["assignTo"]:
            raise ValueError("relation joins one physical dataset")
        if field not in files[source_fd]["fields"]:
            raise ValueError("relation invents evidence field")
        if field_owners[field] != {source_fd}:
            raise ValueError("evidence field belongs to multiple files")
        target_key = files[target_fd].get("recordKey")
        if not target_key or target_key not in files[target_fd]["fields"]:
            raise ValueError("target lacks declared key")
        if field_owners[target_key] != {target_fd}:
            raise ValueError("target key belongs to multiple files")
        frontier = {field}
        for _ in range(len(moves)):
            frontier |= {target for source, target in moves if source in frontier}
        if target_key not in frontier or field == target_key:
            raise ValueError("direction or MOVE evidence is unsupported")
        result.append({"fromFd": source_fd, "toFd": target_fd, "evidenceField": field})
    if len(result) != len({json.dumps(item, sort_keys=True) for item in result}):
        raise ValueError("duplicate output relation")
    return result


def score(record, case, schema):
    response = record.get("response")
    if response is None:
        return {"schemaValid": False, "contractValid": False, "correct": False,
                "error": record.get("error", "no response"), "criticalErrors": []}
    try:
        output = json.loads(response)
        jsonschema.Draft202012Validator(schema).validate(output)
    except (ValueError, jsonschema.ValidationError) as error:
        return {"schemaValid": False, "contractValid": False, "correct": False,
                "error": str(error).splitlines()[0], "criticalErrors": []}
    try:
        relations = output_relations(output, case["input"])
    except ValueError as error:
        return {"schemaValid": True, "contractValid": False, "correct": False,
                "error": str(error), "criticalErrors": [str(error)]}
    expected = {json.dumps(item, sort_keys=True) for item in case["expectedRelations"]}
    actual = {json.dumps(item, sort_keys=True) for item in relations}
    extra = actual - expected
    return {"schemaValid": True, "contractValid": True, "correct": actual == expected,
            "predictedRelations": relations, "criticalErrors": [f"unexpected relation: {item}" for item in sorted(extra)]}


def percentile95(values):
    if not values:
        return None
    ordered = sorted(values)
    return ordered[math.ceil(.95 * len(ordered)) - 1]


def model_digests(endpoint, models):
    tags_url = endpoint.rsplit("/api/", 1)[0] + "/api/tags"
    with urllib.request.urlopen(tags_url, timeout=10) as response:
        available = {entry["name"]: entry["digest"] for entry in json.load(response)["models"]}
    missing = set(models) - available.keys()
    if missing:
        raise ValueError(f"models not installed in selected Ollama instance: {sorted(missing)}")
    return {model: available[model] for model in models}


def summarize(records, cases, gate, human_decisions=None):
    by_id = {case["id"]: case for case in cases}
    human_decisions = human_decisions or {}
    result = {}
    for model in sorted({record["model"] for record in records}):
        selected = [record for record in records if record["model"] == model]
        positive = [record for record in selected if by_id[record["caseId"]]["expectedRelations"]]
        negative = [record for record in selected if not by_id[record["caseId"]]["expectedRelations"]]
        critical = [error for record in selected for error in record["score"]["criticalErrors"]]
        schema_rate = sum(record["score"]["schemaValid"] for record in selected) / len(selected)
        recall = sum(record["score"]["correct"] for record in positive) / len(positive) if positive else None
        abstention = sum(record["score"]["correct"] for record in negative) / len(negative) if negative else None
        p95 = percentile95([record["wallSeconds"] for record in selected])
        reviews = human_decisions.get(model, [])
        if any(review.get("caseId") not in by_id or review.get("decision") not in
               {"accepted", "corrected", "rejected"} or review.get("reviewSeconds", 0) < 0
               for review in reviews):
            raise ValueError("invalid human review record")
        review_cases = {review["caseId"] for review in reviews}
        review_seconds = statistics.mean(review["reviewSeconds"] for review in reviews) if reviews else None
        decision_rates = {action: sum(review["decision"] == action for review in reviews) / len(reviews)
                          for action in ("accepted", "corrected", "rejected")} if reviews else None
        review_ready = all(record["caseId"] in review_cases for record in positive)
        if not gate["requireRecordedHumanDecisions"]:
            review_ready = True
        complete = len(selected) >= gate["minimumIndependentCases"] and all(record["status"] == "received" for record in selected)
        passed = complete and len(critical) <= gate["maximumCriticalErrors"] and schema_rate >= gate["minimumSchemaValidRate"] \
            and recall is not None and recall >= gate["minimumPositiveRecall"] \
            and abstention is not None and abstention >= gate["minimumNegativeAbstentionRate"] \
            and p95 <= gate["maximumP95LatencySeconds"] and review_ready \
            and (review_seconds is None or review_seconds <= gate["maximumHumanReviewSecondsPerProposal"])
        result[model] = {"cases": len(selected), "schemaValidRate": schema_rate,
                         "positiveRecall": recall, "negativeAbstentionRate": abstention,
                         "criticalErrors": critical, "p95LatencySeconds": p95,
                         "humanReviewSecondsPerProposal": review_seconds, "humanDecisionRates": decision_rates,
                         "decision": gate["modeIfPassed"] if passed else gate["modeIfFailed"]}
    return result


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("models", nargs="*", help="Exact Ollama model names; omit for a corpus dry run")
    parser.add_argument("--endpoint", default="http://127.0.0.1:11435/api/chat")
    parser.add_argument("--timeout", type=int, default=45)
    parser.add_argument("--num-predict", type=int, default=320)
    parser.add_argument("--output", type=Path, default=ROOT / "target/domain-relations-evaluation")
    parser.add_argument("--dry-run", action="store_true")
    parser.add_argument("--score-existing", action="store_true", help="Rescore saved raw records without querying models")
    parser.add_argument("--human-decisions", type=Path, help="JSON map of model names to timed review decisions")
    parser.add_argument("--case-id", action="append", help="Evaluate only one named case; repeat for a subset")
    args = parser.parse_args()
    corpus_bytes, gate_bytes, prompt_bytes, schema_bytes = [path.read_bytes() for path in (CORPUS, GATE, PROMPT, SCHEMA)]
    corpus, gate, prompt, schema = json.loads(corpus_bytes), json.loads(gate_bytes), yaml.safe_load(prompt_bytes), json.loads(schema_bytes)
    cases = corpus["cases"]
    selected_cases = [case for case in cases if not args.case_id or case["id"] in args.case_id]
    if args.case_id and len(selected_cases) != len(set(args.case_id)):
        raise ValueError("unknown or duplicate --case-id")
    fewshot = {json.dumps(example["input"], sort_keys=True) for example in prompt["fewShot"]}
    assert len(cases) == len({case["id"] for case in cases}) >= gate["minimumIndependentCases"]
    assert all(json.dumps(case["input"], sort_keys=True) not in fewshot for case in cases)
    assert corpus["promptId"] == gate["promptId"] == prompt["promptId"]
    for case in cases:
        assert isinstance(case["sourceRefs"], list) and case["sourceRefs"]
        for reference in case["sourceRefs"]:
            relative, line = reference.rsplit(":", 1)
            source = (ROOT.parent / relative).resolve()
            assert source.is_relative_to(ROOT.parent.resolve()) and source.is_file()
            assert 1 <= int(line) <= len(source.read_text().splitlines())
        assert output_relations({"entities": [], "relations": []}, case["input"]) == []
    digests = model_digests(args.endpoint, args.models) if args.models and not args.dry_run else {}
    manifest = {"corpusSha256": digest(corpus_bytes), "promptSha256": digest(prompt_bytes),
                "schemaSha256": digest(schema_bytes), "gateSha256": digest(gate_bytes),
                "timeoutSeconds": args.timeout, "maxOutputTokens": args.num_predict,
                "temperature": 0, "numGpu": 0, "models": args.models, "modelDigests": digests,
                "caseIds": [case["id"] for case in selected_cases]}
    args.output.mkdir(parents=True, exist_ok=True)
    (args.output / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n")
    if args.dry_run or not args.models:
        print(json.dumps(manifest, indent=2))
        return
    records = []
    for model in args.models:
        for case in selected_cases:
            filename = "".join(char if char.isalnum() or char in "._-" else "_" for char in model)
            record_path = args.output / f"{filename}__{case['id']}.json"
            if args.score_existing:
                record = json.loads(record_path.read_text())
                expected_hash = digest(json.dumps(case["input"], sort_keys=True).encode())
                if record.get("inputSha256") != expected_hash or record.get("model") != model or record.get("caseId") != case["id"]:
                    raise ValueError(f"saved response does not match corpus: {record_path}")
                record["modelDigest"] = digests[model]
                record["score"] = score(record, case, schema)
                records.append(record)
                record_path.write_text(json.dumps(record, indent=2) + "\n")
                continue
            payload = {"model": model, "stream": False, "format": "json", "keep_alive": 0,
                       "options": {"temperature": 0, "num_predict": args.num_predict, "num_gpu": 0},
                       "messages": messages(prompt, case["input"])}
            request = urllib.request.Request(args.endpoint, data=json.dumps(payload).encode(),
                                             headers={"content-type": "application/json"})
            record = {"model": model, "modelDigest": digests[model], "caseId": case["id"],
                      "inputSha256": digest(json.dumps(case["input"], sort_keys=True).encode())}
            started = time.monotonic()
            try:
                with urllib.request.urlopen(request, timeout=args.timeout) as response:
                    envelope = json.load(response)
                record.update(status="truncated" if envelope.get("done_reason") == "length" else "received",
                              response=envelope.get("message", {}).get("content"),
                              doneReason=envelope.get("done_reason"), evalCount=envelope.get("eval_count"),
                              totalDurationNs=envelope.get("total_duration"))
            except Exception as error:
                record.update(status="error", error=str(error), response=None)
            record["wallSeconds"] = round(time.monotonic() - started, 3)
            record["score"] = score(record, case, schema)
            records.append(record)
            record_path.write_text(json.dumps(record, indent=2) + "\n")
            print(f"{model} {case['id']}: {record['status']} {record['wallSeconds']}s", flush=True)
    for case in selected_cases:
        baseline = {"model": "deterministic-fallback", "modelDigest": None, "caseId": case["id"],
                    "status": "received", "response": '{"entities":[],"relations":[]}',
                    "wallSeconds": 0.0}
        baseline["score"] = score(baseline, case, schema)
        records.append(baseline)
        (args.output / f"deterministic-fallback__{case['id']}.json").write_text(
            json.dumps(baseline, indent=2) + "\n")
    reviews = json.loads(args.human_decisions.read_text()) if args.human_decisions else None
    (args.output / "summary.json").write_text(json.dumps(summarize(records, cases, gate, reviews), indent=2) + "\n")


if __name__ == "__main__":
    main()
