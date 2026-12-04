# 系统架构设计

## 1. 设计目标

让修复结论与实际浏览器行为绑定；模型提出候选，可信宿主控制写入、验收及证据。核心业务为小型库存Web应用状态故障，当前不接入任意仓库或线上生产系统。

## 2. 总体架构

```mermaid
flowchart LR
  U[用户：故障描述] --> W[中文工作台]
  W --> H[Node可信宿主：队列与状态]
  H --> B[独立Chrome：复现与公开检查]
  B --> E[公开行为证据]
  E --> A[openJiuwen ReActAgent]
  A --> P[app.js候选]
  P --> S[结构约束与语法检查]
  S --> B
  B -->|公开通过后停止生成| V[新数据独立复验]
  V --> G[evidence-gate与文件完整性]
  G --> R[补丁、截图、HTML与JSON报告]
```

宿主保有受保护的检查清单、原始数据与参考实现。它们不随候选写入，也不作为隐藏反馈给模型。

## 3. Agent分工

核心是单一受限修复Agent与确定性的独立验收器，不宣称实现了多Agent蜂群。Agent通过openJiuwen接入用户授权的兼容模型，根据源码和公开观察生成候选；状态、浏览器及落盘由宿主负责。

可复用验收组件另提供openJiuwen工具适配器，用于独立评审/封存角色；不会注册给修复Agent读取隐藏检查结果。

## 4. 上下文与记忆

每轮传入当前源码、业务描述、最近的完整公开检查及前轮格式/语法/行为错误。历史记录保存在本地供人复核，不自动把旧成功补丁当成本轮模型输出。当前无长期向量记忆或自动技能进化能力。

## 5. 运行与隔离

运行副本和隐藏副本按任务隔离，候选只改 app.js。Chrome后端串行调度，每阶段使用独立context并finally关闭；不接入赛事登录档案。旧MCP后端仍可使用。

这属于本机可信宿主控制，不等同于容器或操作系统沙箱，不适合执行不可信任意仓库。

## 6. 接口

GET /api/cases：公开场景；GET /api/health：脱敏模型可用性；GET /api/runtime：进程运行时间与内存。
POST /api/runs：创建任务；GET /api/runs/{id}：状态；/report.html 和 /report.json：可复核证据。

## 7. 源码结构

src/：宿主、Agent桥接调用、队列、额度与报告；agent/：openJiuwen模型桥；verification/：独立行为检查；fixtures/：业务数据和故障样例；public/：工作台；ecosystem/evidence-gate/：可复用验收组件；tests/：工程测试。

## 8. openJiuwen位置

agent/repair_bridge.py 的 build_agent 与 repair 使用固定 openjiuwen==0.1.19.post2 的 ReActAgent、AgentCard、模型配置和 invoke。每轮独立进程，最多一次SDK请求；上层公开反馈最多三轮。
