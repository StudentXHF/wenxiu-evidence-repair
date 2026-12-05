# 生态使用与贡献说明

## 一、生态使用

核心模型链路实际使用openJiuwen ReActAgent（0.1.19.post2）。其接收源码与公开故障证据并生成候选，可信Node宿主执行语法及浏览器验收。不是仅在架构图中引用框架。

当前没有使用JiuwenSwarm，也不将确定性宿主步骤包装为多个虚构模型Agent。没有测得与其他框架的公平性能对照，因此不宣称框架带来某个百分比提升。

## 二、生态资产

### evidence-gate

用途：对公开与隐藏检查以及文件完整性进行严格的最终验收判定。JS API与CLI均不依赖模型、UI或业务库存数据。
适用：代码修复、数据分析结果核查、工作流验收等需要固定清单和独立测试结果的宿主。
提供：输入输出契约、CLI、Skill说明、openJiuwen工具适配器、正常及反例测试。
来源：问修运行链路抽取，2026-12-03接入engine.mjs的实际终态判定。

2026-12-05补充可执行体验输入：`ecosystem/evidence-gate/examples/accepted.json` 与 `rejected-overfit.json`，精简自2026-12-04实际宿主记录，附PowerShell/Bash命令。实际CLI执行分别返回passed=true/退出0、passed=false/退出1。只需Node.js，无需模型密钥、Python或浏览器；示例不计为新模型实验，也不能替代新任务的实际验收。

验收工具只适合可信宿主或独立评审角色；不会授予修复Agent查看隐藏结果的能力，也不能鉴定任意第三方自报JSON是否伪造。

### 发布状态

通用组件已随个人仓公开：https://github.com/StudentXHF/wenxiu-evidence-repair/tree/main/ecosystem/evidence-gate 。提供MIT许可、契约、CLI、Skill和SDK工具适配器。

已向agent-core提交feature提案：https://github.com/openJiuwen-ai/agent-core/issues/3378 ，作者StudentXHF，2026-12-04提交，目前open。提案建议可信宿主的独立验收示例，链接到实际实现和测试，说明旧SDK适配边界，不把应用自身问题伪装为上游bug。

未发布Agentic Hub、未提交代码PR、无上游代码合并或提案采纳证明。贡献完成情况为“公开可复用资产 + 已提交feature提案”，不能把open Issue说成已采纳。

## 三、社区建议候选

建议讨论：在宿主侧提供独立双阶段验收能力，要求固定检查清单、公开/隐藏数据分离和完整性证据；组件的目标是补足“Agent声称完成”和“宿主实测通过”之间的边界。
这是一项feature建议，不将问修本机问题伪装成上游bug。已核对当前feature模板，并搜索evidence-gate、evidence gate、acceptance与hidden等相关议题后提交。建议位置及当前开发分支API仍待维护者讨论；本项目适配固定SDK0.1.19.post2。

## 四、证据

工程测试、实际SDK工具调用与浏览器端到端复验分别保存。参考补丁通过、反例拒绝与模型自动修复分开统计。

2026-12-04新教研室35B模型已实际经ReActAgent生成候选。固定验证三个场景3/3、录屏重复两个任务2/2；同次录屏反例被隐藏验收拒绝。本批次5次模型调用均首轮通过，属于合成场景小样本，不是框架性能基准。验收工具仍由独立宿主调用，不向修复Agent暴露隐藏检查。
