# 可直接执行的验收样例

无需模型、API Key、Python 或浏览器，只需 Node.js ≥20。这两份 JSON 是 **2026-12-04 已发生的宿主验收记录的精简投影**，用于体验 CLI 输入输出，不是新的模型实验，也不证明任意外部 JSON 的真实性。

| 输入 | 原始任务 | 公开 / 隐藏通过数 | 预期 CLI 结果 |
|---|---|---|---|
| accepted.json | 20261204014804943-f140e8，真实模型候选 | 12/12 · 12/12 | passed=true，退出0 |
| rejected-overfit.json | 20261204015058447-71a95b，过拟合控制，0次模型调用 | 12/12 · 1/12 | passed=false，退出1 |

检查清单来自生成补丁之前的宿主基线；公开与隐藏数据指纹、检查布尔结果及文件完整性来自同一已封存任务。移除了截图、商品内容、请求轨迹和源码，只保留组件需要的字段。完整脱敏报告见源码仓 `docs/evidence/` 的对应任务文件。

在仓库根目录使用 PowerShell：

```powershell
# Windows PowerShell 5.1 管道也需要按 UTF-8 发送中文检查名称。
$OutputEncoding = [System.Text.UTF8Encoding]::new($false)
Get-Content -Raw -Encoding UTF8 .\ecosystem\evidence-gate\examples\accepted.json | node .\ecosystem\evidence-gate\cli.mjs
$LASTEXITCODE # 0
Get-Content -Raw -Encoding UTF8 .\ecosystem\evidence-gate\examples\rejected-overfit.json | node .\ecosystem\evidence-gate\cli.mjs
$LASTEXITCODE # 1，表示按预期拒绝，不是程序崩溃。
```

使用 Bash：

```bash
node ecosystem/evidence-gate/cli.mjs < ecosystem/evidence-gate/examples/accepted.json
echo $? # 0
node ecosystem/evidence-gate/cli.mjs < ecosystem/evidence-gate/examples/rejected-overfit.json
echo $? # 1
```

接入新项目时，应由可信宿主冻结自己的检查清单、实际运行两阶段验证并计算数据指纹，不要把这些历史样例当成新任务的验收证据。不同 SHA-256 不能证明语义独立；组件也不认证不可信第三方上传的报告。
