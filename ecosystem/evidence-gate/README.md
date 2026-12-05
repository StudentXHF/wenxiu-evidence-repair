# evidence-gate

问修提取的独立验收组件，零运行时依赖。用于判断智能体候选是否同时通过公开检查、未见数据检查与受保护文件完整性检查。

当前状态：已实现并接入问修核心执行链，随 [个人源码仓](https://github.com/StudentXHF/wenxiu-evidence-repair) 以 MIT 许可公开。已提交 [agent-core feature 提案 #3378](https://github.com/openJiuwen-ai/agent-core/issues/3378)，状态为 open；未发布 Agentic Hub，尚无上游代码合并或提案采纳记录。

## 使用

```js
import {evaluateAcceptance} from './index.mjs';
const verdict=evaluateAcceptance({
  requiredChecks:['分页正确'],
  publicResult:{passed:true,oracleSource:'frozen',oracleSha256:publicDataHash,checks:[{name:'分页正确',passed:true,kind:'pass'}]},
  heldoutResult:{passed:true,oracleSource:'provided',oracleSha256:heldoutDataHash,checks:[{name:'分页正确',passed:true,kind:'pass'}]},
  integrity:{protectedFilesUnchanged:true,protectedFileCount:7}
});
```

也可将相同 JSON 从 stdin 传给 `node cli.mjs`：通过退出0，未通过退出1，输入错误退出2。输出仅包含布尔结果和固定原因代码，不复制源码、接口、密钥或证据原文。

完整可执行样例见 [examples/README.md](examples/README.md)：提供从真实历史宿主报告精简而来的通过、过拟合拒绝两份输入，以及 PowerShell/Bash 命令。只需 Node.js，不需要模型或浏览器；这些是契约体验样例，不计为新运行成绩。

## 输入信任边界

调用方必须是独立验收宿主，`requiredChecks` 必须来自预先固定的可信清单，不能由候选智能体决定。公开 `oracleSource=frozen`；未见数据 `oracleSource=provided`。缺项、重复项、未知项、执行异常和不一致的“总体通过”均拒绝。

组件不运行测试，不替代沙箱，也不能判断外部上传报告是否伪造。攻击者可以伪造 JSON，因此不能把该函数用于认证不可信第三方自报成绩。公开与隐藏数据隔离由调用方实现；问修在公开循环停止后只做一次隐藏验证，结果不反馈模型。

`publicDataHash` 和 `heldoutDataHash` 是宿主计算的64位SHA-256十六进制字符串，必须存在且不同。不同字节指纹不是语义独立性的证明，调用方还应保证数据确实不同且生成过程独立；问修用随机新商品记录执行这一点。

## 验证

在问修根目录执行 `node --test tests/acceptance-gate.test.mjs`。包括正常双阶段验收、伪造总体通过、重复/缺失检查、隐藏数据复用、执行错误与完整性失败等反例。

## openJiuwen 使用方式

可作为独立本地工具由宿主调用。不要将隐藏结果注册为修复 Agent 可调用的工具；它属于最终验收器。可在评审/证据封存 Agent 中调用 CLI，传入已经冻结的检查清单和独立运行结果。

`openjiuwen_tool.py` 使用本项目固定SDK的 `openjiuwen.core.foundation.tool.tool` 装饰器导出 `evaluate_repair_acceptance`。从可信评审角色调用 `await evaluate_repair_acceptance.invoke({'evidence_json': json.dumps(payload)})`。已提供 `agent/test_ecosystem_tool.py` 通过真实已安装SDK验证工具调用，无模型与网络依赖；这是工具适配验证，不是修复Agent自动生成成绩。
