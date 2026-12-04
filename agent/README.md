# 问修的 openJiuwen 修复桥接

`repair_bridge.py` 通过 **openJiuwen ReActAgent** 调用兼容 OpenAI Chat Completions 的模型，为外部验证器提出 `app.js` 修改。代码不是模拟 API：实际使用 `AgentCard`、`ReActAgentConfig`、`ModelClientConfig`、`ModelRequestConfig` 和异步 `ReActAgent.invoke()`。

## 环境与启动

需要 Python **3.11–3.13**；项目根目录执行：

```powershell
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r agent\requirements.txt
```

也可运行 `powershell -ExecutionPolicy Bypass -File agent\install.ps1`；脚本只在本项目 `.venv` 安装依赖并执行边界检查。

在启动父服务的进程环境中设置以下变量，不将密钥写入源码、材料或报告：

| 变量 | 含义 |
| --- | --- |
| `WENXIU_MODEL_API_KEY` | 模型服务 API 密钥 |
| `WENXIU_MODEL_BASE_URL` | 兼容接口的 API 基础地址，通常以 `/v1` 结尾 |
| `WENXIU_MODEL_NAME` | 该服务实际提供的模型名称 |
| `WENXIU_MODEL_COST_MODE` | 必填：已确认免费的 `free`、本机 `local`，或明确提供的内网 `provided` 服务 |
| `WENXIU_MODEL_MAX_TOKENS` | 可选，最大输出 tokens，允许 1–8192；各次实际配置见报告 |
| `WENXIU_MODEL_TIMEOUT_SECONDS` | 可选，HTTP 与 Agent 调用超时；默认 120 秒，大于 0 且最多 300 秒；父进程额外保留 30 秒 |
| `WENXIU_MODEL_DISABLE_THINKING` | 可选，`true` 时发送 `enable_thinking:false`，`false` 时发送 `enable_thinking:true`；各次实际配置见报告 |
| `WENXIU_MODEL_TEMPERATURE` | 可选，采样温度，默认 0，允许有限数值 0–2；本机当前为 0.7 |
| `WENXIU_MODEL_TOP_P` | 可选，核采样参数，默认 1，允许有限数值且大于 0、不超过 1；本机当前为 0.8 |
| `WENXIU_MODEL_OUTPUT_FORMAT` | 可选，默认 `edits`；支持精确编辑 `edits` 或完整源码 `javascript`，大小写严格，实际格式进入报告 |
| `WENXIU_MODEL_ATTEMPT_LIMIT` | 可选，由 Node 父服务使用的累计调用额度，允许 1–100，默认 5；在用户授权的免费教研室服务范围内，本机累计上限为 50 |
| `WENXIU_PYTHON` | 可选，由父服务使用的 Python 解释器路径 |
| `WENXIU_LOCAL_DIAGNOSTICS` | 可选，本地契约诊断默认关闭；仅 `1` 时在 `.local/model-diagnostics/` 保存脱敏模型输出与匹配计数，不导出到报告或参赛包 |

桥接不读取 Codex 登录信息、不自动复用其他服务密钥，也不捆绑模型。调用配置的服务会发送本次提供的源码和失败证据。

免费教研室源的输出 Token 上限、请求超时、思考模式、`temperature`、`top_p` 和输出格式可分别配置；历史调用参数以各自报告为准。本轮结束时本机采用 `javascript` 完整源码、4096 输出上限、240 秒超时、关闭思考及 0.7/0.8 采样参数；参数记录不代表服务端实际模型映射已被独立验证。本机累计上限为 50，本轮结束账本为 48/50，所有历史预留继续计入，没有重置或另加 50 次。父服务在每轮生成前原子预留一次，失败也占用额度，并发或重启不会恢复已用次数；实时余量以持久化账本为准。这是调用次数上限，不是 Token 用量或供应商计费检测。

## 输入输出协议

标准输入是一个 UTF-8 JSON 对象，顶层严格限制为三个字段：

```json
{
  "task": "筛选后翻到第二页，应继续保留筛选条件",
  "files": [
    {"path": "app.js", "content": "完整源码"},
    {"path": "index.html", "content": "只读页面结构"}
  ],
  "failureEvidence": {
    "checks": [
      {
        "name": "公开检查名称",
        "passed": false,
        "detail": "实际观察与预期不一致",
        "observedRequests": [{"requestPath": "/api/products?page=2", "status": 200}]
      }
    ]
  }
}
```

首轮使用公开基线证据。后续候选由父进程的闭环协调器发起；上轮格式或语法失败时，`failureEvidence.checks` 保留最近一次完整公开检查，另用 `previousAttempt` 提供上轮错误，例如：

