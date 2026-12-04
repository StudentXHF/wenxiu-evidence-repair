"""Create the contest narrative from actual, selected evidence reports."""
from pathlib import Path
import argparse
import json
from xml.sax.saxutils import escape
from reportlab.pdfgen import canvas
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.lib.colors import HexColor, white
from reportlab.platypus import Paragraph, Table, TableStyle
from reportlab.lib.styles import ParagraphStyle

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT.parent / "交付材料"
FONT = "WenxiuCN"
INK = HexColor("#14243c")
MUTED = HexColor("#53647b")
BLUE = HexColor("#4c51eb")
TEAL = HexColor("#0d8a80")
PALE = HexColor("#f1f4fb")
W, H = 595.28, 841.89
STYLE = ParagraphStyle("body", fontName=FONT, fontSize=10, leading=17, textColor=INK, wordWrap="CJK", spaceAfter=8)
SMALL = ParagraphStyle("small", parent=STYLE, fontSize=8.1, leading=12.5)


def para(text, x, top, width=503, style=STYLE):
    p = Paragraph(text, style)
    _, height = p.wrap(width, H)
    p.drawOn(C, x, top-height)
    return top-height-9


def header(number, title, subtitle):
    C.setFillColor(BLUE); C.rect(0, H-8, W, 8, fill=1, stroke=0)
    C.setFont(FONT, 9); C.drawString(46, H-38, "WENXIU / 问修")
    C.setFillColor(MUTED); C.drawRightString(W-46, H-38, "openJiuwen 智能体创新大赛 · Coding")
    C.setFillColor(INK); C.setFont(FONT, 23); C.drawString(46, H-88, title)
    para(subtitle, 46, H-105, style=SMALL)
    C.setStrokeColor(HexColor("#dce3ef")); C.line(46, 47, W-46, 47)
    C.setFont(FONT, 8); C.setFillColor(MUTED)
    C.drawString(46, 31, "加油小队 · StudentXHF | 创意阶段原型 | 2026-10-23")
    C.drawRightString(W-46, 31, str(number).zfill(2))


def section(title, y, text):
    C.setFillColor(TEAL); C.setFont(FONT, 13); C.drawString(46, y, title)
    return para(text, 46, y-15)


def table(rows, y, widths, header_row=True):
    data = [[Paragraph(escape(str(v)), SMALL) for v in row] for row in rows]
    t = Table(data, colWidths=widths, hAlign="LEFT")
    commands = [("FONTNAME", (0, 0), (-1, -1), FONT), ("VALIGN", (0,0),(-1,-1),"TOP"), ("LEFTPADDING",(0,0),(-1,-1),9), ("RIGHTPADDING",(0,0),(-1,-1),9), ("TOPPADDING",(0,0),(-1,-1),9), ("BOTTOMPADDING",(0,0),(-1,-1),9), ("LINEBELOW",(0,0),(-1,-1),0.5,HexColor("#dce3ef"))]
    if header_row: commands.append(("BACKGROUND",(0,0),(-1,0),PALE))
    t.setStyle(TableStyle(commands)); _, height=t.wrap(503, H)
    if y-height<67: raise ValueError("Table would overlap footer")
    t.drawOn(C,46,y-height); return y-height-20


def count(record, key):
    checks = (record.get(key) or {}).get("checks", [])
    return f"{sum(x.get('passed') is True for x in checks)}/{len(checks)}" if checks else "未运行"


def complete_phase(value):
    return (isinstance(value, dict) and value.get("passed") is True
            and isinstance(value.get("checks"), list) and bool(value["checks"])
            and all(isinstance(check, dict) and check.get("passed") is True
                    for check in value["checks"]))


def complete_acceptance(record):
    return (record.get("status") == "passed"
            and complete_phase(record.get("validation"))
            and complete_phase(record.get("heldout"))
            and isinstance(record.get("integrity"), dict)
            and record["integrity"].get("protectedFilesUnchanged") is True)


def validate_report(record, name, portable=False):
    """Check only the common report fields used in the narrative; never infer success."""
    if not isinstance(record, dict):
        raise ValueError(f"Report must be an object: {name}")
    if portable and record.get("schemaVersion") != 1:
        raise ValueError(f"Unsupported portable report schema: {name}")
    if (record.get("mode") not in {"model", "reference", "negative-control"}
            or record.get("status") not in {"passed", "failed", "blocked"}
            or any(not isinstance(record.get(key), str) or not record[key].strip()
                   for key in ("id", "caseId", "startedAt", "finishedAt"))):
        raise ValueError(f"Invalid completed report metadata: {name}")
    for stage in ("baseline", "validation", "heldout"):
        phase = record.get(stage)
        if phase is not None and (not isinstance(phase, dict)
                or not isinstance(phase.get("checks"), list)
                or any(not isinstance(check, dict) or type(check.get("passed")) is not bool
                       for check in phase["checks"])):
            raise ValueError(f"Invalid {stage} checks: {name}")
    attempts = record.get("attempts")
    if attempts is not None and (not isinstance(attempts, list)
                                or any(not isinstance(item, dict) for item in attempts)):
        raise ValueError(f"Invalid attempt history: {name}")
    if portable:
        accepted = complete_acceptance(record)
        model_accepted = record["mode"] == "model" and accepted
        if (record.get("completeAcceptance") is not accepted
                or record.get("modelRepairAccepted") is not model_accepted):
            raise ValueError(f"Portable report verdict contradicts its checks: {name}")
    return record


