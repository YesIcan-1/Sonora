# Sonora 验证记录

日期：2026-12-15 ~ 2026-12-17 · 环境：macOS 27.2（arm64）、Rust 1.96、Xcode 27.2、Node 26.14、Playwright 1.66（Chrome）

本文只记录实际执行过的验证，以及明确未覆盖的内容。

## 1. 自动化测试

### Rust 单元测试

```text
cargo test --lib
test result: ok. 43 passed; 0 failed; 2 ignored
cargo clippy --all-targets -- -D warnings   # 通过，无警告
cargo fmt --check                          # 通过
```

覆盖范围：WAV 流式写入/完成与签名、导入复制回退、波形峰值、RMS 与静音判定；Store 持久化、中断任务恢复、删除与目录清理；模板目录、长文分块（1200 行样本）、代码围栏/尾逗号/别名 JSON 解析、损坏输出降级、Markdown 生成；独立 HTML 导出转义（XSS 样本）与空节省略；快捷键解析、保留键/重复校验、平台预设修复；密钥文件 0600 权限与回退；OpenAI 兼容 mock 请求体、Anthropic Messages（含 JSON 预填 + headers）、Gemini（header + responseMimeType + parts）、CLI Agent（stdin 与 `{prompt}` 两种传参）；繁转简（zhhz t2s）；悬浮录音窗右上角定位（Retina / 副屏）与「仅录音中且主窗最小化/不可见时显示」判定。

手动集成测试（默认 ignored）：

- `transcribe_real_model`：使用真实 `ggml-tiny.bin` 对 17.5 秒中文 TTS 样本转写，验证段落、时间戳、进度回调与退出时无 Metal 崩溃；并对真实录制的 76 秒含长静音 WAV 回归，确认 16 段静音幻觉全部被过滤（只剩 1 段有效语音，52 字，简体输出）。
- `write_sample_export`：将标准样例输出为独立 HTML 供视觉检查。

### 真实 Tauri IPC 自测（`pnpm selftest`）

方式：用临时测试前端替换 `frontendDist` 构建 debug 应用，在真实 WKWebView 内只通过 `window.__TAURI_INTERNALS__.invoke` / 事件监听驱动 Rust 后端；本地 `scripts/selftest/mock-server.mjs` 同时充当 OpenAI 兼容 Agent 与日志收集器。测试前后备份/恢复应用数据（`library`、`settings.json`、`secrets.json` 与 `models/` 目录），并使用独立的 `com.sonora.selftest` 钥匙串命名空间，不触碰真实用户密钥。

全部通过的断言（最近一次完整运行）：

- 引导：版本、14 个 Agent 预设、4 个模板、默认未配置 Agent/模型、`detect_meeting` 可达（检测到正在运行的腾讯会议）；`mini_snapshot` 在空闲时返回 `active=false / info=null / paused=false`。
- 参数与错误路径：无会话调用 `stop_recording`、`get_recording` 不存在 id、`import_audio` 不存在文件均返回可读错误。
- 设置：保存本地 Tiny 模型后 `transcriptionReady=true`；保存自定义 OpenAI 兼容平台 + Key 后 `agentConfigured=true`、密钥状态为真；`test_agent` 成功；`list_agent_models` 返回 mock 模型列表。
- 导入管线：`import_audio(sample.wav)` → 规范化 → 本地 Whisper Tiny 转写（2 段，68 字）→ mock Agent JSON 解析（标题、摘要、3 要点、2 行动项、2 议题）→ 摘要索引、标题、行动项计数、波形（96 点）、时长（17523 ms）。
- asset 协议：`convertFileSrc(audioPath)` 得到的 `asset://localhost/...` URL 可被 `<audio>` 正常加载元数据（CSP `media-src asset:` + scope `$APPDATA/**` 生效）。
- 交互：勾选/取消行动项并更新索引；`render_minutes` 生成 Markdown / HTML（无外链资源）；`export_minutes` 写文件（宿主机校验文件内容与标题）；重命名锁定标题；切换 `memo` 模板重新生成（保留锁定标题）；保存转写（标记已校对、更新摘要、拒绝空转写）。
- 偏好与快捷键：`livePreview` 开关；冲突快捷键被拒绝且报错含「冲突」；合法自定义绑定持久化；`set_shortcut_capture(true/false)` 暂停并恢复全局快捷键与菜单加速键；恢复默认。
- 模型管理：下载 `small` 后立即取消 → 收到 `downloading`、`cancelled` 事件、无残留 `.part`、未标记为已安装；拒绝删除当前使用的模型。
- 删除与事件：删除后列表为空、不可再读取，`recording:deleted`、`recording:updated`、`job:progress` 事件计数非零。

