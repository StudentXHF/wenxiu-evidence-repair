# 部署与复核

## 环境

Node.js ≥20、Google Chrome。npm固定安装 playwright-core==1.56.1（package-lock.json锁定）。真实模型模式另需Python3.11—3.13，以及openjiuwen==0.1.19.post2。
数据是工程内可分发的合成库存数据，不需要真实企业数据或付费API。

## 不依赖模型的流程体验

```powershell
npm ci
npm start
```

访问 http://127.0.0.1:38330 。选“流程验证”可验证参考补丁；选“过拟合反例”可看到公开检查通过、隐藏数据拒绝。两者均不属于模型自动修复成绩。

新默认后端使用独立headless Chrome，不需要Codex、MCP服务或浏览器登录账号。端口冲突可设置 WENXIU_PORT；legacy MCP后端可设 WENXIU_BROWSER_BACKEND=mcp。

## 模型模式

```powershell
powershell -File .\agent\install.ps1
```

在本机设置 WENXIU_MODEL_API_KEY、WENXIU_MODEL_BASE_URL、WENXIU_MODEL_NAME、WENXIU_MODEL_COST_MODE，再启动服务。成本来源仅允许用户已确认的免费、教研室提供或本地服务。

兼容服务地址填写API根路径（例如以/v1结尾），不要误填完整/chat/completions路径。不要把密钥写进仓库或比赛提交包。
若使用现有Windows加密配置，执行 `powershell -File .\start-demo.ps1`，它读取仅当前Windows用户可解密的.local配置，再启动独立浏览器后端；配置文件不随源码分发。

## 检查

```powershell
npm test
npm run doctor
.\.venv\Scripts\python.exe -m unittest discover -s agent -p test_bridge.py
.\.venv\Scripts\python.exe -m unittest discover -s agent -p test_ecosystem_tool.py
node scripts/verify-reference.mjs
```

另一个端口运行验证时设置 WENXIU_ORIGIN。`doctor`不发模型请求，不输出密钥或私网地址；模型未配置时仍可进行参考验证。
`node scripts/soak.mjs --minutes=30` 记录服务稳定性；核心浏览器场景应同时分轮执行，并与HTTP健康探测区分。

## 使用与故障恢复

1. 选择场景和执行来源，再输入业务描述。
2. 等待复现、候选检查、公开验收、隐藏复验和证据封存完成。
3. 打开HTML报告或下载JSON，区分人工参考、反例与模型来源。
4. 运行失败查看逐轮证据，不反复点击启动，不清空调用账本。

无法启动Chrome：确认Chrome已安装及依赖已npm ci。无法生成候选：核对Python版本、SDK安装及用户模型服务网络。浏览器服务异常：本次停止，证据保留，不自动重试模型。
Ctrl+C停止服务。当前部署为本机回环服务，不提供公网身份认证；不要直接暴露公网。

## 当前模型替换与连续录屏

2026-12-04本机已换为教研室 qwen3.6-35b-a3b-iq4 直连配置。地址和凭据只保存在.local私有配置；旧配置已本地备份。输出上限4096、超时240秒、temperature=0、top_p=1、关闭思考。4B为可另行试验的选项，本批次不自动降级，以免混淆结果。

固定配置三场景已首轮通过，之后连续录制了两个新的模型任务及一个过拟合反例。运行 `node scripts/record-semifinal.mjs` 可重新录屏，会真实创建新任务、占用已有调用账本；它不会重播历史图片，也不会自动重试失败的创建请求。原始WebM与字幕时间记录保存在本机.local中，不随源码分发；需要ffmpeg转为MP4。

状态轮询只对GET的短暂连接错误及429/502/503/504最多重试三次，POST创建任务不自动重试。若创建响应中断，先检查运行历史，避免重复占用模型调用。

稳定性脚本在Windows上仅在测试期间临时防止自动休眠，退出即释放。主动休眠或采样间隔超过30秒会使观测不通过，不以墙钟时长代替连续观察。

## 复现说明

本轮在当前Windows电脑、独立Chrome后端完成运行。全新电脑和Docker环境尚未实机验证，不能将本机测试写成全平台兼容。

2026-12-05又从公开仓库克隆独立副本，执行npm ci及npm start，在无模型配置、无本机MCP依赖的环境下实际验证三个参考修复场景和一个过拟合反例：三场景公开/隐藏均12/12；反例公开12/12、隐藏1/12，被拒绝。这验证当前电脑上的公开发布版本可部署，不计为新模型生成成绩。

最终打包脚本按UTF-8读取FFprobe JSON，已在中文Windows默认cp936且PYTHONUTF8=0时实际打包通过。相关三项回归覆盖包内仓库链接及非UTF-8默认编码场景；不要求评委额外配置Python全局编码。
