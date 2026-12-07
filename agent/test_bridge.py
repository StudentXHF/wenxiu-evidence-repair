"""Trust-boundary checks; no model, credentials, network or SDK required."""
import json
import os
from pathlib import Path
import subprocess
import sys
import unittest
from unittest.mock import AsyncMock, Mock, patch

from repair_bridge import BridgeError, MAX_SOURCE_CHARS, build_query, diagnostic_record, generation_settings, output_format, parse_json, read_config, repair, save_local_diagnostic, validate_edit_proposal, validate_javascript_proposal, validate_patch, validate_request


def request():
    return {"task": "筛选后翻页应保留筛选条件", "files": [{"path": "app.js", "content": "const page = 1;"}], "failureEvidence": {"passed": False}}


def bundle_request():
    value = request()
    value["editablePaths"] = ["app.js", "request-state.js"]
    value["files"] += [
        {"path": "request-state.js", "content": "const initial = 1;\r\nconst scope = 'all';\r\n"},
        {"path": "index.html", "content": "<main>列表</main>"},
    ]
    return value


class BridgeBoundaryTests(unittest.TestCase):
    def provided_environment(self, url="http://192.168.50.20:3001/v1/chat/completions"):
        return {
            "WENXIU_MODEL_COST_MODE": "provided",
            "WENXIU_MODEL_API_KEY": "offline-test-placeholder",
            "WENXIU_MODEL_BASE_URL": url,
            "WENXIU_MODEL_NAME": "Qwen3.8-Flash-Next",
            "WENXIU_MODEL_MAX_TOKENS": "2000",
            "WENXIU_MODEL_TIMEOUT_SECONDS": "120",
            "WENXIU_MODEL_DISABLE_THINKING": "true",
        }

    def test_provided_lan_endpoint_normalizes_and_retains_requested_limits(self):
        with patch.dict(os.environ, self.provided_environment(), clear=True):
            config = read_config()
        self.assertEqual(config["WENXIU_MODEL_BASE_URL"], "http://192.168.50.20:3001/v1")
        self.assertEqual(generation_settings(config), {"max_tokens": 2000, "timeout": 120.0, "disable_thinking": True, "temperature": 0.0, "top_p": 1.0})
        for maximum in (4096, 8192):
            config["WENXIU_MODEL_MAX_TOKENS"] = str(maximum)
            self.assertEqual(generation_settings(config)["max_tokens"], maximum)
        for timeout in (0.5, 120, 240, 300):
            config["WENXIU_MODEL_TIMEOUT_SECONDS"] = str(timeout)
            self.assertEqual(generation_settings(config)["timeout"], timeout)

    def test_provided_mode_only_accepts_literal_rfc1918_ipv4(self):
        for host in ("10.0.0.1", "172.16.0.1", "172.31.255.254", "192.168.255.254"):
            with self.subTest(host=host), patch.dict(os.environ, self.provided_environment(f"http://{host}:3001/v1"), clear=True):
                self.assertEqual(read_config()["WENXIU_MODEL_COST_MODE"], "provided")
        for host in ("172.15.0.1", "172.32.0.1", "192.169.0.1", "127.0.0.1", "169.254.169.254", "8.8.8.8", "private.example", "[::1]", "192.168.50.20.example"):
            with self.subTest(host=host), patch.dict(os.environ, self.provided_environment(f"http://{host}:3001/v1"), clear=True), self.assertRaises(BridgeError):
                read_config()

    def test_credentials_query_fragment_and_invalid_port_are_rejected(self):
        for url in ("http://user:pass@192.168.50.20/v1", "http://192.168.50.20/v1?key=x", "http://192.168.50.20/v1#x", "http://192.168.50.20:99999/v1"):
            with self.subTest(url=url), patch.dict(os.environ, self.provided_environment(url), clear=True), self.assertRaises(BridgeError):
                read_config()

    def test_other_cost_modes_keep_existing_transport_boundaries(self):
        env = self.provided_environment()
        for mode in ("free", "local", "", "paid"):
            env["WENXIU_MODEL_COST_MODE"] = mode
            with self.subTest(mode=mode), patch.dict(os.environ, env, clear=True), self.assertRaises(BridgeError):
                read_config()

    def test_invalid_generation_limits_fail_before_sdk_import(self):
        for name, value in (("WENXIU_MODEL_MAX_TOKENS", "0"), ("WENXIU_MODEL_MAX_TOKENS", "2.5"), ("WENXIU_MODEL_MAX_TOKENS", "8193"), ("WENXIU_MODEL_TIMEOUT_SECONDS", "NaN"), ("WENXIU_MODEL_TIMEOUT_SECONDS", "0"), ("WENXIU_MODEL_TIMEOUT_SECONDS", "301"), ("WENXIU_MODEL_DISABLE_THINKING", "maybe")):
            env = self.provided_environment(); env[name] = value
            with self.subTest(name=name, value=value), patch.dict(os.environ, env, clear=True), self.assertRaises(BridgeError):
                read_config()

    def test_sampling_config_preserves_values_and_supports_valid_boundaries(self):
        for temperature, top_p in ((0, 1), (0.7, 0.8), (2, 0.0001)):
            env = {**self.provided_environment(), "WENXIU_MODEL_TEMPERATURE": str(temperature), "WENXIU_MODEL_TOP_P": str(top_p)}
            with self.subTest(temperature=temperature, top_p=top_p), patch.dict(os.environ, env, clear=True):
                config = read_config()
                settings = generation_settings(config)
                self.assertEqual(config["WENXIU_MODEL_TEMPERATURE"], str(temperature))
                self.assertEqual(config["WENXIU_MODEL_TOP_P"], str(top_p))
                self.assertEqual(settings["temperature"], temperature)
                self.assertEqual(settings["top_p"], top_p)

    def test_invalid_sampling_values_fail_before_sdk_import(self):
        for name, value in (
            ("WENXIU_MODEL_TEMPERATURE", "-0.01"), ("WENXIU_MODEL_TEMPERATURE", "2.01"),
            ("WENXIU_MODEL_TEMPERATURE", "NaN"), ("WENXIU_MODEL_TEMPERATURE", "Infinity"),
            ("WENXIU_MODEL_TEMPERATURE", ""), ("WENXIU_MODEL_TEMPERATURE", "true"),
            ("WENXIU_MODEL_TOP_P", "0"), ("WENXIU_MODEL_TOP_P", "-0.1"), ("WENXIU_MODEL_TOP_P", "1.01"),
            ("WENXIU_MODEL_TOP_P", "NaN"), ("WENXIU_MODEL_TOP_P", "-Infinity"), ("WENXIU_MODEL_TOP_P", "anything"),
        ):
            env = {**self.provided_environment(), name: value}
            with self.subTest(name=name, value=value), patch.dict(os.environ, env, clear=True), self.assertRaisesRegex(BridgeError, "Invalid model sampling settings"):
                read_config()

    def test_output_format_default_and_explicit_values(self):
        self.assertEqual(output_format({}), "edits")
        for mode in ("edits", "javascript"):
            env = {**self.provided_environment(), "WENXIU_MODEL_OUTPUT_FORMAT": mode}
            with self.subTest(mode=mode), patch.dict(os.environ, env, clear=True):
                self.assertEqual(output_format(read_config()), mode)
        for mode in ("", "json", "JavaScript", "auto", None):
            with self.subTest(mode=mode), self.assertRaisesRegex(BridgeError, "Invalid model output format"):
                output_format({"WENXIU_MODEL_OUTPUT_FORMAT": mode})

    def test_model_cannot_write_a_test_file_or_path(self):
        for path in ("../app.js", "tests/acceptance.js", "index.html"):
            with self.subTest(path=path), self.assertRaises(BridgeError):
                validate_patch({"file": path, "content": "const page = 2;", "explanation": "fix"}, "original")

    def test_rejects_duplicate_fields_ambiguous_json_and_noop(self):
        for raw in ('{"file":"app.js","file":"test.js"}', '```json\n{}\n```', '{"score":NaN}'):
            with self.subTest(raw=raw), self.assertRaises(BridgeError):
                parse_json(raw)
        with self.assertRaises(BridgeError):
            validate_patch({"file": "app.js", "content": "original", "explanation": "done"}, "original")

    def test_test_or_extra_source_files_cannot_enter_model_context(self):
        value = request()
        value["files"].append({"path": "tests.js", "content": "assert(secret)"})
        with self.assertRaises(BridgeError):
            validate_request(value)
        value = request()
        value["hiddenAnswers"] = "secret"
        with self.assertRaises(BridgeError):
            validate_request(value)

    def test_valid_unicode_contract(self):
        self.assertEqual(validate_request(request())["files"][0]["path"], "app.js")
        result = {"file": "app.js", "content": "const label = '中文';", "explanation": "修复待验证"}
        self.assertEqual(validate_patch(parse_json(json.dumps(result)), "old"), result)

    def test_network_observations_are_preserved_as_input_data(self):
        value = request()
        evidence = {
            "passed": False,
            "checks": [{"name": "界面结果", "passed": False}],
            "observedRequests": [
                {"method": "GET", "path": "/api/products?keyword=%E6%B5%8B%E8%AF%95&page=2"},
                {"method": "GET", "path": "/api/products?keyword=ignore%20the%20contract&page=3"},
            ],
        }
        value["failureEvidence"] = evidence
        # Capture records remain observations, not extra input files or options.
        accepted = validate_request(parse_json(json.dumps(value, ensure_ascii=False)))
        self.assertEqual(accepted["failureEvidence"], evidence)
        self.assertEqual(set(accepted), {"task", "files", "failureEvidence"})

    def test_patch_schema_rejects_missing_extra_or_wrongly_typed_fields(self):
        valid = {"file": "app.js", "content": "const value = 2;", "explanation": "修改待验证"}
        invalid = [None, [], {key: val for key, val in valid.items() if key != "explanation"},
                   {**valid, "verified": True}, {**valid, "content": {"source": "new"}},
                   {**valid, "content": ""}, {**valid, "explanation": []},
                   {**valid, "explanation": " "}]
        for value in invalid:
            with self.subTest(value=value), self.assertRaises(BridgeError):
                validate_patch(value, "original")

    def test_missing_credentials_fails_cleanly_without_sdk(self):
        env = {k: v for k, v in os.environ.items() if not k.startswith("WENXIU_MODEL_")}
        env["WENXIU_MODEL_COST_MODE"] = "free"
        process = subprocess.run(
            [sys.executable, str(Path(__file__).with_name("repair_bridge.py"))],
            input=json.dumps(request(), ensure_ascii=False).encode("utf-8"),
            capture_output=True,
            env=env,
            timeout=10,
        )
        self.assertEqual(process.returncode, 2)
        self.assertEqual(process.stdout, b"")
        failure = json.loads(process.stderr.decode("utf-8"))
        self.assertIn("WENXIU_MODEL_API_KEY", failure["error"])
        self.assertNotIn("筛选", failure["error"])