说明：快捷键快速连续暂停/恢复/重保存的操作在 3 次自测中有 1 次在 `set_shortcut_capture` 之后停住未返回（重跑通过，未复现）。真实 UI 中这些动作由用户分步触发，不会在毫秒内连续发生；仍列为待继续观察的稳定性项。

### 浏览器端行为 QA（`pnpm qa`，Demo 适配器）

`94/94` 项断言通过，0 控制台错误。覆盖：

- 首页渲染 3 条示例、搜索（命中/无结果/清除）、来源筛选、空状态；
- 详情：4 个行动项勾选与进度更新、时间戳跳转播放、暂停、转写搜索计数与清除、逐段编辑保存与已校对徽标、复制 Markdown 到剪贴板、切换课堂笔记/会议纪要模板（管线横幅 → 新报告）、导出 HTML/Markdown 下载并校验文件内容、重命名并回写列表；
- 录音：3 个来源卡、腾讯会议选中后的麦克风混流开关与检测状态、开始 → 实时预览文字出现 → 暂停冻结计时 → 继续 → 完成 → 处理骨架 → 自动生成报告 → 侧栏计数；
- 导入：文件选择器 → 详情处理 → 报告、来源标记与计数；
- 设置：测试连接、获取模型、保存 Agent；Small 模型下载进度→完成、选中保存→状态徽标更新、删除非当前 Tiny（确认框）、Large 下载后立即取消；快捷键录制新组合、冲突报错且保留原值、恢复默认；实时预览开关往返；关于卡片；
- 未配置引导：首页横幅、侧栏状态、录音面板两个缺失/可选状态、点击主按钮内联下载模型并自动开始录音、完成后仅转写提示连接 Agent、点击「连接 Agent」打开对应设置页；
- 空状态与开始录音入口；1040×680 窄窗无横向溢出且录音模态完整可见；
- 悬浮录音状态胶囊（`mini.html` 浏览器预览）：显示运行计时与来源文案、6 条实时电平条、计时前进、暂停后计时冻结且呈现已暂停视觉态、继续后恢复计时、完成后显示已保存；
- 浅色、深色、空状态、未配置引导、录音中、设置各分区、窄窗、悬浮录音胶囊共 30+ 张截图（`qa-output/`）。

### 设计检查

- 语义 token 对比度（Python WCAG 计算）：浅色正文/元信息 `5.13–16.83:1`，accent `6.98:1`，白字主按钮 `6.59:1`，rec `5.52:1`；深色 `6.67–15.50:1`，accent `7.60:1`，深字主按钮 `8.10:1`，rec `6.92:1`。导出 HTML 使用同一套 token。
- 真实应用与浏览器截图人工走查：浅/深色层级、对比度、焦点态、窄窗、空/未配置/处理中/失败前状态；独立 HTML 报告在浅/深色下渲染并实际点击行动项验证进度文案、进度条与划线样式更新。
- 已实现 `prefers-reduced-motion`、`prefers-reduced-transparency`、`prefers-contrast: more`；LiveWaveform 在减弱动态时切换为静态响应，悬浮录音胶囊同样禁用脉冲/位移动画并在降低透明度时使用实色背景。