```json
{
  "checks": [
    {
      "name": "最近一次完整公开检查中的名称",
      "passed": false,
      "detail": "已观察到的公开行为不一致",
      "observedRequests": [{"requestPath": "/api/products?page=2", "status": 200}]
    }
  ],
  "previousAttempt": {
    "number": 1,
    "stage": "syntax",
    "error": "已脱敏的候选语法错误"
  }
}
```

`stage` 可为 `format`、`syntax` 或 `validation`。上轮为公开断言失败时，只通过 `previousAttempt.checks` 传该轮完整公开检查，不再复制一份顶层 `checks`。每项可包含实际观察到的 `observedRequests`，网络证据只保留请求路径与状态码，不含主机、请求头或 Cookie。`files` 中的 `app.js` 始终是本轮待修正的源码，可能为上一轮未通过语法检查的候选；该候选供继续修改，但不会写入运行中的工作副本。参考实现、隐藏数据、隐藏检查结果与完整历史运行对象均不进入模型输入。

成功时退出码为 `0`，标准输出只有一个 JSON 对象：

```json
{"file":"app.js","content":"完整修改后源码","explanation":"根因、改动和待外部验证的行为"}
```

父进程的输入、成功输出协议不变；模型内部输出由 `WENXIU_MODEL_OUTPUT_FORMAT` 选择以下两种格式，不能在同一响应中混用。

`edits` 模式使用严格 JSON：`{file, edits:[{old,new}], explanation}`。桥接器要求 1–5 条实际编辑，不为凑足数量填充空编辑。当前简短英文系统契约优先要求 `old` 和 `new` 使用最短的单行字符串，`old` 必须仍能唯一定位。多行编辑继续兼容逐行字符串数组，每个元素保留一行原文及其缩进，不含实际换行，也不在行尾手写换行转义。例如，`["第一行原文", "  第二行原文"]` 表示两行，可信 Python 代码使用原文件统一的 LF 或 CRLF 拼接；这是表示层转换，不会修改匹配规则。同一条编辑的 `old` 与 `new` 必须同为字符串或同为数组。

拼接后的每个 `old` 必须在本轮输入的 `app.js` 中逐字唯一命中，不得重复或交叠，且 `old` 与 `new` 不同。所有编辑都针对同一份本轮源码定位，通过后才合成完整文件并执行输出校验。空的 `new` 数组可删除片段，`old` 必须非空。旧版字符串形式仍按原有规则严格兼容，不删除空白、不自动反转义、不做模糊匹配；字符串中多写一层反斜杠不会被解释为真正的换行。模型无需重写整份文件，父进程仍接收上面的完整源码协议。

`javascript` 模式要求直接返回完整 `app.js` 源码，保留未修改的部分，不再将源码嵌套在模型生成的 JSON 字符串中。也接受一个完整 `javascript` 代码围栏，不能有围栏外文字、多个或不完整围栏。桥接器只拆除该可识别外层，不 trim、反转义、补齐或修复源码，随后复用 `validate_patch` 的文件范围、非空、长度与实际变化校验，并以固定说明封装成父进程协议；固定说明不是模型的根因推理。此模式不执行 `old/new` 唯一匹配。两种格式均须通过父进程语法检查与独立公开、隐藏验收，格式被接受并不等于修复成功。旧报告未记录输出格式时显示未提供，不补造默认值。

诊断开关默认关闭；启用后只在本机 `.local/model-diagnostics/` 保存经过脱敏的模型输出、源文件摘要及匹配计数，不保存凭据、请求头或完整环境配置，不进入报告与参赛包。诊断不读取或反馈隐藏数据，也不放宽候选校验。实际诊断曾发现双重转义产生的字面反斜杠序列及空编辑填充，因此不能把所有原文匹配失败归为 CRLF/LF 差异。

失败时退出码为 `2`（输入、配置、输出不合规或超时）或 `3`（SDK/模型调用异常），标准输出为空，标准错误给出 JSON 错误说明。外部服务异常的原始文本不回显，避免暴露请求或凭据。

## 控制边界