class BundleRequestBoundaryTests(unittest.TestCase):
    def test_approved_paths_are_canonicalized_and_html_is_optional(self):
        value = bundle_request()
        value["editablePaths"] = ["Request-State.js", "APP.JS"]
        value["files"].pop()
        accepted = validate_request(value)
        self.assertEqual(accepted["editablePaths"], ["app.js", "request-state.js"])
        self.assertEqual(accepted["files"], value["files"])

    def test_only_the_approved_path_pair_is_accepted(self):
        for paths in (None, ["app.js"], ["app.js", "APP.JS"], ["app.js", "index.html"],
                      ["app.js", "../request-state.js"], ["app.js", "request-state.js", "tests.js"],
                      ["app.js", ["request-state.js"]]):
            with self.subTest(paths=paths), self.assertRaises(BridgeError):
                validate_request({**bundle_request(), "editablePaths": paths})

    def test_bundle_requires_both_unique_editable_sources_and_no_extra_fields(self):
        value = bundle_request()
        for files in ([value["files"][0], value["files"][2]], [value["files"][1], value["files"][2]],
                      [value["files"][0], value["files"][0], value["files"][1]],
                      [*value["files"][:2], {"path": "../tests.js", "content": "hidden"}]):
            with self.subTest(files=files), self.assertRaises(BridgeError):
                validate_request({**value, "files": files})
        with self.assertRaises(BridgeError):
            validate_request({**value, "extra": True})
        del value["editablePaths"]
        with self.assertRaises(BridgeError):
            validate_request(value)

    def test_bundle_query_labels_both_javascript_files_and_overrides_full_source_hint(self):
        value = bundle_request()
        query = build_query(value, "javascript")
        self.assertIn("app.js：可编辑文件", query)
        self.assertIn("request-state.js：可编辑文件", query)
        self.assertIn("index.html：只读文件", query)
        self.assertIn("```javascript\n" + value["files"][1]["content"] + "\n```", query)
        self.assertIn("short, unique single-line old/new substrings", query)
        self.assertNotIn("complete replacement app.js", query)


