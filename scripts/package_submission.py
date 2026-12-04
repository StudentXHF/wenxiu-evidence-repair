"""Assemble the reviewed contest handoff; no credentials or raw runs are copied."""
from pathlib import Path
import hashlib
import json
import zipfile

ROOT = Path(__file__).resolve().parents[1]
DEST = ROOT.parent / "交付材料"


def read_file(relative):
    path = DEST / relative
    if path.is_symlink() or not path.resolve(strict=True).is_relative_to(DEST.resolve()):
        raise ValueError("Submission input must remain inside the delivery directory.")
    return path.read_bytes()


def digest(data):
    return hashlib.sha256(data).hexdigest()


def main():
    manifest = json.loads(read_file("清单.json"))
    payloads = {}
    for name in ("问修_源码.zip", "问修_创意说明与技术方案.pdf", "问修_演示.mp4", "作品提交信息.txt", "清单.json"):
        payloads["交付材料/" + name] = read_file(name)
    if digest(payloads["交付材料/问修_源码.zip"]) != manifest["source"]["sha256"]:
        raise ValueError("Source archive does not match the reviewed manifest.")
    for run in manifest["runs"]:
        for entry in run["files"]:
            data = read_file(entry["file"])
            if digest(data) != entry["sha256"]:
                raise ValueError("A report changed after packaging.")
            payloads["交付材料/" + entry["file"]] = data
    media = "演示素材/"
    for name in ("demo-manifest.portable.json", "inputs-index.json", "timing.json", "qa-notes.json", "video-metadata.json"):
        payloads["交付材料/" + media + name] = read_file(media + name)
    demo = json.loads(read_file(media + "demo-manifest.portable.json"))
    for scene in demo["scenes"]:
        name = scene.get("image")
        if name:
            if not name.startswith("输入/") or ".." in Path(name).parts:
                raise ValueError("Demo input must be a portable relative image.")
            payloads["交付材料/" + media + name] = read_file(media + name)
    video = json.loads(read_file(media + "video-metadata.json"))
    if float(video["durationSeconds"]) > 180 or digest(payloads["交付材料/问修_演示.mp4"]) != video["sha256"]:
        raise ValueError("Video is stale or exceeds the contest duration limit.")
    with zipfile.ZipFile(DEST / "问修_源码.zip") as source:
        for name in source.namelist():
            if not name.startswith("wenxiu/") or ".." in Path(name).parts:
                raise ValueError("Unexpected source archive path.")
            payloads[name] = source.read(name)
    payloads["阅读说明.txt"] = (
        "问修：可验证的 Web 故障修复智能体\n"
        "参赛方向：Coding；团队：加油小队。\n\n"
        f"建议先阅读交付材料/问修_创意说明与技术方案.pdf，再播放问修_演示.mp4（{float(video['durationSeconds']):.1f}秒）。\n"
        "视频是实际运行证据回放，省略等待；不是连续现场录屏。\n"
        "验证报告/*.html可离线打开，来源、逐项检查和失败轮次均保留。\n"
        "完整源码位于wenxiu/，启动与可选材料重建方式见wenxiu/README.md。\n"
        "源码与交付材料保持同级目录即可按README中的相对路径重建材料。\n"
        "模型凭据不随包提供；人工参考和反例模式无需模型凭据。\n"
        "当前为三个自建库存缺陷的创意阶段原型，不声称任意仓库泛化能力。\n"
        "提交文件清单.json记录本包文件SHA-256；交付材料/清单.json解释所选运行与验收结果。\n"
    ).encode("utf-8")
    checks = {name: {"bytes": len(data), "sha256": digest(data)} for name, data in sorted(payloads.items())}
    payloads["提交文件清单.json"] = json.dumps(checks, ensure_ascii=False, indent=2).encode("utf-8")
    output = DEST / "问修_参赛提交包.zip"
    temporary = output.with_suffix(".zip.tmp")
    with zipfile.ZipFile(temporary, "w", zipfile.ZIP_DEFLATED) as archive:
        for name, data in sorted(payloads.items()):
            archive.writestr("问修_参赛材料/" + name, data)
    with zipfile.ZipFile(temporary) as archive:
        if archive.testzip() or len(archive.namelist()) != len(payloads):
            raise ValueError("Final archive failed validation.")
    temporary.replace(output)
    print(json.dumps({"file": str(output), "files": len(payloads), "bytes": output.stat().st_size, "sha256": digest(output.read_bytes())}, ensure_ascii=False))


if __name__ == "__main__":
    main()
