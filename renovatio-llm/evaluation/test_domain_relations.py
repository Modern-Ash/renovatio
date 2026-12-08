import importlib.util
import json
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
module_spec = importlib.util.spec_from_file_location(
    "evaluate_domain_relations", ROOT / "scripts/evaluate_domain_relations.py")
evaluator = importlib.util.module_from_spec(module_spec)
module_spec.loader.exec_module(evaluator)


class DomainRelationGateTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.corpus = json.loads(evaluator.CORPUS.read_text())
        cls.gate = json.loads(evaluator.GATE.read_text())
        cls.schema = json.loads(evaluator.SCHEMA.read_text())
        cls.case = cls.corpus["cases"][0]
        cls.correct = {
            "entities": [
                {"name": "CARD-XREF", "sourceFacts": ["XREF-FILE"], "fields": ["XREF-CARD-NUM", "XREF-ACCT-ID"]},
                {"name": "ACCOUNT", "sourceFacts": ["ACCOUNT-FILE"], "fields": ["FD-ACCT-ID", "ACCT-ID"]},
            ],
            "relations": [{"fromEntity": "CARD-XREF", "toEntity": "ACCOUNT",
                           "evidenceField": "XREF-ACCT-ID", "cardinality": "MANY_TO_ONE",
                           "confidence": .9, "rationale": "MOVE chain to declared account key"}],
        }

    def test_direction_and_evidence_are_critical_errors(self):
        good = evaluator.score({"response": json.dumps(self.correct)}, self.case, self.schema)
        self.assertTrue(good["correct"])
        reversed_output = json.loads(json.dumps(self.correct))
        reversed_output["relations"][0].update(fromEntity="ACCOUNT", toEntity="CARD-XREF",
                                                 evidenceField="ACCT-ID")
        wrong = evaluator.score({"response": json.dumps(reversed_output)}, self.case, self.schema)
        self.assertFalse(wrong["contractValid"])
        self.assertTrue(wrong["criticalErrors"])
        invented = json.loads(json.dumps(self.correct))
        invented["relations"][0]["evidenceField"] = "INVENTED-ID"
        invalid = evaluator.score({"response": json.dumps(invented)}, self.case, self.schema)
        self.assertTrue(invalid["criticalErrors"])

    def test_shared_target_key_requires_abstention(self):
        case = next(case for case in self.corpus["cases"] if case["id"] == "ambiguous-shared-key")
        candidate = {"entities": [
            {"name": "SOURCE", "sourceFacts": ["SOURCE-FILE"], "fields": ["LINK-ID"]},
            {"name": "TARGET", "sourceFacts": ["TARGET-A"], "fields": ["MATCH-KEY"]}],
            "relations": [{"fromEntity": "SOURCE", "toEntity": "TARGET", "evidenceField": "LINK-ID",
                           "confidence": .8, "rationale": "ambiguous key"}]}
        result = evaluator.score({"response": json.dumps(candidate)}, case, self.schema)
        self.assertFalse(result["contractValid"])
        self.assertIn("multiple files", result["criticalErrors"][0])

    def test_timeout_truncation_and_no_human_decisions_hold_gate(self):
        records = []
        for case in self.corpus["cases"]:
            output = self.correct if case["id"] == self.case["id"] else {"entities": [], "relations": []}
            record = {"model": "fixture", "caseId": case["id"], "status": "received",
                      "wallSeconds": 1, "score": evaluator.score({"response": json.dumps(output)}, case, self.schema)}
            records.append(record)
        self.assertEqual("disabled", evaluator.summarize(records, self.corpus["cases"], self.gate)["fixture"]["decision"])
        records[0]["status"] = "truncated"
        self.assertEqual("disabled", evaluator.summarize(records, self.corpus["cases"], self.gate)["fixture"]["decision"])
        records[0]["status"] = "error"
        records[0]["score"] = evaluator.score({"response": None, "error": "timeout"}, self.case, self.schema)
        self.assertEqual("disabled", evaluator.summarize(records, self.corpus["cases"], self.gate)["fixture"]["decision"])

    def test_shadow_gate_requires_complete_quality_and_timed_human_reviews(self):
        records = [{"model": "fixture", "caseId": case["id"], "status": "received", "wallSeconds": 2,
                    "score": {"schemaValid": True, "correct": True, "criticalErrors": []}}
                   for case in self.corpus["cases"]]
        positive = [case["id"] for case in self.corpus["cases"] if case["expectedRelations"]]
        reviews = {"fixture": [{"caseId": case_id, "decision": "accepted", "reviewSeconds": 15}
                               for case_id in positive]}
        self.assertEqual("shadow", evaluator.summarize(records, self.corpus["cases"], self.gate, reviews)["fixture"]["decision"])
        records[0]["score"]["criticalErrors"] = ["reversed relation"]
        self.assertEqual("disabled", evaluator.summarize(records, self.corpus["cases"], self.gate, reviews)["fixture"]["decision"])


if __name__ == "__main__":
    unittest.main()
