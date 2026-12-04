"""Real installed-SDK host tool invocation, without a model or network."""
import asyncio
import importlib.util
import json
from pathlib import Path
import unittest

path = Path(__file__).resolve().parents[1] / 'ecosystem' / 'evidence-gate' / 'openjiuwen_tool.py'
spec = importlib.util.spec_from_file_location('wenxiu_evidence_tool', path)
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


class EvidenceToolTest(unittest.TestCase):
    def evaluate(self, value):
        return json.loads(asyncio.run(module.evaluate_repair_acceptance.invoke({'evidence_json': json.dumps(value)})))

    def good(self):
        def phase(source):
            return {'passed': True, 'oracleSource': source, 'oracleSha256': ('a' if source == 'frozen' else 'b') * 64,
                    'checks': [{'name': '分页', 'passed': True, 'kind': 'pass'}]}
        return {'requiredChecks': ['分页'], 'publicResult': phase('frozen'), 'heldoutResult': phase('provided'),
                'integrity': {'protectedFilesUnchanged': True, 'protectedFileCount': 1}}

    def test_sdk_tool_accepts_complete_evidence(self):
        self.assertTrue(self.evaluate(self.good())['passed'])

    def test_sdk_tool_refuses_reused_data_and_forged_aggregate(self):
        value = self.good()
        value['heldoutResult']['oracleSource'] = 'frozen'
        self.assertFalse(self.evaluate(value)['passed'])
        value = self.good()
        value['heldoutResult']['checks'][0]['passed'] = False
        self.assertFalse(self.evaluate(value)['passed'])

    def test_cli_rejects_null_and_missing_evidence(self):
        self.assertFalse(self.evaluate(None)['passed'])
        self.assertFalse(self.evaluate({})['passed'])


if __name__ == '__main__':
    unittest.main()
