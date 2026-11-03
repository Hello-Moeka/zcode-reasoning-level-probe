# zcode-reasoning-level-probe

验证 ZCode 配置的每个模型实际支持哪些思考（reasoning）档位，并可选地把 `~/.zcode/v2/config.json` 里的 `reasoning.variants` 修正到与 API 实际行为对齐。

`config.json` 里的档位只是 UI 声明，写什么界面就显示什么；模型是否真支持某个档位由后端 API 决定。配置里写了 `off`，多数非 OpenAI API 根本不认；写了 `max`，某些 API 直接 400 报错；没写 `reasoning` 块的模型，也可能其实支持思考。

<p align="center">
  <img src="./assets/readme/hero.svg" width="100%" alt="三阶段 reasoning 档位探测：读取配置、解析 API 自报列表、遍历验证参数是否实际生效。">
</p>

## 探测原理（三阶段）

| 阶段 | 方法 | 判定依据 |
| --- | --- | --- |
| 1 解析 config | 读 `~/.zcode/v2/config.json`，提取各 provider 下的模型与现有 reasoning 配置，跳过无 apiKey 的 OAuth provider | — |
| 2 传非法值 | 对每个模型发 `reasoning_effort: "xxx"`，从 400 报错信息里提取 API 自报的合法取值列表 | 最权威：API 主动告诉你支持哪些 |
| 3 遍历实测 | 对“不校验”（传非法值返回 200）的模型，遍历全部候选档位，看 `reasoning_content` 长度与 `reasoning_tokens` 是否随档位变化 | 是否实际生效 |

判定规则：阶段 2 返回 400 且带取值列表，直接采用；阶段 2 返回 200 则进入遍历；某档位 `reasoning_content > 0` 或 `reasoning_tokens > 0` 为生效档，返回 200 但两者为零为关闭档；所有档位思考几乎不变说明 API 可能完全忽略该参数。

## 使用

只探测（不改 config）：

```bash
node "C:/Users/Moeka/.zcode/skills/reasoning-level-probe/scripts/probe.mjs" probe
```

输出每个模型的当前配置、探测方法、实测支持档位与修改建议。

探测并修正 config：

```bash
node "C:/Users/Moeka/.zcode/skills/reasoning-level-probe/scripts/probe.mjs" probe --apply --yes
```

自动备份 `config.json` → `config.json.bak.<timestamp>`，再按探测结果写回 `reasoning.variants` / `defaultVariant`。

限定 provider：

```bash
node "C:/Users/Moeka/.zcode/skills/reasoning-level-probe/scripts/probe.mjs" probe --only sophnet,ollama
node "C:/Users/Moeka/.zcode/skills/reasoning-level-probe/scripts/probe.mjs" probe --only cerebus
```

JSON 输出（便于程序解析）：

```bash
node "C:/Users/Moeka/.zcode/skills/reasoning-level-probe/scripts/probe.mjs" probe --json
```

## 输出示例

```text
--- 哈基流动 | zai-org/GLM-5.2 (id: zai-org/GLM-5.2) ---
  当前配置: ["none","minimal","low","medium","high","xhigh","max"] (default=medium)
  阶段2 [传非法值]: HTTP 200 → 不校验,进入遍历实测
  阶段3 [遍历实测]:
    [null    ] rContent=391   rTokens=104   空
    [none    ] rContent=0     rTokens=0     关闭
    [off     ] rContent=232   rTokens=63    生效
    [minimal ] rContent=0     rTokens=0     关闭
    [low     ] rContent=214   rTokens=70    生效
    [medium  ] rContent=197   rTokens=61    生效
    [high    ] rContent=173   rTokens=56    生效
    [xhigh   ] rContent=228   rTokens=76    生效
    [max     ] rContent=304   rTokens=91    生效
  → 生效档位: off, low, medium, high, xhigh, max
  → 关闭档位: none, minimal
```

标记含义：生效为该档位产生思考内容；关闭为返回 200 但思考内容为零；空为无参数基线。

## 修正逻辑

`--apply --yes` 时：备份后按模型处理——anthropic kind 跳过；阶段 2 拿到 API 自报列表直接用；遍历结果合并关闭与生效档位并剔除不通用的 `off`；完全无响应跳过不覆盖；参数被忽略时保守配置 `["none","low","medium","high","max"]`。`defaultVariant` 优先 `medium` → `high` → 中位数；只更新 `variants` / `defaultVariant` / `enabled`，不删已有 reasoning 块，不动 OAuth provider。

## 已知陷阱

| # | 陷阱 | 说明 |
| --- | --- | --- |
| 1 | `off` 不是通用关闭档位 | 多数非 OpenAI API 用 `none`；`off` 只在 OpenAI 原生系被识别 |
| 2 | “不校验”不等于“全支持” | 有些 API 接受任何值但参数完全没效果 |
| 3 | 部分档位被接受但零思考 | 如 DeepSeek-V4-Flash 的 `low` / `max` 返回 200 但内容为零 |
| 4 | agnes-2.0-flash 反直觉 | 传任何值反而关闭思考，不发参数时才有思考，不应配置 reasoning |
| 5 | OAuth provider 无法探测 | 无 apiKey，走 OAuth，脚本跳过 |
| 6 | 修改后需重启 ZCode | 客户端启动时缓存配置 |
| 7 | 上游不稳 | 部分 provider 频繁 502 / 超时，标记失败并跳过 |

## 文件结构与环境

```text
reasoning-level-probe/
├── SKILL.md          # skill 定义：触发条件、使用说明、判定规则、陷阱
└── scripts/
    └── probe.mjs     # 探测脚本（Node，无第三方依赖）
```

需要 Node.js 18+（`.mjs` ES module），`~/.zcode/v2/config.json` 存在，待探测 provider 有有效 `apiKey`。

回滚：

```bash
# 查看备份
ls ~/.zcode/v2/config.json.bak.*

# 恢复
cp ~/.zcode/v2/config.json.bak.<timestamp> ~/.zcode/v2/config.json
```

## 许可证

AGPL-3.0，详见 [LICENSE](LICENSE)。
