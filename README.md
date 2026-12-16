<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://shieldcn.dev/header/graph.svg?title=zcode-reasoning-level-probe&subtitle=Probe+and+align+ZCode+model+reasoning+effort+levels&align=left&mode=dark" />
    <img alt="zcode-reasoning-level-probe" src="https://shieldcn.dev/header/graph.svg?title=zcode-reasoning-level-probe&subtitle=Probe+and+align+ZCode+model+reasoning+effort+levels&align=left&mode=light" />
  </picture>
</p>

<p align="center">
  <a href="LICENSE"><img alt="License AGPL-3.0" src="https://shieldcn.dev/github/license/Hello-Moeka/zcode-reasoning-level-probe.svg?variant=secondary" /></a>
  <a href="reasoning-level-probe/SKILL.md"><img alt="Skill reasoning-level-probe" src="https://shieldcn.dev/badge/Skill-reasoning--level--probe-52525b.svg?variant=secondary" /></a>
  <a href="#触发条件"><img alt="Target ZCode" src="https://shieldcn.dev/badge/Target-ZCode-52525b.svg?variant=secondary" /></a>
  <a href="#环境要求与文件结构"><img alt="Runtime Node.js 18+" src="https://shieldcn.dev/badge/Runtime-Node.js%2018%2B-52525b.svg?variant=secondary" /></a>
</p>

<p align="center">
  实测 ZCode 各模型在后端 API 上真实支持的 <code>reasoning_effort</code> 思考档位，并可选将 <code>~/.zcode/v2/config.json</code> 中的 <code>reasoning.variants</code> 与实际行为对齐。
</p>

<p align="center">
  <a href="#触发条件">触发条件</a> ·
  <a href="#探测原理">探测原理</a> ·
  <a href="#快速使用">快速使用</a> ·
  <a href="#输出与判定">输出与判定</a> ·
  <a href="#修正逻辑">修正逻辑</a> ·
  <a href="#已知陷阱">已知陷阱</a> ·
  <a href="#环境要求与文件结构">环境与回滚</a>
</p>

> [!NOTE]
> `~/.zcode/v2/config.json` 里的 `reasoning.variants` 只是客户端 UI 声明，模型真正支持哪些档位由上游 API 决定。配置中常见的 `off` 在多数非 OpenAI API 中不被识别，`max` 可能触发 HTTP 400 报错，而未声明 `reasoning` 块的模型也可能实际支持思考。

---

## 触发条件

本 Skill（[`reasoning-level-probe/SKILL.md`](reasoning-level-probe/SKILL.md)）仅在**同时满足以下三个条件**时触发：

1. **明确的探测 / 验证动词**：`验证` / `探测` / `测试` / `确认` / `probe` / `verify` / `test`（仅出现“看 / 检查 / 配置”不触发）。
2. **明确的 ZCode 模型配置上下文**：如 `zcode 的模型`、`config.json 里的`、`zcode models`。
3. **主题为思考档位 / 推理级别**：如 `思考档位`、`reasoning 级别`、`reasoning_effort 支持哪些档`、`thinking levels`。

<details>
<summary>触发示例与不触发边界</summary>

- **会触发**：
  - `"验证 zcode 模型的思考档位是否可用"`
  - `"探测 zcode 配置的 reasoning 级别"`
  - `"测试 zcode 里每个模型 reasoning_effort 支持哪些档"`
  - `"probe reasoning levels for zcode models"`
  - `"确认 zcode config 的思考级别配置对不对"`
- **不会触发**：
  - 概念性提问（如 `"reasoning 是谁决定的"`、`"思考级别是什么"`）
  - 仅列出或查看配置（如 `"把配置列出来"`、`"show me the config"`）
  - 缺乏明确探测/验证意图的通用模型配置讨论
  - 手动修改单个模型的 `reasoning` 配置（直接编辑 JSON 即可）

</details>

---

## 探测原理

[`probe.mjs`](reasoning-level-probe/scripts/probe.mjs) 采用三阶段流程对配置中的模型逐一核验（跨 provider 并行，同 provider 内串行并加请求间隔以防限流）：

| 阶段 | 方法 | 核心逻辑与判定依据 |
| --- | --- | --- |
| **1. 解析 config** | 读取 `~/.zcode/v2/config.json` | 提取每个 `provider → model` 的 `name`、`kind`、`baseURL`、`apiKey` 与现有 `reasoning` 块；跳过无 `apiKey` 的 OAuth / 内置 provider（如 `builtin:zai*`、`builtin:bigmodel*`）。 |
| **2. 传非法值** | 发送 `reasoning_effort: "xxx"` | 向 `{baseURL}/chat/completions` 发请求（`max_tokens: 50`）。若返回 **HTTP 400** 并含 `must be one of: ...` 等枚举报错，提取 API 自报列表（最权威）；若返回 **HTTP 200**，标记为不校验并进入阶段 3。 |
| **3. 遍历实测** | 逐档发送实测请求 | 依次测试 `null`（不带参数基线）、`none`、`off`、`minimal`、`low`、`medium`、`high`、`xhigh`、`max`（`max_tokens: 200`，间隔 1.5s），统计 `reasoning_content` / `reasoning` / `thinking` 长度与 `reasoning_tokens`。 |

