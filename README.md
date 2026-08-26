# ZCode 模型思考等级测试 Skill

验证 ZCode 配置的每个模型实际支持哪些思考(reasoning)档位,并可选地修正 `~/.zcode/v2/config.json` 中的 `reasoning.variants` 使其与 API 实际行为对齐。

## 为什么需要这个 skill

ZCode 的 `config.json` 里每个模型的 `reasoning.variants` 只是 UI 声明 —— 写什么档位,界面就显示什么档位。但**模型是否真的支持某个档位,由后端 API 决定**,与配置无关:

- 配置里写了 `off` → 多数非 OpenAI API 不认这个值,点"关闭思考"无效
- 配置里写了 `max` → 某些 API 不支持,请求直接 400 报错
- 配置里没写 `reasoning` 块 → 模型可能其实支持思考,但界面没有开关

这个 skill 通过**发送真实请求**来探测每个模型实际支持的档位,然后把配置修正到与 API 对齐。

## 探测原理(三阶段)

| 阶段 | 方法 | 判定依据 |
|---|---|---|
| 1 解析 config | 读取 `~/.zcode/v2/config.json`,提取所有 provider 下的 model + 现有 reasoning 配置,跳过无 apiKey 的 OAuth provider | — |
| 2 传非法值 | 对每个模型发 `reasoning_effort: "xxx"`,从 400 报错信息里提取 API 自报的合法取值列表 | 最权威:API 主动告诉你支持哪些 |
| 3 遍历实测 | 对"不校验"(传非法值返回 200)的模型,遍历 `none/off/minimal/low/medium/high/xhigh/max` 全部候选档位,检查返回的 `reasoning_content` 长度和 `reasoning_tokens` 是否随档位变化 | 实际生效与否 |

### 判定规则

- **阶段 2 返回 400 + "must be one of" / "Input should be" / "valid levels"** → 解析报错里的取值列表,这是 API 自报的支持档位,置信度最高
- **阶段 2 返回 200** → API 不校验,进入阶段 3 遍历
- **阶段 3 某档位 `reasoning_content > 0` 或 `reasoning_tokens > 0`** → 该档位生效(产生思考)
- **阶段 3 某档位返回 200 但 `reasoning_content = 0` 且 `reasoning_tokens = 0`** → 该档位是"关闭思考"档位
- **阶段 3 所有档位思考内容几乎不变** → API 可能完全忽略 `reasoning_effort` 参数

## 使用方法

### 只探测(不修改 config)

```bash
node "C:/Users/Moeka/.zcode/skills/reasoning-level-probe/scripts/probe.mjs" probe
```

输出每个模型的:当前配置、探测方法、实测支持档位、建议修改。

### 探测并修正 config

```bash
node "C:/Users/Moeka/.zcode/skills/reasoning-level-probe/scripts/probe.mjs" probe --apply --yes
```

自动备份 `config.json` → `config.json.bak.<timestamp>`,然后基于探测结果写入修正后的 `reasoning.variants` / `defaultVariant`。

### 限定 provider

```bash
node "C:/Users/Moeka/.zcode/skills/reasoning-level-probe/scripts/probe.mjs" probe --only sophnet,ollama
node "C:/Users/Moeka/.zcode/skills/reasoning-level-probe/scripts/probe.mjs" probe --only cerebras
```

### JSON 输出(便于程序解析)

```bash
node "C:/Users/Moeka/.zcode/skills/reasoning-level-probe/scripts/probe.mjs" probe --json
```

## 输出示例

```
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

标记含义:
- ✅生效 — 该档位产生思考内容
- 🔒关闭 — 该档位返回 200 但思考内容为零(真正关闭思考)
- ⚠️空 — 无 `reasoning_effort` 参数的基线,或档位不产生思考

## 修正逻辑

`--apply --yes` 时:

1. **备份** `config.json` → `config.json.bak.<timestamp>`
2. 对每个模型基于探测结果:
   - **anthropic kind** → 跳过(保持 `enabled`/`off`,需 OAuth 无法探测)
   - **阶段 2 拿到 API 自报关别** → 直接用作 `variants`
   - **阶段 3 遍历实测** → 合并关闭档位 + 生效档位,剔除 `off`(不通用,改用 `none`)
   - **完全无响应**(超时/上游不可用) → 跳过,不覆盖
   - **所有档位思考不变**(参数被忽略) → 保守配置 `["none","low","medium","high","max"]` 并标注
3. **defaultVariant**:优先 `medium` → `high` → 中位数
4. 只更新 `variants`/`defaultVariant`/`enabled`,不删除已有 reasoning 块,不动 OAuth provider

## 已知陷阱

| # | 陷阱 | 说明 |
|---|---|---|
| 1 | `off` 不是通用关闭档位 | 多数非 OpenAI API 用 `none`。`off` 只在 OpenAI 原生系被识别;其他 API 会忽略 `off`,思考照常进行 |
| 2 | "不校验"≠"全支持" | 有些 API 接受任何值不报错,但参数完全没效果(思考内容不随档位变化) |
| 3 | 部分档位被接受但空思考 | 如 DeepSeek-V4-Flash 的 `low`/`max` 返回 200 但 `rContent=0`,虽然报错列表里包含它们 |
| 4 | agnes-2.0-flash 反直觉 | 传任何 `reasoning_effort` 值反而关闭思考;不发参数时才有思考。不应配置 reasoning |
| 5 | OAuth provider 无法探测 | `builtin:zai*`/`builtin:bigmodel*` 无 apiKey,走 OAuth,脚本跳过 |
| 6 | 修改后需重启 ZCode | 客户端启动时缓存配置,`--apply` 后需重启才能在 UI 看到新档位 |
| 7 | 上游不稳 | 部分.provider(如老王)频繁 502/超时,脚本会标记"探测失败"并跳过,不覆盖现有配置 |

## 文件结构

```
reasoning-level-probe/
├── SKILL.md          # skill 定义(触发条件、使用说明、判定规则、陷阱)
└── scripts/
    └── probe.mjs     # 探测脚本(Node,无第三方依赖)
```

## 环境要求

- [Node.js](https://nodejs.org/) 18+ (脚本用 `.mjs` ES module)
- `~/.zcode/v2/config.json` 存在且含 provider 配置
- 待探测的 provider 需有有效的 `apiKey`(OAuth provider 会被跳过)

## 触发条件

作为 ZCode skill 使用时,需**同时满足三个条件**才会自动触发:

1. **明确动词**:验证 / 探测 / 测试 / 确认 / probe / verify / test
2. **ZCode 上下文**:指向 ZCode 的模型配置(如"zcode 的模型""config.json 里的")
3. **思考档位主题**:reasoning 级别 / 思考档位 / reasoning_effort 支持哪些级别

也可以直接运行脚本,不依赖 skill 触发。

## 回滚

```bash
# 查看备份
ls ~/.zcode/v2/config.json.bak.*

# 恢复
cp ~/.zcode/v2/config.json.bak.<timestamp> ~/.zcode/v2/config.json
```

## 许可证

本项目基于 [AGPL-3.0](LICENSE) 协议开源。
