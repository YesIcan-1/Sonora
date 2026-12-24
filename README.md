# 声笺 Sonora

> 把声音写成纸面。录下来，剩下的交给本地转写模型和你的 Agent。

参考 [FlashNote](../FlashNote) 的转写 / 纪要经验，借鉴微信输入法 AI 录音笔「只做两件事」的产品思路，用 **Rust + Tauri 2** 重新实现的轻量 macOS 录音纪要应用。

![首页](docs/screenshots/home-light.png)

| 交互式纪要 | 录音工作台 |
| --- | --- |
| ![纪要](docs/screenshots/detail-light.png) | ![录音](docs/screenshots/record-live-light.png) |

## 它只做两件事

1. **把声音录下来**：外部音频（内建麦克风优先）、内部音频（电脑里播放的声音，腾讯会议、腾讯视频、网课等，默认同时录入你的麦克风），或导入任意常见音频 / 视频文件。
2. **把声音变成可以直接用的纪要**：本机离线转写 → 发送转写文本给你选择的 Agent 平台 → 生成结构化、可勾选、可分享的交互式纪要网页。

没有账户体系、没有硬件绑定、没有启动广告、没有复杂的文件管理。音频与转写只保存在这台 Mac 上；只有转写文本会发送给你配置的 Agent（本地模型 / 命令行 Agent 则完全不出本机）。

## 功能

- **外部音频 / 内部音频 / 导入文件统一管线**
  - **内部音频**：通过 Core Audio Process Tap 回环录制电脑里播放的声音，兼容腾讯会议、腾讯视频、网课等所有通过系统输出的应用；无需为每个应用单独设置，也不需要 BlackHole 等虚拟声卡。**「同时录入我的麦克风」默认开启**——会议里其他人的声音和你的发言会混合成一条音轨；关闭后只录电脑内部声音。
  - **外部音频**：优先使用这台 Mac 的内建麦克风（自动跳过 iPhone 连续互通、蓝牙耳机等低质量输入，找不到内建麦克风时回退系统默认输入设备），并做 80 Hz 低切滤波、自动增益（安静人声最高提升约 3.2 倍）与软限幅；输出保持 16 kHz 单声道 PCM16 WAV，约 1.9 MB/分钟，不增大文件体积。
  - **导入文件**：`wav / mp3 / m4a / aac / flac / ogg / opus / mp4 / mov / mkv / webm / caf / aiff` 等，优先 `ffmpeg`，未安装时回退 macOS 自带 `afconvert`，统一规范化为 16 kHz 单声道 WAV。
- **本地中文转写**使用 SenseVoice Small INT8 和 Silero 语音检测。录音时显示逐步更新的预览，语音停顿后确认当前段落，结束后从完整录音重新生成带时间戳的简体中文转写。首次下载约 156 MB。
- **模型选择**位于「设置 → 本地转写」。Whisper 系列、自定义 Whisper 模型及云端 Whisper 兼容接口仍可选择。
- **纪要详细**位于「纪要预览」和「转写」之间，按正文组织讨论、结论、后续安排与待确认事项。「复制到 Word」提供保留标题和段落的 HTML 以及纯文本。历史纪要可直接打开。
- **Agent 纪要，支持常见平台与本地 Agent**
  - 国内：DeepSeek、通义千问、Kimi、智谱 GLM、豆包 · 火山方舟、硅基流动
  - 国际：OpenAI、OpenRouter、Anthropic Claude、Google Gemini
  - 本地与自定义：Ollama、LM Studio、自定义 OpenAI 兼容、命令行 Agent（Claude Code / Codex / OpenCode 等）
  - 统一 JSON 约束 + 长文分块 map-reduce + 非法 JSON 修复重试 + 原始内容降级兜底；四种风格：会议纪要 / 课堂笔记 / 访谈整理 / 灵感速记。