---

## 快速使用

在 ZCode 环境中请使用**绝对路径**调用 [`scripts/probe.mjs`](reasoning-level-probe/scripts/probe.mjs)（纯 Node.js 实现，零第三方依赖，默认 dry-run 不修改任何文件）：

```bash
# 1. 只探测（不改 config.json）
node "<skill-dir>/scripts/probe.mjs" probe

# 2. 探测并修正 config.json（写入前自动备份，必须显式带 --yes）
node "<skill-dir>/scripts/probe.mjs" probe --apply --yes

# 3. 仅探测指定 provider（按 provider ID 或名称过滤，逗号分隔）
node "<skill-dir>/scripts/probe.mjs" probe --only sophnet,ollama

# 4. 输出原始 JSON 数组（供 Agent 或脚本解析）
node "<skill-dir>/scripts/probe.mjs" probe --json
```

<details>
<summary>CLI 子命令与参数说明</summary>

| 参数 | 说明 |
| --- | --- |
| `probe` | 默认子命令，执行三阶段探测并打印人类可读报告。 |
| `--apply` | 将探测建议写入 `~/.zcode/v2/config.json`（写入前自动备份为 `config.json.bak.<timestamp>`）。 |
| `--yes` | 与 `--apply` 配合使用，确认执行写回；缺少 `--yes` 时脚本退出且不修改文件。 |
| `--only <list>` | 逗号分隔的 provider 过滤条件（匹配 provider ID 子串或名称忽略大小写子串）。 |
| `--json` | 将完整探测结果数组以格式化 JSON 输出到标准输出。 |

</details>

---

## 输出与判定

### 输出格式示例

阶段 2 直接拿到 API 自报枚举时的输出格式（与 [`SKILL.md`](reasoning-level-probe/SKILL.md) 一致）：

```text
--- SophNet | DeepSeek-V4-Pro (id: deepseek-v4-pro) ---
  当前配置: ["off","high","max"] (default=max)
  阶段2 [传非法值]: HTTP 400 → API 自报支持: low, medium, high, xhigh, max
  建议: variants=["low","medium","high","xhigh","max"] default=high (置信度:high)
```

<details>
<summary>阶段 3 遍历实测输出示例（含生效 / 关闭 / 基线标记）</summary>

```text
--- 哈基流动 | zai-org/GLM-5.2 (id: zai-org/GLM-5.2) ---
  当前配置: ["none","minimal","low","medium","high","xhigh","max"] (default=medium)
  阶段2 [传非法值]: HTTP 200 → 不校验,进入遍历实测
  阶段3 [遍历实测]:
    [null    ] rContent=391   rTokens=104   ⚠️空
    [none    ] rContent=0     rTokens=0     🔒关闭
    [off     ] rContent=232   rTokens=63    ✅生效
    [minimal ] rContent=0     rTokens=0     🔒关闭
    [low     ] rContent=214   rTokens=70    ✅生效
    [medium  ] rContent=197   rTokens=61    ✅生效
    [high    ] rContent=173   rTokens=56    ✅生效
    [xhigh   ] rContent=228   rTokens=76    ✅生效
    [max     ] rContent=304   rTokens=91    ✅生效
  → 生效档位: off, low, medium, high, xhigh, max
  → 关闭档位: none, minimal
  建议: variants=["none","minimal","low","medium","high","xhigh","max"] default=medium (置信度:medium)
```

</details>

### 判定规则与关闭档位约定

| 探测信号 | 判定结论 |
| --- | --- |
| 阶段 2 返回 400 + `must be one of: ...` | API 自报支持列表 —— 置信度 `high`，直接采用 |
| 阶段 2 返回 200 | API 不校验参数 → 进入阶段 3 遍历实测 |
| 阶段 3：`rContent > 0` 或 `rTokens > 0` | `✅生效` —— 该档位实际产生思考内容 |
| 阶段 3：`rContent = 0` 且 `rTokens = 0`（HTTP 200） | `🔒关闭` —— 该档位可真正关闭思考 |
| 阶段 3：各档位 `rContent` 几乎无变化 | API 可能完全忽略 `reasoning_effort`（标记为“参数可能被忽略”） |
| `off` 产生非零思考 | 该 API 不识别 `off`，应使用 `none` 关闭思考 |