## 2. 真实应用人工 / 自动化走查

使用 Orca computer（辅助功能树 + 真实窗口截图）驱动真实 `.app`，以及直接检查应用数据目录：

1. **启动与首屏**：debug `.app` 与最终 Release `.app` 均正常启动；Release 首次启动在干净数据目录生成默认 `settings.json`、`library/`，首页（深色系统外观）渲染正确，真实红绿灯位于侧栏左上预留区，无浏览器演示标记。
2. **设置界面**：真实应用内点击「本地转写」→ 选择 Tiny → 保存，`settings.json` 中 `localModelId=tiny` 且状态徽标变为「本地 Whisper · Tiny」；切换「命令行 Agent」并填写本地 mock CLI 脚本路径（stdin 输出 JSON），「测试连接」显示「连接成功，命令行 Agent 响应正常。（25 ms）」；保存后侧栏 Agent 状态更新。
3. **导入 → 本地转写 → CLI Agent → 详情**：通过 `⌘O` 打开原生文件面板，选入 17.5 秒中文 TTS 样本 `sample.wav`，真实应用自动完成导入、规范化、Tiny 模型 Metal 转写与 CLI Agent 纪要生成；详情页渲染标题、摘要、统计、行动项、要点、议题、引用、备注与页脚，数据结构与计数正确。
4. **系统声音录制（真实采集）**：在真实应用选择「系统声音」并点击开始（同时循环播放样本音频）。首次启动即成功建立 Core Audio 私有聚合设备并开始写入 16 kHz mono WAV；界面计时与实时预览文字滚动出现（约每 8–9 秒一段）；录制约 76 秒后点击完成，WAV 正确收尾（`audio.wav` 1,218,710 帧 / 76.17 s），最终转写、CLI 纪要、详情状态在 2 秒内完成。
5. **由真实录音暴露并已修复的问题**
   - 76 秒录音中有约 60 秒数字静音；Tiny 模型在静音段产生 16 段幻觉文字（“来词胡芹”“一 Tri”“石头”…）。修复：`transcribe.rs` 按段落时间窗计算真实 PCM RMS（以及拒绝零时长段），低于 0.0012 的段落丢弃。用同一 WAV 回归：只保留 13.6 秒有效语音（“先回顾上周的数据…先回顾10%观察一周之后再全两发布。”），52 字，无幻觉段。
   - 语言设为 `auto` 时中文输出为繁体。修复：当最终/自动识别语言为 `zh` 时使用 `zhhz`（OpenCC t2s 规则，Apache-2.0，内嵌词典）统一转简体；单元测试 + 真实 WAV 回归均通过。
   - 另修复：下载取消在建立连接的慢请求中不及时（`tokio::select!` 竞态）；Metal 退出时未释放缓存导致 ggml 断言（`RunEvent::Exit` 清理）；CLI Agent 使用绝对路径时标签过长（仅显示可执行文件名）；时长取整不一致。
6. **悬浮录音状态窗（真实应用联调）**：在真实 debug `.app` 中以默认麦克风开始录音（用户数据先完整备份，临时关闭自动生成纪要避免触发真实 Agent 调用），将主窗口最小化：
   - 约 140ms 内屏幕右上角（工作区顶部、右侧留 14pt）出现 368×68 胶囊窗口，位于菜单栏下方，内容为 `正在录音 · 现场录音`、实时计时、声纹条与暂停/完成/显示按钮；后台窗口截屏确认透明圆角与阴影渲染正常；
   - 点击暂停：录制点与波纹切换为琥珀色静态、显示「已暂停 · 现场录音」、计时冻结；恢复主窗口按钮后主窗口取消最小化、悬浮窗立即销毁；
   - 再次最小化并继续录音：计时恢复前进、状态回到「正在录音」；在悬浮窗点击「完成」后悬浮窗消失、主窗口保持最小化，应用数据中生成新录音并完成转写（`status=transcribed`，`autoSummarize=false` 故停在待生成纪要）；
   - 恢复主窗口后，录音浮层已关闭且界面已切到新录音详情页（「转写已完成，还差一份纪要」、纪要/转写标签、转写字数），证明 `mini:recording-stopped` 事件贯穿主窗口状态；
   - 测试结束后退出应用，删除测试录音并把备份的用户 `library` / `settings.json` 原样恢复，未改动用户模型与钥匙串。