def evidence(reports_dir=None):
    reports=[]
    portable = reports_dir is not None
    directory = Path(reports_dir) if portable else ROOT/"runs"
    if not directory.is_dir():
        raise ValueError("The evidence directory does not exist.")
    for file in sorted(directory.glob("*.json" if portable else "*/result.json")):
        r=json.loads(file.read_text(encoding="utf-8-sig"))
        if not portable and isinstance(r, dict) and (not r.get("finishedAt") or not r.get("finalized", True)):
            continue
        reports.append(validate_report(r, file.name, portable))
    if not reports:
        raise ValueError("No completed evidence reports were found; run verification or provide --reports-dir.")
    if len({r["id"] for r in reports}) != len(reports):
        raise ValueError("Duplicate report IDs are not allowed.")
    reports.sort(key=lambda r:r["startedAt"])
    latest={}
    for r in reports:
        if r["mode"]=="model": latest[r["caseId"]]=r
    return reports, list(latest.values())


def evidence_summary(reports, latest):
    return {"reportCount": len(reports), "modelCases": len(latest),
            "passedCases": sum(complete_acceptance(r) for r in latest),
            "candidateRounds": sum(len(r.get("attempts") or [None]) for r in latest),
            "latestModelRuns": [{"id": r["id"], "caseId": r["caseId"],
                                 "validation": count(r, "validation"), "heldout": count(r, "heldout"),
                                 "rounds": len(r.get("attempts") or [None]),
                                 "completeAcceptance": complete_acceptance(r)} for r in latest]}