- **交互式纪要报告**：要点、已定事项、可勾选的下一步（负责人 / 期限）、带时间戳的议题脉络与原声摘录；点击时间戳直接跳转播放。可一键导出**独立 HTML 网页**（支持交互勾选、主题分布条形图、浅/深色、打印/PDF、零外部依赖）或 **Markdown**。
- **转写稿**：时间戳分段、段落搜索高亮、逐段编辑与人工校对标记、随播放高亮定位、一键复制。
- **悬浮录音状态窗**：录制中把主窗口最小化（或关闭到菜单栏）后，屏幕右上角显示胶囊状悬浮窗，实时呈现计时、录音来源、声纹电平与暂停 / 继续、完成、返回主窗口按钮；返回主窗口或结束录音后自动关闭，释放 WebView 资源。
- **快捷键与系统集成**：原生 macOS 菜单、全局快捷键、应用内快捷键**全部可自定义**（含冲突与系统保留键校验、录制时临时暂停全局快捷键）；关闭窗口保留在菜单栏，托盘常驻；**设置 → 通用**可分别显示/隐藏顶部状态栏图标与 Dock 图标，立即生效并自动保存；浅/深色跟随系统，适配「减弱动态效果 / 降低透明度 / 提高对比度」。
- **安全**：API Key 优先存系统钥匙串，失败回退到 0600 权限文件，前端永不显示明文；导出文件与日志不包含 Key。

![悬浮录音状态窗（最小化时）](docs/screenshots/recorder-mini.png)

![深色模式](docs/screenshots/detail-dark.png)

更多界面见 [docs/screenshots](docs/screenshots)，完整设计说明见 [docs/DESIGN.md](docs/DESIGN.md)。

## 下载与安装

已构建好的 Apple Silicon（arm64）版本位于 `Release/`，本地只保留一个最新安装包：

| 文件 | 说明 |
| --- | --- |
| `Release/Sonora-0.1.1-macOS-arm64.dmg` | 磁盘映像（macOS 14.2+），内含 `Sonora.app` 与 Applications 快捷方式 |