7. **最终 Release 包**：`scripts/package-release.sh` 重新构建 release 二进制，在临时目录组装并 ad-hoc 签名 `Sonora.app`，`codesign --verify --deep --strict` 通过；`otool -l` 确认 `minos 14.2`；打包为唯一安装包 `Release/Sonora-0.1.0-macOS-arm64.dmg`（旧 `.app`、ZIP、SHA 文件与旧 DMG 已清理，`Release/` 只保留这一个最新安装包）并通过 `hdiutil verify`；从 DMG 挂载启动应用确认首屏与用户数据目录正常（因新构建为新的 ad-hoc 签名，首次读取既有 API Key 时 macOS 弹出钥匙串授权确认，允许或逐步拒绝后应用继续正常加载；Key 与用户数据未被改动）。

## 3. 未覆盖 / 限制

- **腾讯会议应用级隔离采集**：`Discovery::find_app("com.tencent.meeting" / "腾讯会议")` 在真机发现正在运行的腾讯会议（pid 86775），`request(...).inspect()` 确认 4 种目标组合（仅麦克风、仅输出、仅腾讯会议、腾讯会议+麦克风、输出+麦克风）计划合法；但未在真实会议中实际点击录制验证“仅采集腾讯会议声音”。已实测的是同一采集管理器的默认输出回环 + 系统声音模式。首次使用仍会触发 macOS 的麦克风 / 系统录音 TCC 授权。
- **麦克风采集**：真实应用已用默认麦克风录制 73 秒（含暂停/继续）并完成 WAV 收尾与最终转写；未测试切换输入设备、蓝牙耳机或高增益噪声环境下的音质。
- **Tiny 以外模型**：全部 4 个下载 URL 的 HTTP HEAD 返回 200（大小 74 MB / 141 MB / 465 MB / 547 MiB），仅 Tiny 实际下载并用于转写；Base / Small / Large 的准确率与速度未实测。Tiny 在真实样本上出现同音错字（“次日留存”→“四日流存”、“灰度”→“回顾/全两”），属于小模型能力限制，建议默认 Base 及以上。
- **真实第三方平台**：未用真实 API Key 调用 DeepSeek / 通义 / Kimi / GLM / 豆包 / SiliconFlow / OpenRouter / OpenAI / Anthropic / Gemini / Ollama / LM Studio；OpenAI 兼容协议的真实网络调用仅通过本地 mock server 验证，Anthropic / Gemini 通过 Rust 单元测试的本地 mock 验证。云端 Whisper 转写实现了请求/解析路径但未做真实调用。
- **命令行 Agent**：真实应用用临时 mock 脚本验证了 stdin 传递与 JSON 输出；未调用本机 `claude` / `codex` / `opencode` 的真实账号（避免消耗用户额度）。
- **签名 / 分发**：ad-hoc 签名，未做 Developer ID 签名与 Apple 公证；未构建 Intel（x86_64）版本；未集成自动更新；本地 `Release/` 仅保留最新一份 DMG。
- 浏览器 QA 的 `hooks` / 快捷键是在 Demo 适配器下通过 `keydown` 验证；真实 Tauri 下的应用内快捷键由原生菜单加速键处理，自测通过 `save_shortcuts` / `set_shortcut_capture` 验证了注册、回滚、菜单重建与 IPC 持久化，但未通过模拟键盘逐项触发每个原生菜单快捷键。