def main(argv=None):
    global C
    parser = argparse.ArgumentParser(description="Build the contest PDF from completed local runs or portable evidence reports.")
    parser.add_argument("--reports-dir", type=Path, help="Read sanitized report JSON files directly from this directory; defaults to runs/*/result.json.")
    parser.add_argument("--output", type=Path, default=OUT/"问修_创意说明与技术方案.pdf", help="PDF output path.")
    parser.add_argument("--check-only", action="store_true", help="Validate evidence and print counts without writing a PDF.")
    args = parser.parse_args(argv)
    try:
        reports, latest=evidence(args.reports_dir)
    except (OSError, ValueError) as error:
        parser.error(str(error))
    summary = evidence_summary(reports, latest)
    if args.check_only:
        print(json.dumps(summary, ensure_ascii=False))
        return 0
    passed=[r for r in latest if complete_acceptance(r)]
    rounds=sum(len(r.get("attempts") or [None]) for r in latest)
    output=args.output
    output.parent.mkdir(parents=True, exist_ok=True)
    pdfmetrics.registerFont(TTFont(FONT, "C:/Windows/Fonts/msyh.ttc"))
    C=canvas.Canvas(str(output), pagesize=(W,H))
    C.setTitle("问修：可验证的 Web 故障修复智能体")
    C.setAuthor("加油小队 / StudentXHF")
    header(1,"让修复结果能够被检查","问修：可验证的 Web 故障修复智能体")
    y=H-163
    C.setFillColor(PALE); C.roundRect(46,y-106,503,106,12,fill=1,stroke=0)
    para("用户描述故障 → 浏览器复现 → 模型提出补丁<br/>→ 独立验收 → 失败反馈修正 → 可复核证据报告",63,y-18,469)
    y-=135
    y=section("项目简介",y,"问修面向 Web 应用维护中的可复现行为故障，把自然语言报错、源码修改与浏览器验收串成有界闭环。openJiuwen 智能体负责生成候选补丁；独立验证器决定该候选是否满足行为要求。每一轮都保留修改、失败原因和验收证据。")
    y=section("目标用户与真实需求",y-12,"目标用户是维护中后台应用的小型研发团队、校园信息系统维护者和软件工程教学团队。筛选、分页和重置等操作出错后，开发者通常要重复复现问题、定位状态流、改代码并回归检查。问修的目标是缩短这一往返过程，同时让交付者能够说明修好了什么、还没有证明什么。")
    y=section("价值主张",y-12,"一次可复现的修复，应同时交付候选代码与验收依据。模型的修复说明不作为成功判据；公开行为检查、未见数据复验和受保护文件完整性核对共同决定结果。失败也是交付证据的一部分。")
    y=section("当前原型边界",y-12,"当前实现覆盖一个自建库存 Web 应用的三个缺陷，限定修改 app.js。它已接入教研室授权提供的 Qwen3.8-Flash-Next 服务，不购买付费 Token。受控样例的结果不能推导为任意仓库修复能力；真实项目接入属于下一阶段。")
    C.showPage()
    header(2,"从一次生成到有界修正","openJiuwen + Playwright MCP + 独立行为验收")
    y=H-165
    stages=[("复现","独立副本 / 真实浏览器 / 失败与对照证据"),("候选","ReActAgent / 仅允许的源码 / 补丁或完整候选"),("公开验收","语法检查 / 12 项行为检查 / 失败反馈"),("未见数据","公开通过后只执行一次 / 不进入生成提示"),("证据封存","每轮差异 / 截图 / 哈希 / HTML 与 JSON")]
    for i,(name,detail) in enumerate(stages):
        C.setFillColor(PALE); C.roundRect(46,y-43,503,43,7,fill=1,stroke=0)
        C.setFillColor(BLUE); C.setFont(FONT,11); C.drawString(58,y-26,f"{i+1:02d}  {name}")
        para(detail,166,y-12,370,SMALL); y-=54
    y=section("失败反馈的边界",y-12,"每个故障最多生成三轮候选。语法错误、编辑格式不合规或公开行为断言失败可以触发下一轮；模型读取当前源码和上一轮公开失败证据后重新提出编辑。浏览器执行异常、账本不可用或累计额度耗尽会停止运行。隐藏数据结果从不回流给模型，防止针对验收答案继续调参。")
    y=section("模型与宿主的职责",y-10,"模型通过固定版本 openJiuwen 0.1.19.post2 的 ReActAgent 工作，可返回精确替换提案或完整 app.js 候选。桥接器不注册文件、Shell 或浏览器工具。宿主校验对应输出契约、保存候选并检查 JavaScript 语法，再应用到工作副本。模型不能修改验收器，也不能自行将结果标记为成功。")
    y=section("运行与资源控制",y-10,"所有浏览器阶段串行执行，每阶段仅使用一个临时标签页，正常和异常结束均关闭。模型调用按持久化账本计数，失败也占用额度，不因服务重启恢复；凭据使用本机 Windows DPAPI 保存，源码包和报告不携带密钥。")
    C.showPage()
    header(3,"如何检验“真的修好了”","行为规格独立于候选实现，逐项展示通过与失败")
    y=table([["场景","用户可见故障","关键验收语义"],["筛选后翻页","下一页混入其他分类","查询保持当前分类，记录及总数一致"],["重置筛选","控件显示全部，列表仍为旧分类","控件、内部状态、第一页同步恢复"],["分类切换","新分类沿用第二页","回到第一页，重新计算分页边界"]],H-160,[95,190,218])
    y=section("公开行为检查",y,"每阶段有 12 项独立浏览器检查。验证商品 ID、名称、分类、价格、库存、总数、页码、按钮边界及空态；故障复现要求目标断言按预期失败，非故障对照通过。页面打不开或自动化超时不会被误认为成功复现。请求路径与状态码用于解释状态传递问题。")
    y=section("隐藏数据复验",y-10,"候选在公开检查通过后，使用新生成的商品编号、数量、排序、价格和库存，再执行 12 项检查。相同实现必须适应新的业务数据。生成种子与数据哈希在验收后写入报告，支持复核；生成阶段看不到这些数据。")
    negatives = [r for r in reports if r["mode"] == "negative-control"]
    if negatives:
        negative = negatives[-1]
        verdict = "报告标记为按预期拒绝" if negative.get("expectedRejection") is True else "报告未标记为按预期拒绝"
        negative_text = f"所选报告中最近的过拟合反例公开检查为 {count(negative, 'validation')}，隐藏检查为 {count(negative, 'heldout')}，{verdict}。反例使用记住公开商品数据的错误实现，结果不计入模型修复成绩。"
    else:
        negative_text = "本次输入未包含过拟合反例报告，不据此填写反例成绩。反例模式用于检验记住公开商品数据的错误实现，结果不计入模型修复成绩。"
    y=section("反例与文件完整性",y-10,negative_text+"受保护的验证代码与业务数据另做 SHA-256 前后核对。")
    y=section("明确的证据边界",y-10,"隐藏数据仍属于同一个库存应用，不代表跨系统的未知故障。文件哈希用于核对本次运行的完整性，不等同于操作系统沙箱或外部可信证明。所有截图、差异和结果均来自真实执行；参考补丁与模型候选始终标明不同来源。")
    C.showPage()
    header(4,"当前实测与可复核记录","以下为本机探索性验证，不是通用修复成功率")
    y=H-160
    rows=[["模型场景","公开验收","隐藏验收","轮数 / 结果"]]
    for r in latest:
        short=(r.get("caseTitle") or r["caseId"]).replace("库存列表：","")
        rows.append([short,count(r,"validation"),count(r,"heldout"),f"{len(r.get('attempts') or [None])} / {'通过' if complete_acceptance(r) else '未通过'}"])
    y=table(rows,y,[188,82,82,151])
    y=para(f"本页按场景选取最近一次真实模型运行，共 {len(latest)} 个场景、{rounds} 轮候选，其中 {len(passed)} 个场景通过本次完整验收。各运行采用的提示、参数与尝试轮数不同，因此这里不计算总体基准成功率。",46,y)
    successful_cases = {r["caseId"] for r in reports if r["mode"] == "model" and complete_acceptance(r)}
    y=para(f"累计已有 {len(successful_cases)} 个场景产生真实模型完整验收通过记录；这不保证新一次生成仍能成功。翻页历史成功记录 20261022131914804-580b31 继续保留，最近回归结果如上表。",46,y)
    failed_models = sum(r["mode"] == "model" and not complete_acceptance(r) for r in reports)
    accepted_references = sum(r["mode"] == "reference" and complete_acceptance(r) for r in reports)
    y=section("先前失败也保留",y-12,f"本次输入包含 {len(reports)} 份已完成报告，其中 {failed_models} 份模型运行未通过完整验收。表格按场景展示最近一次运行，不用人工参考替代模型失败。另有 {accepted_references} 份人工参考报告通过公开、隐藏及完整性检查，只用于验证工程链路；人工参考与反例均不计入模型修复成绩。")
    y=section("本页运行索引",y-12,"下列编号对应交付包中的同名 HTML / JSON 报告；HTML 内嵌截图，可离线打开。")
    for r in latest:
        y=para(escape(r["id"])+"  "+escape(r.get("caseTitle") or r["caseId"]),46,y,style=SMALL)
    y=section("模型适配的核验",y-12,"使用 SDK 实际调用链与内存 HTTP 传输做离线核对：系统契约、源码和证据完整保留，编辑与完整源码答复原样传递，额外思考内容不混入补丁；单次候选只发起一条请求，无隐式重试。该检查不证明远端服务实际模型映射，也不替代端到端行为验收。")
    C.showPage()
    header(5,"交付、应用价值与后续开发","创意阶段先交付可运行原型与可复核证据")
    y=section("可交付内容",H-170,"源码与自动化测试、中文工作台、运行与模型配置脚本、独立 HTML / JSON 验收报告、创意说明与技术方案，以及三分钟以内的证据回放演示。源码包排除本机密钥、浏览器资料、虚拟环境和完整原始日志。")
    y=section("复核入口",y-12,"安装 Node.js 与 Chrome，按源码 README 启动固定版本 Playwright MCP 0.0.82 和本地工作台。人工参考与反例模式无需模型密钥。真实模型模式另外需要 Python 3.11-3.13、固定 openJiuwen 依赖和获授权的兼容接口。新电脑安装流程需按 README 完成依赖配置；不会提供教研室私有凭据。")
    y=table([["阶段","拟完成的能力","验收方式"],["当前创意原型","受控缺陷的生成、反馈、验收和证据交付","每次运行均可追溯源码与结果"],["复赛开发","接入真实前端仓库、可配置行为规格、容器隔离","选定真实缺陷集，冻结规格后重复评测"],["持续完善","失败归因与人工接管、成本/延迟统计、更多界面场景","记录调用数、耗时、回归与人工接受情况"]],y-2,[87,231,185])
    y=section("创新与实用性定位",y,"项目把可观察的页面故障、模型编辑和独立验收组织在一个小型开发闭环内。重点是失败能够定位、下一轮有证据、结果可以带走复核。公开与隐藏验收分离、反例验证和历史失败保留，使演示不依赖模型自我评价。此处不主张算法层面的首次创新，也不预填节约工时或获奖结论。")
    y=section("官方依据",y-9,"赛事规则：competitions.gitcode.com/competition/2101924684006498306/intro<br/>框架发布：pypi.org/project/openjiuwen/0.1.19.post2/<br/>赛程：创意提交截止 2026-10-30；DEMO 开发截至 2026-12-30。规则与时间以主办方最终通知为准。")
    if y<65: raise ValueError("Last page exceeds safe margin")
    C.save()
    print(json.dumps({"file":str(output),"pages":5,**summary},ensure_ascii=False))
    return 0


if __name__=="__main__": raise SystemExit(main())