可从 [GitHub Releases](https://github.com/YesIcan-1/Sonora/releases/latest) 下载安装包。打开 DMG 后把 `Sonora.app` 拖入「应用程序」即可安装。

> 当前构建为**本地 ad-hoc 签名，未经 Apple 公证**。拷贝到其他 Mac 首次打开时，可能需要在 Finder 中右键 →「打开」，或执行 `xattr -dr com.apple.quarantine /Applications/Sonora.app`。

## 首次使用（约 1 分钟）

1. 打开声笺。默认是干净的本地状态：尚未连接 Agent，转写模型在首次需要时按需下载（也可在「设置 → 本地转写」提前选择并下载）。
2. 点击「新录音」：
   - 在「转写」一行点击「下载模型并开始」（推荐 Base，约 142 MB；首次也可在设置中切换 Tiny / Small / Large v3 Turbo 或填写自定义模型路径）；
   - 选择来源：**外部音频**（用这台 Mac 的麦克风）或 **内部音频**（录电脑里播放的声音；默认同时勾选「同时录入我的麦克风」，你说话也会被录进去）。首次采集时 macOS 会请求「麦克风」「屏幕与系统录音」权限，允许后即可。
3. 在「设置 → Agent 与纪要」选择平台，填写 Base URL、模型、API Key，点击「测试连接」（或选择命令行 Agent，例如 `claude -p --output-format text`），保存。
4. 录完或导入后，自动依次完成：本地转写 → Agent 整理 → 进入纪要详情。未连接 Agent 时仍会完成转写，并提示连接后生成。
5. 对隐私敏感或没有 API Key：选择 `Ollama / LM Studio` 或命令行 Agent，转写文本不离开本机。

## 默认快捷键

| 作用域 | 动作 | 默认快捷键 |
| --- | --- | --- |
| 全局（后台也生效） | 显示 / 隐藏声笺 | `⌘⇧M` |
| 全局 | 开始 / 完成录音 | `⌘⇧R` |
| 应用内 | 新建录音 | `⌘N` |
| 应用内 | 导入音频 | `⌘O` |
| 应用内 | 搜索纪要 | `⌘F` |
| 应用内 | 生成纪要 | `⌘G` |
| 应用内 | 复制纪要 | `⌘⇧C` |
| 应用内 | 导出网页 | `⌘⇧E` |
| 应用内 | 显示纪要 | `⌘1` |
| 应用内 | 显示转写 | `⌘2` |

以上全部可在「设置 → 快捷键」中修改：点击键帽后按下新的组合键即可；`Esc` 取消；与已有动作冲突、或使用 `⌘Q / ⌘W / ⌘M / ⌘Space` 等系统保留组合时会报错并保留原值。「恢复全部默认」可一键还原。

## 数据与隐私

- 数据目录：`~/Library/Application Support/com.sonora.desktop/`
  - `library/<uuid>/audio.wav`（16 kHz mono PCM16）、`transcript.json`、`minutes.json`、`waveform.json`
  - `library/index.json`（原子写入）
  - `models/`（本地转写模型）、`settings.json`（不含密钥）
- 密钥：服务名 `com.sonora.desktop`、账户 `agent:<provider>` / `stt:<provider>` 的钥匙串条目；钥匙串不可用时回退到 0600 权限的 `secrets.json`。支持环境变量 `DEEPSEEK_API_KEY / DASHSCOPE_API_KEY / MOONSHOT_API_KEY / ZHIPU_API_KEY / ARK_API_KEY / SILICONFLOW_API_KEY / OPENAI_API_KEY / OPENROUTER_API_KEY / ANTHROPIC_API_KEY / GEMINI_API_KEY` 等。
- 命令行 Agent 通过标准输入（或 `{prompt}` 参数）接收提示词，输出必须是一段 JSON（或后端会尝试修复/降级）；命令完全由用户填写并在本机执行。

## 从源码运行与构建

环境要求：macOS 14.2+、Xcode Command Line Tools、Rust 1.88+、Node 20+、pnpm、cmake（编译 whisper.cpp）。导入非 WAV 格式建议安装 `ffmpeg`（没有时自动回退 `afconvert`）。

```bash
pnpm install
pnpm dev                      # 浏览器演示模式（内置示例数据 + Demo 适配器，不写入本地数据）
pnpm tauri dev                # 真实 Tauri 开发运行
pnpm build                    # TypeScript 类型检查 + 前端构建
pnpm test                     # Rust 单元测试（另有需准备模型和样本的手动测试）
pnpm qa                       # 浏览器端 Playwright 走查（先启动 pnpm dev；107 项断言 + 截图）
pnpm selftest                 # 真实 Tauri 应用 IPC 端到端自测（需要 ggml-tiny.bin，见下）
./scripts/package-release.sh  # 生成安装包 Release/Sonora-0.1.1-macOS-arm64.dmg
```

### 关于构建的两个注意点

1. **`pnpm tauri build` 在本机当前工具链上的问题**：Rust 1.96 + Xcode 27 + macOS 27 下，Tauri CLI 会为整个构建强制注入 `MACOSX_DEPLOYMENT_TARGET=14.2`；这会让 release 模式的 proc-macro dylib 生成错误的 LINKEDIT string pool（`mis-aligned LINKEDIT string pool`），导致所有 derive 宏加载失败。`scripts/package-release.sh` 的解决方式是直接执行 `cargo build --release --bins --features tauri/custom-protocol`（Cargo 在该工具链上的默认 deployment target 本身已是 14.2，`otool -l` 可验证 `minos 14.2`），随后在临时目录按 Tauri 布局组装 `.app`、ad-hoc 签名、校验、打包成唯一 DMG 并清理旧安装包；临时 `.app` 不留在 `Release/`。Debug 构建与 `pnpm tauri dev` 不受影响。
2. **`pnpm selftest` 需要本地有 `ggml-tiny.bin`**：会优先使用数据目录 `models/ggml-tiny.bin`，也可通过 `SONORA_TEST_MODEL=/path/to/ggml-tiny.bin` 指定。脚本会临时用测试前端重建 debug 应用，备份并恢复你的应用数据（`library`、`settings.json`、`secrets.json` 与 `models/` 目录），并使用独立的 `com.sonora.selftest` 钥匙串命名空间，不会触碰真实密钥；测试结束后还原。模型下载地址：`https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-tiny.bin`。

## 工程结构

```
Sonora/
├─ src/                     React 19 + TypeScript + Vite 前端（纯 CSS 语义 token）
│  ├─ MiniRecorder.tsx      最小化时屏幕右上角的悬浮录音状态胶囊（独立 mini.html 入口）
│  ├─ components/           Sidebar、Wave（实时声纹 Canvas / 波形进度条）、Menu、Modal、ShortcutRecorder 等
│  ├─ views/                HomeView、RecordOverlay、DetailView、SettingsView、detail/*
│  ├─ lib/                  bridge（Tauri IPC ↔ Demo 适配器）、demo、shortcuts、format、types
│  ├─ hooks/                useAudioPlayer
│  └─ styles/               tokens / base / shell / components / home / record / detail / settings / mini
├─ mini.html                悬浮录音状态窗的独立轻量入口
├─ src-tauri/               Rust 后端（Tauri 2）
│  ├─ src/
│  │  ├─ capture.rs         外部 / 内部音频采集（内建麦克风优先）、双流软件混音、电平、实时预览
│  │  ├─ audio.rs           WAV 流式读写、波形、麦克风增强（低切 / 自动增益 / 软限幅）、混音、导入解码
│  │  ├─ transcribe.rs      whisper-rs 本地转写（Metal、模型缓存、简体转换、静音过滤）+ 云端转写
│  │  ├─ agent.rs           14 个平台预设 + Anthropic / Gemini / OpenAI 兼容 / CLI 客户端
│  │  ├─ minutes.rs         模板、分块、JSON 约束、容错解析与回退、Markdown
│  │  ├─ jobs.rs            串行处理管线、事件推送、失败恢复
│  │  ├─ mini.rs            悬浮录音状态窗的按需创建、右上角定位与自动销毁监控
│  │  ├─ export.rs          独立 HTML 纪要网页（内联 CSS/JS，零外部依赖）
│  │  ├─ model_manager.rs   模型下载/取消/删除
│  │  ├─ shortcuts.rs       全局快捷键注册回滚、录制暂停
│  │  ├─ menu.rs            原生菜单、托盘、窗口显示/隐藏
│  │  ├─ store.rs / settings.rs / secrets.rs / state.rs
│  │  └─ commands.rs        Tauri 命令入口
│  ├─ capabilities/         Tauri 权限（dialog、clipboard、window dragging，含 recorder-mini 窗口）
│  ├─ Info.plist            麦克风 / 音频采集 / 屏幕录制用途说明
│  └─ icons/                应用图标与托盘模板图标
├─ scripts/
│  ├─ qa.mjs                浏览器端 UI 行为 + 截图 QA
│  ├─ selftest/             真实 Tauri WebView 内的 IPC 端到端自测
│  └─ package-release.sh    可复现的 Release 打包脚本
├─ docs/                    设计说明、验证记录、界面截图
└─ Release/                 构建产物（已加入 .gitignore，保留在本地交付）
```

## 验证与已知限制

详见 [docs/VERIFICATION.md](docs/VERIFICATION.md)。摘要：

- Rust：47 个单元测试通过，`cargo clippy --all-targets -- -D warnings` 通过。
- 真实 Tauri 应用 IPC 自测：bootstrap、设置保存、Agent 测试连接 / 模型列表、音频导入 → 本地 Whisper → JSON 纪要 → 勾选行动项 → 导出 HTML/Markdown → 重命名 → 换风格重生成 → 校对转写 → 快捷键注册/冲突 → 模型取消下载 → 删除 → 事件与 asset 音频流全部通过（对照本地 mock Agent）。
- 真实 Release 应用：启动、系统声音录制 76 秒（实时预览 → 最终转写 → 命令行 Agent 纪要 → 详情渲染）、通过原生文件面板导入 17.5 秒中文语音、Tiny 模型本地转写与导出均已实测；测试中发现的「长静音段幻觉」与「自动检测下输出繁体」已修复并在真实录音 WAV 上回归。
- 真实应用悬浮录音状态窗联调：录制中最小化主窗口后，屏幕右上角按工作区坐标出现悬浮胶囊；实测暂停（计时冻结、状态变为已暂停）、继续、返回主窗口、在悬浮窗直接完成录音，以及完成后主窗口恢复时自动进入对应纪要/转写详情；悬浮窗在返回或结束后销毁，不常驻占内存。
- 真实应用新录音链路联调：外部音频录制 26 秒（内建麦克风 + 自动增益，16 kHz 单声道 16-bit，837 KB，约 32 KB/s，峰值 0.49 未削波，Base 本地转写成功）；内部音频 + 麦克风混音录制 31 秒（两条采集流独立读取后软件混音，991 KB，无采集异常，Base 本地转写成功）；设置中关闭顶部状态栏图标后菜单栏图标消失、关闭 Dock 图标后进程切换为后台模式（`background only = true`）且重新开启后恢复，配置均自动保存。
- 浏览器 QA：107/107 项行为断言通过、0 控制台错误；覆盖浅/深色、空状态 / 未配置引导、1040×680 窄窗、来源仅保留外部 / 内部音频两张卡、内部音频默认混入麦克风、菜单栏与 Dock 开关，纪要详细页的富文本复制，以及悬浮录音胶囊的计时、暂停 / 继续与完成状态；截图见验证文档。

**已知限制**

- 真实的第三方云端 API（DeepSeek、Claude、Gemini 等）未用真实密钥调用；协议正确性由本地 mock 测试覆盖，请在设置内用「测试连接」验证你的账号与模型。云端转写同理。
- **内部音频**改为采集整台电脑的系统输出（不再提供单应用隔离选择），因此腾讯会议、腾讯视频与其它同时发声的应用都会被录进同一条内部音轨。首次采集需在系统设置中授予「屏幕与系统录音」与「麦克风」权限。使用扬声器外放且同时开启「录入我的麦克风」时，麦克风可能再次拾取外放声音形成轻微回声/重复；如只需要会议内部声音可关闭该开关，或佩戴耳机。
- **外部音频**固定优先使用内建麦克风，未提供手动切换外接 / USB 输入设备的选项；文件规格固定为 16 kHz 单声道 PCM16 WAV（约 1.9 MB/分钟），兼顾离线识别与体积，不录制高采样率立体声。
- 本地中文模型的公开字错率以 FunASR 的对比数据为参考。正式使用时的识别效果取决于麦克风、会议音质、口音和术语。
- 当前 Release 仅提供 Apple Silicon（arm64）、ad-hoc 签名、未公证，不含自动更新。由于 ad-hoc 签名在重新构建后会变化，更新安装新构建后首次读取已保存的 API Key 时，macOS 可能弹出钥匙串访问确认；选择「始终允许」并输入登录密码即可，Key 本身不会丢失。
- 浏览器 `pnpm dev` 直接打开时是**演示模式**（内存示例数据 + 模拟管线），仅用于预览与 UI 走查；真实功能通过安装 `Release/Sonora-0.1.1-macOS-arm64.dmg` 中的 `Sonora.app` 或运行 `pnpm tauri dev` 使用。

## 设计参考

- Apple Human Interface Guidelines（macOS、侧边栏、键盘快捷键、生成式 AI、材质、按钮、颜色、排版、布局）：语义色 token 均按 WCAG 对比度计算（正文/元信息 ≥ 4.5:1），玻璃只用于侧边栏 / 浮层 / Toast 等功能层。
- 微信输入法 AI 录音笔：「开始录音 → 总结」两步、实时转写预览、自动去口语与纠错、交互式可分享纪要网页。
- 同目录的 FlashNote：纪要模板与分块 map-reduce 思路、严格 JSON/容错解析、「只做必要功能」的克制。
