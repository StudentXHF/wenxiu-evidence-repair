# 独立浏览器验收

`verify.mjs` 接收调用方已有的 Playwright `page`，不启动、不连接浏览器。所有访问限制在传入的本地 HTTP 服务。

```js
import { verify } from './verification/verify.mjs';

const result = await verify({
  page,
  baseURL: 'http://127.0.0.1:12345',
  artifactDir: '绝对路径/本次运行证据',
  phase: 'baseline', // 修复后另运行一次，phase 为 candidate
});
```

返回 `{ schemaVersion: 2, oracleSource, oracleSha256, passed, checks, screenshots }`。每项检查包含 `name/passed/kind/detail`，失败时附 `code`，商品记录不一致时附 `evidence.expectedIds/actualIds`。`kind` 区分 `pass`、`assertion` 和 `execution`。

一次完整验收仍为 12 项，覆盖完整记录匹配、不同分类分页、尾页边界、返回上一页、分类切换、空结果、重置与刷新。每项开始前独立导航到本地应用，清空上一项的页面状态。失败后继续其余案例，不把一个缺陷的后续状态传播误报为多个缺陷。办公第二页、分类切换、重置三个关键画面均在断言之前保存；其他失败也尝试保存 `failure-01` 至 `failure-12` 截图。截图失败会单独记录，基线不能因此被判为成功复现。

若通过 Playwright MCP 的受限 VM 调用，使用 `await buildMcpVerificationCode({ baseURL, artifactDir, phase })` 生成 `async (page) => ...` 字符串作为 `browser_run_code_unsafe` 的 `code` 参数。生成前会在宿主侧验证本地 URL、准备截图目录、嵌入冻结数据与绝对路径；生成代码不需要 `import`、`require` 或 `URL` 全局变量。它仅在传入页面的同一浏览器上下文中新建验收标签页，保留原比赛及云服务标签页。

验收期望来自本目录下的 `oracle.json`，不从应用接口、DOM 汇总、工作区代码或工作区数据推导。修复智能体只能修改其独立工作区的 `app.js`；本目录、数据源、页面、样式与宿主服务均应由编排器校验 SHA256，不开放为修复工具可写目标。可导出的 `oracleSha256` 用于记录本次验收的数据版本。

可选参数 `oracleData` 允许宿主传入另行生成的可信隐藏数据，用于修复后的泛化验收。它必须与另一个验收工作区的数据对应，不能从待验页面或 API 读取作为期望。商品 ID 必须唯一，库存/售价须为合法数值，分类只允许 `office/digital/home`；完整测试至少需要 11 件办公、6 件数码和 6 件家居商品。隐藏数据按 `id/name/category/stock/price` 字段顺序规范化后计算 JSON SHA256，结果标为 `oracleSource: 'provided'`；默认冻结文件结果为 `'frozen'`。

`src/cases.mjs` 的 `cases` 仅含可公开的 ID、名称与描述。内部 `getCase(id)` 提供共享 `fixtureDir`、独立 `sourceFile`、外置 `referenceFile` 及 `assessBaseline(result)`。编排器复制 `fixtureDir` 后，用 `sourceFile` 覆盖工作区 `app.js`。参考代码始终在工作副本外，不作为模型输入。

三种人工缺陷的基线必须严格匹配各自目标和完整控制组：分类翻页缺陷为 4 项目标失败及 8 项控制通过；重置缺陷为“重置筛选”失败及 11 项控制通过；分类切换缺陷为“分类切换”失败及 11 项控制通过。预期与实际商品 ID 必须准确匹配冻结数据下的对应缺陷，任意执行异常、未知失败或缺项都会拒绝复现。

兼容说明：旧运行的结果没有 `schemaVersion/kind/evidence` 字段，且检查之间未独立刷新。这些存档保留原样，不重新解释为新版运行。原分类翻页场景仍通过 `assessInventoryBaseline()` 兼容；只接受原有 12 项完整结果及精确记录不匹配文本。新场景使用 `assessCaseBaseline(result, caseId)`，每次真实执行产生版本 2 的新证据。

浏览器验证是功能证据，不能单独证明补丁通用于任意软件或不存在作弊。应同时保存补丁 diff、受保护文件哈希、控制台/网络证据及真实运行记录。演示只代表此受限场景的效果。
