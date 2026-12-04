"""Package reviewed source and portable evidence without local runtime data."""
from pathlib import Path
import hashlib
import html
import json
import os
import re
import stat
import zipfile

ROOT = Path(__file__).resolve().parents[1]
DEST = ROOT.parent / "交付材料"
FOLDERS = ("src", "public", "fixtures", "verification", "reference", "agent", "docs", "scripts", "tests")
EXTENSIONS = {".mjs", ".js", ".css", ".html", ".json", ".py", ".txt", ".md", ".ps1"}
TOP_FILES = ("README.md", "package.json", "package-lock.json", ".gitignore", "start.ps1", "restart.ps1", "run-server.ps1", "configure-model.ps1")
EXCLUDED = {"__pycache__", ".local", ".venv", ".git", "logs", "runs", "node_modules", "cache", "profiles", "browser", "browser-data", "browser-profile", "browser-profiles", "sessions"}
SENSITIVE_NAME = re.compile(r"(?:^|[-_.])(?:secrets?|credentials?|tokens?|cookies|storage[-_]?state)(?:[-_.]|$)", re.I)
RUN_ID = re.compile(r"^[a-z0-9][a-z0-9-]{0,100}$")
CREDENTIAL = re.compile(r"\bsk-[A-Za-z0-9_-]{16,}|\bBearer\s+[A-Za-z0-9._~+/=-]{12,}|\bAKIA[A-Z0-9]{16}\b|\bgh[pousr]_[A-Za-z0-9]{30,}|-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----", re.I)
# These exact fixtures exercise redaction and are not usable credentials.
SYNTHETIC_FIXTURES = {
    "tests/http-body.test.mjs": {"sk-" + "test-must-never-be-echoed"},
    "tests/provider.test.mjs": {"sk-" + "test-must-never-be-echoed"},
    "tests/report.test.mjs": {"Bearer " + "never-export-this-token", "sk-" + "secret_123456789012345"},
}


def safe_path(file):
    """Reject symlinks/junctions before traversing selected project paths."""
    try:
        relative = file.relative_to(ROOT)
        current = ROOT
        for part in relative.parts:
            current /= part
            info = current.lstat()
            if stat.S_ISLNK(info.st_mode) or getattr(info, "st_file_attributes", 0) & getattr(stat, "FILE_ATTRIBUTE_REPARSE_POINT", 0x400):
                return False
        return file.resolve().is_relative_to(ROOT)
    except (OSError, ValueError):
        return False


def excluded(part):
    return part.casefold() in EXCLUDED or part.startswith(".") or SENSITIVE_NAME.search(part) is not None


def credential_check(data, name):
    text = data.decode("utf-8-sig")
    allowed = SYNTHETIC_FIXTURES.get(name, set())
    if any(match.group() not in allowed for match in CREDENTIAL.finditer(text)):
        raise ValueError(f"Credential-like literal requires review; not packaged: {name}")


def source_payloads():
    selected = [ROOT / name for name in TOP_FILES if (ROOT / name).is_file()]
    for folder in FOLDERS:
        base = ROOT / folder
        if not base.is_dir() or not safe_path(base):
            continue
        for directory, subdirs, files in os.walk(base, followlinks=False):
            parent = Path(directory)
            subdirs[:] = [name for name in subdirs if not excluded(name) and safe_path(parent / name)]
            for name in files:
                file = parent / name
                if not excluded(name) and file.suffix.casefold() in EXTENSIONS and safe_path(file) and file.is_file():
                    selected.append(file)
    result = {}
    for file in sorted(set(selected)):
        name = file.relative_to(ROOT).as_posix()
        if not safe_path(file):
            raise ValueError(f"Source path is not a regular project file: {name}")
        data = file.read_bytes()
        credential_check(data, name)
        result[name] = data
    required = {"package.json", "README.md", "agent/requirements.txt", "agent/repair_bridge.py", "src/server.mjs"}
    if not required.issubset(result) or not any(name.startswith("tests/") and name.endswith(".test.mjs") for name in result):
        raise ValueError("Source delivery is missing runtime requirements or tests.")
    return result


def complete_phase(value):
    return isinstance(value, dict) and value.get("passed") is True and isinstance(value.get("checks"), list) and bool(value["checks"]) and all(isinstance(check, dict) and check.get("passed") is True for check in value["checks"])


def complete_acceptance(value):
    return value.get("status") == "passed" and complete_phase(value.get("validation")) and complete_phase(value.get("heldout")) and isinstance(value.get("integrity"), dict) and value["integrity"].get("protectedFilesUnchanged") is True