- Agent 不注册 shell、文件系统、浏览器或测试读取工具；只接收父进程提供的当前 `app.js`、可选 `index.html`、故障描述和本轮允许的公开失败证据。
- 输出只允许修改 `app.js`。拒绝路径跳转、额外文件、空源码和未改动补丁；`edits` 另拒绝重复 JSON 字段和 Markdown 包裹，`javascript` 仅接受上述单个完整代码围栏或纯源码。
- 模型只提出候选补丁，**不能决定验证通过**。语法、网络行为约束和浏览器回归由父进程的独立验证器负责。
- 一次桥接调用最多一个模型轮次，Agent 最大迭代为 1、SDK 自动重试为 0；`temperature` 与 `top_p` 可配置，实际值进入运行记录和脱敏报告，历史记录未提供时不补造默认值。父进程另控制每个故障最多 3 轮候选；仅明确的格式、语法或公开断言失败可进入下一轮，浏览器执行异常、未知故障或累计额度耗尽立即停止。SDK HTTP 与 Agent 调用采用同一超时配置，默认 120 秒、最多 300 秒；父进程等待该超时再加 30 秒，避免提前终止仍在许可时间内的请求。HTTPS 使用证书校验。
- 公开检查全部通过即停止生成，隐藏验收最多一次，不将隐藏失败交给模型继续修改。人工参考与过拟合反例固定单轮，不调用此桥接器。
- 每轮保留候选、差异、语法与公开检查、截图、错误及耗时，失败不会被覆盖；仅语法通过的候选可写入工作副本。
- SDK 文件日志关闭，第三方输出被丢弃；标准错误仅保留本桥接生成的脱敏诊断，标准输出专用于成功结果。
- 这些是接口和权限约束，不代表自动识别所有恶意 JavaScript；候选代码只能在项目的受控测试页面执行，不应直接用于生产系统。

## 已核验与待验证

2026-10-22 核验 PyPI 官方元数据：固定版本 `openjiuwen==0.1.19.post2`，发布时间为 2026-10-14，Python 要求为 `>=3.11,<3.14`。下载的 wheel SHA256 与 PyPI 发布元数据一致，并直接检查该版本的 API 实现。本机项目虚拟环境已成功导入该版本，使用真实 `ReActAgent` 和 `Model` 配合本地 MockTransport 检查调用链；真实网络被阻断，不调用真实模型。

边界单测使用：

```powershell
python -m unittest discover -s agent -p test_bridge.py -v
```

安装依赖后，可运行 `.\.venv\Scripts\python.exe agent\check_sdk.py`，通过假配置、真实 SDK 和本地 MockTransport 检查序列化与 Agent 调用链，包括完整提示、源码、失败证据、输出上限与思考开关。脚本禁止真实网络连接和真实模型调用。

2026-10-23 已通过 46/46 项 Python 边界检查、90/90 项 Node 检查及 `edits`、`javascript` 两种格式的 SDK 隔离 Mock 调用链检查，覆盖输出格式、采样参数与实际请求体序列化。真实运行每轮使用独立 Python 进程，不共享先前调用历史。

本轮重置与分类切换目标已真实修复通过。完整源码重置 `20261022161946105-8467fc` 与分类切换 `20261022162215479-690251` 均为基线 11/12、第一轮公开 11/12 未通过、第二轮公开 12/12 与隐藏 12/12，受保护文件未变化，第一轮失败不会被覆盖。翻页此前的 `20261022131914804-580b31` 曾一轮通过公开与隐藏各 12 项检查，因此三个场景都有历史通过证据。

当前完整源码配置下，最新两次翻页回归未通过：`20261022162608760-4eb0b8` 三轮语法错误，公开与隐藏均未运行；`20261022162925838-b72413` 前两轮公开检查均为 4/12，第三轮因候选代码未变化拒绝，隐藏未运行。两次受保护文件均未变化。历史通过不等于当前每次都稳定成功；完整报告保留，不从探索记录推导通用或固定配置成功率。

历史重置 `20261022135725458-fa9d83`、切类 `20261022140157410-07b083` 及三个重置运行 `20261022153833693-245586`、`20261022154716689-56834b`、`20261022155739708-18c512` 均在三轮格式检查后拒绝，没有进入公开或隐藏验收。英文短片段协议运行 `20261022160521177-839c30` 首轮候选未通过语法检查，后两轮原文匹配拒绝；开启思考的 `20261022160944495-53f25c` 三轮依次为原文匹配、JSON 与语法拒绝，同样未运行公开或隐藏验收。历史探索、超时与回归失败全部保留。离线测试与真实模型结果分别统计，不能把人工参考通过或反例拒绝写成模型端到端成功率。

## 官方依据

- [固定版本发布页与 Python 要求](https://pypi.org/project/openjiuwen/0.1.19.post2/)
- [该版本 PyPI JSON 元数据](https://pypi.org/pypi/openjiuwen/0.1.19.post2/json)
- [官方单智能体 API 文档](https://github.com/openJiuwen-ai/agent-core/blob/develop/docs/en/2.Development%20Guide/API%20Docs/openjiuwen.core/single_agent/single_agent.md)

官方文档的 `develop` 分支可能继续变化，因此实现以固定版本 wheel 的 API 为准。发布核验记录见 `reference/verified-release.json`。