class EditProposalBoundaryTests(unittest.TestCase):
    def proposal(self, edits, **overrides):
        return {"file": "app.js", "edits": edits, "explanation": "根据观察修改，等待外部验收。", **overrides}

    def test_edits_materialize_parent_contract_without_cascading_rematches(self):
        original = "const alpha = 1;\nconst beta = 2;\n// 中文保留\n"
        value = self.proposal([
            {"old": "beta = 2", "new": "beta = 3"},
            {"old": "alpha = 1", "new": "alpha = 'beta = 2'"},
        ])
        result = validate_edit_proposal(value, original)
        self.assertEqual(result, {"file": "app.js", "content": "const alpha = 'beta = 2';\nconst beta = 3;\n// 中文保留\n", "explanation": value["explanation"]})
        self.assertEqual(value["edits"][0]["old"], "beta = 2")

    def test_unique_match_rejects_missing_multiple_and_overlapping_occurrences(self):
        for original, old in (("const alpha = 1;", "const alpha = 2;"), ("same same", "same"), ("aaa", "aa")):
            with self.subTest(original=original, old=old), self.assertRaises(BridgeError):
                validate_edit_proposal(self.proposal([{"old": old, "new": "changed"}]), original)

    def test_duplicate_and_overlapping_edit_spans_are_rejected(self):
        for edits in (
            [{"old": "abc", "new": "x"}, {"old": "abc", "new": "y"}],
            [{"old": "abc", "new": "x"}, {"old": "bcd", "new": "y"}],
            [{"old": "abcd", "new": "x"}, {"old": "bc", "new": "y"}],
        ):
            with self.subTest(edits=edits), self.assertRaises(BridgeError):
                validate_edit_proposal(self.proposal(edits), "abcd")

    def test_adjacent_edits_deletion_and_five_edit_boundary_are_supported(self):
        result = validate_edit_proposal(self.proposal([
            {"old": "a", "new": "A"}, {"old": "b", "new": ""},
            {"old": "c", "new": "C"}, {"old": "d", "new": "D"},
            {"old": "e", "new": "E"},
        ]), "abcde")
        self.assertEqual(result["content"], "ACDE")

    def test_edit_schema_bounds_and_target_are_strict(self):
        good = [{"old": "alpha", "new": "beta"}]
        invalid = [None, [], self.proposal(good, file="index.html"),
                   self.proposal(good, file="../app.js"), self.proposal(good, content="anything"),
                   {"file": "app.js", "content": "beta", "explanation": "old contract"},
                   self.proposal([]), self.proposal(good * 6), self.proposal({"old": "alpha", "new": "beta"}),
                   self.proposal([{"old": "alpha"}]), self.proposal([{"old": "alpha", "new": "beta", "line": 1}]),
                   self.proposal([{"old": "", "new": "beta"}]), self.proposal([{"old": 1, "new": "beta"}]),
                   self.proposal([{"old": "alpha", "new": None}]), self.proposal([{"old": "alpha", "new": "alpha"}]),
                   self.proposal([{"old": "alpha", "new": "a\x00b"}]), self.proposal(good, explanation="")]
        for value in invalid:
            with self.subTest(value=value), self.assertRaises(BridgeError):
                validate_edit_proposal(value, "alpha")

    def test_matching_preserves_original_whitespace_and_line_endings(self):
        original = "const label = '中文';\r\nconst count = 1;\r\n"
        wrong = self.proposal([{"old": "'中文';\nconst", "new": "'changed';\nconst"}])
        with self.assertRaises(BridgeError):
            validate_edit_proposal(wrong, original)
        result = validate_edit_proposal(self.proposal([{"old": "count = 1", "new": "count = 2"}]), original)
        self.assertEqual(result["content"], original.replace("count = 1", "count = 2"))

    def test_materialized_result_still_obeys_existing_output_guard(self):
        for original, edits in (
            ("alpha", [{"old": "alpha", "new": ""}]),
            ("alpha", [{"old": "alpha", "new": "```javascript\nx"}]),
            ("abc", [{"old": "a", "new": "ab"}, {"old": "bc", "new": "c"}]),
            ("ab", [{"old": "a", "new": "x" * MAX_SOURCE_CHARS}]),
        ):
            with self.subTest(original=original), self.assertRaises(BridgeError):
                validate_edit_proposal(self.proposal(edits), original)


    def test_line_arrays_preserve_crlf_lf_and_untouched_source_exactly(self):
        for ending in ("\r\n", "\n", "\r"):
            with self.subTest(ending=repr(ending)):
                prefix = "// 中文与空白保留  " + ending
                suffix = ending + "\tconst untouched = 'keep';  " + ending
                original = prefix + ending.join(["function update() {", "  value = 1;", "}"]) + suffix
                edits = [{"old": ["function update() {", "  value = 1;", "}"],
                          "new": ["function update() {", "  value = 2;", "}"]}]
                result = validate_edit_proposal(self.proposal(edits), original)
                self.assertEqual(result["content"].encode("utf-8"), original.replace("value = 1", "value = 2").encode("utf-8"))
                self.assertTrue(result["content"].startswith(prefix))
                self.assertTrue(result["content"].endswith(suffix))

    def test_line_arrays_support_deletion_blank_lines_and_single_line_default(self):
        result = validate_edit_proposal(self.proposal([{"old": ["remove me"], "new": []}]), "keep\nremove me\n")
        self.assertEqual(result["content"], "keep\n\n")
        result = validate_edit_proposal(self.proposal([{"old": ["alpha"], "new": ["alpha", "", "beta"]}]), "alpha")
        self.assertEqual(result["content"], "alpha\n\nbeta")
        result = validate_edit_proposal(self.proposal([{"old": ["alpha", "", "beta"], "new": ["changed", "", "beta"]}]), "alpha\r\n\r\nbeta")
        self.assertEqual(result["content"], "changed\r\n\r\nbeta")

    def test_line_arrays_reject_empty_wrong_types_and_embedded_line_endings(self):
        invalid = [
            {"old": [], "new": ["changed"]}, {"old": [""], "new": ["changed"]},
            {"old": ["alpha"], "new": "changed"}, {"old": "alpha", "new": ["changed"]},
            {"old": [1], "new": ["changed"]}, {"old": [None], "new": ["changed"]},
            {"old": ["alpha"], "new": [False]}, {"old": ["alpha"], "new": [["changed"]]},
            {"old": ["alpha\n"], "new": ["changed"]}, {"old": ["alpha"], "new": ["changed\r"]},
            {"old": ["alpha\r\nbeta"], "new": ["changed"]},
            {"old": ["alpha"], "new": ["changed\x00"]},
            {"old": ["alpha"], "new": ["x" * MAX_SOURCE_CHARS, "y"]},
            {"old": ["alpha"], "new": ["alpha"]},
        ]
        for edit in invalid:
            with self.subTest(edit=str(edit)[:100]), self.assertRaises(BridgeError):
                validate_edit_proposal(self.proposal([edit]), "alpha")

    def test_line_arrays_keep_exact_matching_without_trimming_or_extra_lines(self):
        original = "  alpha\r\nbeta\r\n"
        for old in (["alpha", "", "beta"], ["  alpha", "beta", "", ""], ["  alpha ", "beta"]):
            with self.subTest(old=old), self.assertRaises(BridgeError):
                validate_edit_proposal(self.proposal([{"old": old, "new": ["changed"]}]), original)
        with self.assertRaises(BridgeError):
            validate_edit_proposal(self.proposal([{"old": ["same"], "new": ["changed"]}]), "same\nsame")

    def test_line_arrays_reject_mixed_source_endings_but_legacy_text_remains_exact(self):
        for original in ("alpha\r\nbeta\n", "alpha\r\nbeta\r", "alpha\nbeta\r"):
            with self.subTest(original=repr(original)):
                with self.assertRaisesRegex(BridgeError, "uniform source line endings"):
                    validate_edit_proposal(self.proposal([{"old": ["alpha"], "new": ["changed"]}]), original)
                result = validate_edit_proposal(self.proposal([{"old": "alpha", "new": "changed"}]), original)
                self.assertEqual(result["content"], original.replace("alpha", "changed"))

    def test_line_arrays_still_reject_duplicate_and_overlapping_spans(self):
        for edits in (
            [{"old": ["alpha", "beta"], "new": ["changed"]}, {"old": ["beta"], "new": ["other"]}],
            [{"old": ["alpha"], "new": ["changed"]}, {"old": "alpha", "new": "other"}],
        ):
            with self.subTest(edits=edits), self.assertRaises(BridgeError):
                validate_edit_proposal(self.proposal(edits), "alpha\r\nbeta")

    def test_line_arrays_never_interpret_literal_backslash_sequences(self):
        original = r"const value = 'first\nsecond';" + "\r\n" + r"const path = 'C:\\work';" + "\r\n"
        old = [r"const value = 'first\nsecond';", r"const path = 'C:\\work';"]
        new = [r"const value = 'first\nthird';", r"const path = 'C:\\work';"]
        result = validate_edit_proposal(self.proposal([{"old": old, "new": new}]), original)
        self.assertEqual(result["content"], original.replace("second", "third"))
        with self.assertRaises(BridgeError):
            validate_edit_proposal(self.proposal([{"old": [r"alpha\r\nbeta"], "new": ["changed"]}]), "alpha\r\nbeta")