def checked_report(record, directory):
    payloads = {}
    for extension in ("json", "html"):
        file = directory / f"report.{extension}"
        if not safe_path(file) or not file.is_file():
            raise ValueError(f"Portable report missing or unsafe: {record['id']}")
        payloads[extension] = file.read_bytes()
        credential_check(payloads[extension], f"report/{record['id']}.{extension}")
    report = json.loads(payloads["json"].decode("utf-8"))
    if not isinstance(report, dict) or any(report.get(key) != record.get(key) for key in ("id", "caseId", "mode", "status")):
        raise ValueError(f"Portable report does not match run metadata: {record['id']}")
    accepted = complete_acceptance(record)
    model_accepted = record["mode"] == "model" and accepted
    rejected = record["mode"] == "negative-control" and record.get("expectedRejection") is True
    if complete_acceptance(report) != accepted or report.get("completeAcceptance") is not accepted or report.get("modelRepairAccepted") is not model_accepted or report.get("expectedRejection") is not rejected:
        raise ValueError(f"Portable report verdict is inconsistent: {record['id']}")
    if record["mode"] == "model":
        label = "模型候选通过本次独立验收" if model_accepted else "模型候选尚未通过完整验收"
    elif record["mode"] == "reference":
        label = "人工参考补丁通过本次验收" if accepted else "人工参考补丁尚未通过完整验收"
    else:
        label = "反例已被验收拒绝" if rejected else "反例验证尚未达到预期拒绝条件"
    heading = re.search(r'<div class="verdict [^"]+"><strong>(.*?)</strong>', payloads["html"].decode("utf-8"), re.S)
    if report.get("resultLabel") != label or not heading or html.unescape(heading.group(1)) != label:
        raise ValueError(f"Portable HTML/JSON verdict is stale or inconsistent: {record['id']}")
    return payloads, accepted, model_accepted, label


def selected_records():
    records, warnings = [], []
    for file in (ROOT / "runs").glob("*/result.json"):
        if not safe_path(file):
            continue
        try:
            record = json.loads(file.read_text(encoding="utf-8"))
            if not isinstance(record, dict) or record.get("id") != file.parent.name or not RUN_ID.fullmatch(file.parent.name):
                continue
            if not record.get("finishedAt") or record.get("status") not in {"passed", "failed", "blocked"}:
                continue
            if record.get("mode") not in {"reference", "model", "negative-control"} or not isinstance(record.get("caseId"), str) or not isinstance(record.get("startedAt"), str):
                continue
            if not all((file.parent / f"report.{extension}").is_file() for extension in ("html", "json")):
                warnings.append({"id": record["id"], "mode": record["mode"], "status": record["status"], "reason": "完整便携报告尚未生成，未复制报告；此记录不作为成功证据。"})
                continue
            records.append((record, file.parent))
        except (ValueError, OSError):
            continue
    # Keep every completed portable report, including earlier references and
    # failures. This also makes the exported folder and manifest agree across
    # repeated builds without deleting historical evidence.
    return sorted(records, key=lambda entry: entry[0]["startedAt"]), warnings


def write_atomic(target, content):
    temporary = target.with_name(target.name + ".tmp")
    temporary.write_bytes(content)
    temporary.replace(target)


def count(record, stage):
    value = record.get(stage)
    if not isinstance(value, dict) or not isinstance(value.get("checks"), list):
        return None
    return {"passed": sum(check.get("passed") is True for check in value["checks"] if isinstance(check, dict)), "total": len(value["checks"])}


def main():
    sources = source_payloads()
    records, warnings = selected_records()
    reports = [(record, *checked_report(record, directory)) for record, directory in records]
    DEST.mkdir(exist_ok=True)
    if DEST.is_symlink() or DEST.resolve() != DEST:
        raise ValueError("Delivery destination must be a real directory.")
    archive = DEST / "问修_源码.zip"
    temporary = archive.with_name(archive.name + ".tmp")
    with zipfile.ZipFile(temporary, "w", zipfile.ZIP_DEFLATED) as out:
        for name, data in sorted(sources.items()):
            out.writestr("wenxiu/" + name, data)
    with zipfile.ZipFile(temporary) as check:
        if check.testzip() or set(check.namelist()) != {"wenxiu/" + name for name in sources}:
            raise ValueError("Source archive failed integrity/list verification.")
    temporary.replace(archive)
    evidence = DEST / "验证报告"
    evidence.mkdir(exist_ok=True)
    if evidence.is_symlink() or evidence.resolve() != evidence:
        raise ValueError("Evidence destination must be a real directory.")
    summary = []
    for record, payloads, accepted, model_accepted, label in reports:
        files = []
        for extension, data in payloads.items():
            target = evidence / f"{record['id']}.{extension}"
            write_atomic(target, data)
            files.append({"file": "验证报告/" + target.name, "sha256": hashlib.sha256(data).hexdigest()})
        summary.append({"id": record["id"], "caseId": record["caseId"], "mode": record["mode"], "status": record["status"], "expectedRejection": record["mode"] == "negative-control" and record.get("expectedRejection") is True, "completeAcceptance": accepted, "modelRepairAccepted": model_accepted, "resultLabel": label, "baseline": count(record, "baseline"), "validation": count(record, "validation"), "heldout": count(record, "heldout"), "files": files})
    manifest = {"source": {"file": archive.name, "sha256": hashlib.sha256(archive.read_bytes()).hexdigest(), "files": sorted(sources)}, "runs": summary, "unpackagedReports": warnings, "notes": "保留已有便携报告的失败模型记录；人工参考与反例不计模型成绩。本次固定场景测试不代表通用仓库成功率。未包含本机配置、真实凭据或浏览器资料；源码中少量固定伪凭据仅用于脱敏测试。仅清单列出的报告属于本次交付。"}
    write_atomic(DEST / "清单.json", json.dumps(manifest, ensure_ascii=False, indent=2).encode("utf-8"))
    print(json.dumps({"sourceFiles": len(sources), "testFiles": sum(name.startswith("tests/") for name in sources), "requirementsIncluded": "agent/requirements.txt" in sources, "evidenceRuns": len(summary), "unpackagedReports": len(warnings), "archiveBytes": archive.stat().st_size}, ensure_ascii=False))


if __name__ == "__main__":
    main()