> [!TIP]
> **关闭档位约定**：`none` 是非 OpenAI API 通用的“关闭思考”档位；`off` 仅在 OpenAI 原生系被识别，其余 API 多半会忽略 `off` 并继续思考；`minimal` 在部分 API（如 SophNet GLM）中表示极低档思考，在另一些 API 中表现等同于 `none`；`kind: "anthropic"` 的内置 provider 使用 `enabled` / `off` 且走 OAuth，脚本会整体跳过。

---

## 修正逻辑

使用 `--apply --yes` 写回时，脚本按以下规则处理每个模型：

1. **自动备份**：先将 `~/.zcode/v2/config.json` 复制备份为 `~/.zcode/v2/config.json.bak.<timestamp>`。
2. **生成 `variants`**：
   - `kind: "anthropic"` 或无 `apiKey`（OAuth / 内置 provider）→ **跳过**，保留原配置。
   - 阶段 2 获取到 API 自报列表 → 直接作为 `variants`（置信度 `high`）。
   - 阶段 3 遍历实测 → 合并关闭档位与生效档位并去重，同时剔除不通用的 `off`、优先保留 `none`（置信度 `medium`）。
   - 请求超时、上游不可用或对 `reasoning_effort` 完全无响应 → **跳过**，不覆盖已有配置。
   - 若实测发现各档位无差异（参数可能被忽略）→ 标记“参数可能被忽略”；按 Skill 规范提醒人工核验或采用保守档位 `["none","low","medium","high","max"]`。
3. **选择 `defaultVariant`**：按 `medium` → `high` → `variants` 列表中位数的优先级自动选择。
4. **安全写回**：以 2 空格缩进写入 `config.json`，仅更新 `reasoning` 块的 `enabled: true`、`variants` 和 `defaultVariant`，不删除已有 `reasoning` 块。

> [!IMPORTANT]
> **应用后校验清单**：
> 1. 向用户展示脚本输出的变更明细（哪些模型从旧 `variants` 变更为新 `variants`）。
> 2. 确认备份文件路径，以便随时回滚。
> 3. **重启 ZCode 客户端**（客户端启动时缓存配置，重启后 UI 才会刷新）。
> 4. 可再次执行一次只读 `probe`（不加 `--apply`），确认配置与探测结果一致。

---

## 已知陷阱

| # | 陷阱 | 说明 |
| --- | --- | --- |
| 1 | `off` 不是通用关闭档位 | 多数非 OpenAI API 使用 `none`；配置里的 `off` 会被忽略导致 UI “关闭思考”无效，脚本会过滤 `off` 并保留 `none`。 |
| 2 | “不校验” ≠ “全支持” | 部分 API 对任意 `reasoning_effort` 都返回 200 但实际忽略参数，各档思考量无明显变化，需结合遍历结果判别。 |
| 3 | 部分档位被接受但零思考 | 如 SophNet 的 `DeepSeek-V4-Flash` 接受 `low` / `max` 返回 200 但 `rContent=0`，只有遍历实测能识别此类“空档”。 |
| 4 | `agnes-2.0-flash` 反直觉行为 | 不传 `reasoning_effort`（`null` 基线）时输出思考，传入任何档位（含 `none`）反而关闭思考，不应为其配置 `reasoning`。 |
| 5 | OAuth / 内置 provider 无法探测 | `apiKey` 为空的内置 provider（如 `builtin:zai*`、`builtin:bigmodel*`）走 OAuth 认证，脚本自动跳过且不修改其 `enabled`/`off` 配置。 |
| 6 | 修改后必须重启 ZCode | ZCode 客户端仅在启动时读取配置缓存，写入 `config.json` 后需重启才能在界面生效。 |
| 7 | 上游不稳定导致探测失败 | 部分上游频繁返回 502 / 503 / 超时，脚本会标记“探测失败”并在 `--apply` 时跳过，避免用残缺结果覆盖正确配置。 |

---

## 环境要求与文件结构

- **运行环境**：Node.js 18+（ES Module `.mjs`，无第三方 npm 依赖），存在 `~/.zcode/v2/config.json`，且待探测 provider 配有有效 `apiKey`。
- **回滚方式**：

```bash
# 查看历史备份
ls ~/.zcode/v2/config.json.bak.*

# 恢复指定备份
cp ~/.zcode/v2/config.json.bak.<timestamp> ~/.zcode/v2/config.json
```

- **仓库结构**：

```text
.
├── README.md
├── LICENSE
└── reasoning-level-probe/
    ├── SKILL.md                  # Skill 定义：触发条件、使用说明、判定规则与陷阱
    └── scripts/
        └── probe.mjs             # 三阶段探测与 config.json 修正脚本
```

---

## 许可证

本项目基于 [AGPL-3.0](LICENSE) 许可证开源。