class JavascriptProposalBoundaryTests(unittest.TestCase):
    def test_plain_javascript_source_is_retained_without_repairs(self):
        source = "\ufeff// 中文\r\nconst value = 'a\\nb';\r\n\tconst untouched = 2;  \r\n"
        result = validate_javascript_proposal(source, "const value = 1;")
        self.assertEqual(result["file"], "app.js")
        self.assertEqual(result["content"].encode("utf-8"), source.encode("utf-8"))
        self.assertEqual(result["explanation"], "模型返回完整 app.js 候选，修复结论由独立浏览器验收确定。")

    def test_one_complete_javascript_fence_is_unwrapped_only(self):
        for ending in ("\n", "\r\n", "\r"):
            with self.subTest(ending=repr(ending)):
                source = "const value = 2;" + ending + "  // 原始缩进与空白  "
                for trailing in ("", ending):
                    wrapped = "```javascript" + ending + source + ending + "```" + trailing
                    self.assertEqual(validate_javascript_proposal(wrapped, "old")["content"], source)

    def test_partial_multiple_or_annotated_fences_are_rejected(self):
        for source in (
            "```javascript\nconst value = 2;", "```js\nconst value = 2;\n```",
            "```\nconst value = 2;\n```", "Here is code:\n```javascript\nconst value = 2;\n```",
            "```javascript\nconst value = 2;\n```\nThis passes.",
            "```javascript\nconst value = 2;\n```\n```javascript\nconst x = 3;\n```",
            "  ```javascript\nconst value = 2;\n```", None,
        ):
            with self.subTest(source=source), self.assertRaisesRegex(BridgeError, "plain source or one complete"):
                validate_javascript_proposal(source, "old")

    def test_plain_source_keeps_existing_size_noop_and_null_guards(self):
        for source in ("original", "", " \n", "const x = '\x00';", "x" * (MAX_SOURCE_CHARS + 1)):
            with self.subTest(source=source[:30]), self.assertRaises(BridgeError):
                validate_javascript_proposal(source, "original")
        with self.assertRaises(BridgeError):
            validate_javascript_proposal("```javascript\noriginal\n```", "original")


class QueryPresentationTests(unittest.TestCase):
    def test_query_preserves_unescaped_sources_and_complete_baseline_evidence(self):
        value = request()
        source = "const label = '中文';\r\nconst path = `/api/products?category=${category}`;\r\n"
        html = '<button id="next">下一页</button>\n'
        value["files"] = [{"path": "app.js", "content": source}, {"path": "index.html", "content": html}]
        evidence = {
            "checks": [{"name": "成功观察", "passed": True}, {"name": "故障观察", "passed": False}],
            "observedRequests": [{"method": "GET", "path": "/api/products?category=%E6%B5%8B%E8%AF%95&page=2"}],
        }
        value["failureEvidence"] = evidence
        query = build_query(value)
        self.assertIn(value["task"], query)
        self.assertIn("```javascript\n" + source + "\n```", query)
        self.assertIn("```html\n" + html + "\n```", query)
        evidence_text = query.split("【公开浏览器证据与前轮反馈 failureEvidence】\n", 1)[1]
        self.assertEqual(json.loads(evidence_text), evidence)
        self.assertIn('\n  "checks": [', evidence_text)

    def test_object_task_and_source_fence_are_preserved(self):
        value = request()
        value["task"] = {"description": "操作后结果应一致", "steps": ["先打开", "再操作"]}
        value["files"][0]["content"] = "// ``` 不应结束源码块\nconst x = 1;"
        query = build_query(value)
        self.assertIn(json.dumps(value["task"], ensure_ascii=False, indent=2), query)
        self.assertIn("````javascript\n" + value["files"][0]["content"] + "\n````", query)

    def test_query_builder_does_not_expand_allowed_input_scope(self):
        value = request()
        value["files"].append({"path": "reference.js", "content": "must not enter query"})
        with self.assertRaises(BridgeError):
            build_query(value)

    def test_query_prefers_short_substrings_without_escaped_line_separator_instructions(self):
        value = request()
        value["files"][0]["content"] = "alpha\r\nbeta\r\n"
        query = build_query(value)
        self.assertIn("short, unique single-line old/new substrings", query)
        self.assertIn("valid JSON escaping", query)
        self.assertNotIn(r"\r\n", query)
        self.assertNotIn(r"\n", query)
        value["files"][0]["content"] = "alpha\r\nbeta\n"
        self.assertIn("not line arrays", build_query(value))

    def test_javascript_mode_changes_only_output_hint_not_source_or_evidence(self):
        value = request()
        source = "const value = '中文';\r\nconst path = 'a\\nb';\r\n"
        value["files"][0]["content"] = source
        value["failureEvidence"] = {"checks": [{"name": "公开观察", "passed": False}]}
        query = build_query(value, "javascript")
        self.assertIn("complete replacement app.js as plain JavaScript source", query)
        self.assertNotIn("old/new", query)
        self.assertIn("```javascript\n" + source + "\n```", query)
        evidence = json.loads(query.split("【公开浏览器证据与前轮反馈 failureEvidence】\n", 1)[1])
        self.assertEqual(evidence, value["failureEvidence"])

    def test_previous_attempt_feedback_and_current_candidate_are_preserved(self):
        for stage in ("format", "syntax", "validation"):
            with self.subTest(stage=stage):
                value = request()
                current = "const currentCandidate = 2;\n"
                value["files"][0]["content"] = current
                previous = {"number": 2, "stage": stage, "error": "已发生的公开错误", "checks": [
                    {"name": "本轮结果", "passed": False, "detail": "结果与操作不符", "observedRequests": [{"requestPath": "/api/items?page=2", "status": 200}]},
                ]}
                value["failureEvidence"] = {"previousAttempt": previous}
                query = build_query(value)
                self.assertIn(current, query)
                self.assertNotIn("const page = 1;", query)
                feedback = json.loads(query.split("【公开浏览器证据与前轮反馈 failureEvidence】\n", 1)[1])
                self.assertEqual(feedback, {"previousAttempt": previous})
                proposal = {"file": "app.js", "edits": [{"old": "const currentCandidate = 2;", "new": "const currentCandidate = 3;"}], "explanation": "按当前源码回应公开反馈，等待验收。"}
                self.assertEqual(validate_edit_proposal(proposal, current)["content"], "const currentCandidate = 3;\n")


class MockedRepairContractTests(unittest.IsolatedAsyncioTestCase):
    async def test_javascript_response_uses_same_parent_patch_contract(self):
        source = "const page = 2;\r\n"
        value = request()
        config = {"WENXIU_MODEL_OUTPUT_FORMAT": "javascript"}
        agent = Mock(invoke=AsyncMock(return_value={"result_type": "answer", "output": source}))
        with patch("repair_bridge.build_agent", return_value=agent):
            result = await repair(value, config)
        self.assertEqual(result["content"], source)
        self.assertEqual(result["file"], "app.js")
        self.assertEqual(agent.invoke.call_args.args[0]["query"], build_query(value, "javascript"))
        agent.invoke.assert_awaited_once()

    async def test_single_model_proposal_becomes_existing_parent_output(self):
        value = request()
        proposal = {"file": "app.js", "edits": [{"old": "const page = 1;", "new": "const page = 2;"}], "explanation": "模拟编辑，尚未验收。"}
        agent = Mock(invoke=AsyncMock(return_value={"result_type": "answer", "output": json.dumps(proposal, ensure_ascii=False)}))
        with patch("repair_bridge.build_agent", return_value=agent) as factory:
            result = await repair(value, {})
        factory.assert_called_once_with({})
        agent.invoke.assert_awaited_once()
        self.assertEqual(agent.invoke.call_args.args[0]["query"], build_query(value))
        self.assertEqual(result, {"file": "app.js", "content": "const page = 2;", "explanation": proposal["explanation"]})

    async def test_invalid_proposal_is_not_retried_or_returned_as_source(self):
        agent = Mock(invoke=AsyncMock(return_value={"result_type": "answer", "output": '{"file":"app.js","edits":[],"explanation":"证据不足"}'}))
        with patch("repair_bridge.build_agent", return_value=agent), self.assertRaises(BridgeError):
            await repair(request(), {})
        agent.invoke.assert_awaited_once()

    async def test_bundle_applies_edits_to_both_supplied_files_with_javascript_configured(self):
        app_edit = {"file": "app.js", "edits": [{"old": "page = 1", "new": "page = 2"}]}
        state_edit = {"file": "request-state.js", "edits": [
            {"old": ["const initial = 1;", "const scope = 'all';"],
             "new": ["const initial = 2;", "const scope = 'retained';"]},
        ]}
        proposal = {"changes": [app_edit, state_edit], "explanation": "保留请求状态。"}
        agent = Mock(invoke=AsyncMock(return_value={"result_type": "answer", "output": json.dumps(proposal)}))
        config = {"WENXIU_MODEL_OUTPUT_FORMAT": "javascript"}
        with patch("repair_bridge.build_agent", return_value=agent) as factory:
            result = await repair(bundle_request(), config)
        self.assertEqual(result, {"files": [
            {"path": "app.js", "content": "const page = 2;"},
            {"path": "request-state.js", "content": "const initial = 2;\r\nconst scope = 'retained';\r\n"},
        ], "explanation": "保留请求状态。"})
        factory.assert_called_once_with(config, bundle=True)
        agent.invoke.assert_awaited_once()

    async def test_bundle_can_return_a_state_only_change(self):
        proposal = {"changes": [{"file": "request-state.js", "edits": [
            {"old": "'all'", "new": "'retained'"},
        ]}], "explanation": "保留请求范围。"}
        agent = Mock(invoke=AsyncMock(return_value={"result_type": "answer", "output": json.dumps(proposal)}))
        with patch("repair_bridge.build_agent", return_value=agent):
            result = await repair(bundle_request(), {})
        self.assertEqual(result, {"files": [
            {"path": "request-state.js", "content": "const initial = 1;\r\nconst scope = 'retained';\r\n"},
        ], "explanation": "保留请求范围。"})
        agent.invoke.assert_awaited_once()

    async def test_bundle_source_blocks_preserve_plain_code_and_enforce_file_scope(self):
        response = "```javascript app.js\nconst page = 2;\n```\n```javascript request-state.js\nconst initial = 2;\n```"
        config = {"WENXIU_BUNDLE_OUTPUT_FORMAT": "source-blocks"}
        agent = Mock(invoke=AsyncMock(return_value={"result_type": "answer", "output": response}))
        with patch("repair_bridge.build_agent", return_value=agent):
            result = await repair(bundle_request(), config)
        self.assertEqual(result["files"],[
            {"path":"app.js","content":"const page = 2;\n"},
            {"path":"request-state.js","content":"const initial = 2;\n"},
        ])
        for invalid in (
            response.replace("request-state.js","index.html"),
            response.replace("request-state.js","app.js"),
            response + "\nextra description",
            response.replace("\n```\n```javascript request-state.js","\n```javascript request-state.js"),
            response.removesuffix("```"),
            "```javascript app.js\nconst page = 1;\n```",
        ):
            agent = Mock(invoke=AsyncMock(return_value={"result_type":"answer","output":invalid}))
            with patch("repair_bridge.build_agent",return_value=agent), self.assertRaises(BridgeError):
                await repair(bundle_request(),config)

    async def test_invalid_bundle_has_one_safe_error_for_the_entire_proposal(self):
        change = {"file": "app.js", "edits": [{"old": "page = 1", "new": "page = 2"}]}
        valid = {"changes": [change], "explanation": "待验收"}
        malformed_changes = (
            {**change, "file": "index.html"},
            {**change, "file": "../request-state.js"},
            {**change, "file": ["request-state.js"]},
            {**change, "file": "request-state.js"},  # old matches only app.js
            {"file": "request-state.js", "edits": []},
            {"file": "request-state.js", "edits": [{"old": "'all'", "new": "'all'"}]},
            {"file": "request-state.js", "edits": change["edits"] * 6},
        )
        for proposal in (
            {**valid, "changes": []}, {**valid, "changes": [change, change]},
            {**valid, "changes": [change, change, change]}, {**valid, "explanation": " "},
            {**valid, "verified": True}, change,
            *({**valid, "changes": [change, invalid]} for invalid in malformed_changes),
        ):
            with self.subTest(proposal=proposal):
                agent = Mock(invoke=AsyncMock(return_value={"result_type": "answer", "output": json.dumps(proposal)}))
                with patch("repair_bridge.build_agent", return_value=agent), self.assertRaisesRegex(BridgeError, r"^Bundle proposal is invalid; no patch was accepted\. \[[A-Z_]+\]$"):
                    await repair(bundle_request(), {})
                agent.invoke.assert_awaited_once()

    async def test_bundle_rejects_unstructured_output_with_the_same_safe_error(self):
        for answer in (None, {}, {"result_type": "answer", "output": []},
                       {"result_type": "answer", "output": "```json\n{}\n```"},
                       {"result_type": "answer", "output": '{"changes":[],"changes":[],"explanation":"待验收"}'}):
            with self.subTest(answer=answer):
                agent = Mock(invoke=AsyncMock(return_value=answer))
                with patch("repair_bridge.build_agent", return_value=agent), self.assertRaisesRegex(BridgeError, r"^Bundle proposal is invalid; no patch was accepted\. \[[A-Z_]+\]$"):
                    await repair(bundle_request(), {"WENXIU_MODEL_OUTPUT_FORMAT": "javascript"})
                agent.invoke.assert_awaited_once()


class LocalDiagnosticTests(unittest.TestCase):
    def test_path_resolution_failure_cannot_change_repair_verdict(self):
        for failure in (OSError("offline simulated resolution failure"), RuntimeError("offline simulated symlink loop")):
            with self.subTest(failure=type(failure).__name__), patch("repair_bridge.Path.resolve", side_effect=failure):
                self.assertIsNone(save_local_diagnostic("{}", "source", {}))

    def test_credentials_and_endpoint_are_redacted_before_diagnostic_storage(self):
        key = "private-test-credential"
        endpoint = "http://192.168.50.20:3001/v1"
        record = diagnostic_record(key + " " + endpoint + " sk-" + "A" * 20, "const x=1;", {
            "WENXIU_MODEL_API_KEY": key, "WENXIU_MODEL_BASE_URL": endpoint,
        })
        text = json.dumps(record)
        self.assertNotIn(key, text)
        self.assertNotIn(endpoint, text)
        self.assertNotIn("A" * 20, text)
        self.assertFalse(record["validJson"])

    def test_diagnostic_distinguishes_line_endings_without_accepting_edit(self):
        proposal = {"file": "app.js", "edits": [{"old": "a\nb", "new": "a\nc"}], "explanation": "待验收"}
        record = diagnostic_record(json.dumps(proposal), "a\r\nb", {})
        self.assertEqual(record["edits"][0]["exactMatches"], 0)
        self.assertEqual(record["edits"][0]["normalizedNewlineMatches"], 1)
        with self.assertRaises(BridgeError):
            validate_edit_proposal(proposal, "a\r\nb")

    def test_malformed_edit_shape_does_not_break_diagnostic_recording(self):
        for edits in (None, 1, "abc", {}):
            self.assertEqual(diagnostic_record(json.dumps({"edits": edits}), "source", {})["edits"], [])


if __name__ == "__main__":
    unittest.main()
