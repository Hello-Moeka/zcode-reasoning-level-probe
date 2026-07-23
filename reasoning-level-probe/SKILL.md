---
name: reasoning-level-probe
description: Probe and verify which reasoning effort levels each ZCode-configured model actually supports, then optionally fix the reasoning variants in config.json to match. Trigger ONLY when all three are present — (1) an explicit probe/verify/test verb (验证/探测/测试/确认/probe/verify/test), (2) explicit ZCode model config context (zcode 的模型/config.json 里的/zcode models), and (3) the subject is reasoning effort levels or thinking tiers (思考档位/reasoning 级别/reasoning_effort 支持哪些档/thinking levels). e.g. "验证 zcode 模型的思考档位是否可用", "探测 zcode 配置的 reasoning 级别", "测试 zcode 里每个模型 reasoning_effort 支持哪些档", "probe reasoning levels for zcode models", "确认 zcode config 的思考级别配置对不对". Do NOT trigger on conceptual questions ("reasoning 是谁决定的"), listing/showing config ("把配置列出来"), or generic model config discussion without an explicit verify+probe intent toward reasoning levels.
---

# Reasoning Level Probe

Verify which `reasoning_effort` levels each ZCode-configured model actually supports at the API level, and optionally correct the `reasoning.variants` in `~/.zcode/v2/config.json` to match reality.

ZCode's config declares `reasoning.variants` per model, but those are just UI declarations — the real support is decided by each provider's API. This skill sends real requests to discover what each API actually accepts, then aligns the config.

## When to use this skill

Use it **only** when the user explicitly wants to **verify / probe / test** the reasoning levels of **ZCode's configured models** against their backing APIs. All three conditions must be present:

1. **Explicit probe verb** — 验证 / 探测 / 测试 / 确认 / probe / verify / test (not 看 / 检查 / 配置 alone)
2. **ZCode model context** — references ZCode's model config (zcode 的模型, config.json, zcode models, etc.)
3. **Reasoning levels subject** — the topic is thinking tiers / reasoning effort levels / 思考档位 / reasoning 级别

**Don't use it** for:
- Conceptual questions ("reasoning 是谁决定的", "思考级别是什么")
- Listing or showing the current config ("把配置列出来", "show me the config")
- Generic model config edits without a probe/reasoning-levels intent
- Configuring a single model's reasoning by hand (just edit the JSON)

## File layout

- ZCode config: `~/.zcode/v2/config.json` — a top-level `provider` object keyed by id.
  - Each provider has `name`, `kind` (`anthropic` | `openai-compatible`), `options.apiKey`, `options.baseURL`, and a `models` map.
  - Each model entry may have a `reasoning` block: `{ enabled: true, variants: [...], defaultVariant: "..." }`.
  - Providers with empty `apiKey` are OAuth/builtin (e.g. `builtin:zai*`, `builtin:bigmodel*`) — they cannot be probed and are skipped.
- Probe script: `scripts/probe.mjs` (this skill's helper, invoked by absolute path).

## How to run

**Probe only (no changes, dry-run):**

```bash
node "C:/Users/Moeka/.zcode/skills/reasoning-level-probe/scripts/probe.mjs" probe
```

Prints a per-model table: current config variants, probe method used, detected supported levels, and a suggested config.

**Probe and apply fixes:**

```bash
node "C:/Users/Moeka/.zcode/skills/reasoning-level-probe/scripts/probe.mjs" probe --apply --yes
```

Backs up `config.json` to `config.json.bak.<timestamp>`, then writes corrected `reasoning.variants` / `defaultVariant` for each model based on probe results.

**Filter to specific providers:**

```bash
node "C:/Users/Moeka/.zcode/skills/reasoning-level-probe/scripts/probe.mjs" probe --only sophnet,ollama
```

**Output raw JSON (for agent parsing):**

```bash
node "C:/Users/Moeka/.zcode/skills/reasoning-level-probe/scripts/probe.mjs" probe --json
```

Always invoke via absolute path; relative paths won't resolve from inside ZCode. The script runs Node with no dependencies.

## What the script does

Three stages, matching the verification workflow:

### Stage 1 — Parse config

Reads `~/.zcode/v2/config.json`, extracts every `provider → model` pair with its current `reasoning` block. Skips entries with an empty `apiKey` (OAuth/builtin providers — they have no key to send).

### Stage 2 — Invalid-value probe

For each model, sends a chat completion request with `reasoning_effort: "xxx"` (an illegal value). Two outcomes:

- **HTTP 400** with an error message containing `must be one of: 'a', 'b', ...` — the API self-reports its supported levels. This is the most authoritative source. The script regex-extracts the list.
- **HTTP 200** — the API does not validate `reasoning_effort`; it silently accepts any value. The model is flagged for Stage 3.

### Stage 3 — Sweep test (for non-validating models)

For models that accepted `"xxx"` without error, the script sweeps every candidate level: `null` (no param), `none`, `off`, `minimal`, `low`, `medium`, `high`, `xhigh`, `max`. For each it records:
- `reasoning_content` length (the thinking text returned)
- `reasoning_tokens` (from `usage.completion_tokens_details.reasoning_tokens`)

A level is **effective** if `reasoning_content > 0` or `reasoning_tokens > 0`. A level is a **close level** if it returns 200 with zero reasoning content/tokens (i.e. it truly disables thinking).

Requests are parallel across providers, serial within a provider (1.5s spacing) to avoid rate limits.

## Judgment rules

| Signal | Interpretation |
|---|---|
| Stage 2 returns 400 + `must be one of: ...` | API self-reported levels — highest confidence, use directly |
| Stage 2 returns 200 | API does not validate → run Stage 3 sweep |
| Stage 3: `rContent > 0` or `rTokens > 0` | Level is effective (produces thinking) |
| Stage 3: `rContent = 0` and `rTokens = 0`, HTTP 200 | Level is a close level (disables thinking) |
| Stage 3: all levels produce ~same `rContent` regardless of value | The API likely ignores `reasoning_effort` entirely — flag as "参数可能被忽略" |
| `off` produces non-zero reasoning | `off` is not recognized by this API — use `none` instead |

### Close-level conventions

- **`none`** is the universal "disable thinking" level for non-OpenAI APIs.
- **`off`** is only recognized by OpenAI-native APIs. Most other APIs treat `off` as an unknown value and ignore it (thinking stays on).
- **`minimal`** is an intermediate "very low" level on some APIs (e.g. SophNet GLM); on others it acts like `none`.
- **anthropic-kind providers** (Z.ai / BigModel builtins) use `enabled` / `off`, not `none` — and they require OAuth, so the script skips them entirely.

## Output

The human-readable output prints, per model:

```
--- SophNet | DeepSeek-V4-Pro (id: deepseek-v4-pro) ---
  当前配置: ["off","high","max"] (default=max)
  阶段2 [传非法值]: HTTP 400 → API 自报支持: low, medium, high, xhigh, max
  建议: variants=["low","medium","high","xhigh","max"] default=high (置信度:high)
```

For swept models, Stage 3 shows each level with a marker (✅生效 / 🔒关闭 / ⚠️空).

`--json` outputs the raw result array for programmatic parsing.

## Apply logic

When run with `--apply --yes`:

1. **Back up** `config.json` → `config.json.bak.<timestamp>`.
2. For each model, based on probe result:
   - **anthropic kind** → skip (keep existing `enabled`/`off`).
   - **Stage 2 got declared levels** → set `variants` to the API-reported list.
   - **Stage 3 sweep** → set `variants` to effective + close levels (drop `off`, prefer `none` for close).
   - **No response at all** (timeouts / upstream down) → skip that model.
   - **Sweep shows no level-dependent change** → flag as "参数可能被忽略" but still write a conservative `["none","low","medium","high","max"]`.
3. **defaultVariant**: prefer `medium`, then `high`, then the median of the variants list.
4. Writes the updated config with 2-space indentation.

The script does **not** delete existing `reasoning` blocks; it only updates `variants`, `defaultVariant`, and `enabled`. It never touches OAuth providers or `kind: "anthropic"` builtins.

## Pitfalls

### 1. `off` is not a universal close level

Most non-OpenAI APIs do not recognize `off`. They use `none`. If a config has `off` for a non-OpenAI model, the "disable thinking" toggle in the UI won't actually disable it — the API ignores `off` and thinking continues. The script replaces `off` with `none` where the API supports `none`.

### 2. "Does not validate" ≠ "supports everything"

Some APIs accept any `reasoning_effort` value without error (HTTP 200) but the parameter has no effect — the model thinks the same regardless. The sweep test detects this: if `rContent` barely changes across levels, the parameter is likely ignored. The script flags these but still writes a conservative config, since the levels are at least accepted without error.

### 3. Some levels are accepted but produce empty thinking

Example: DeepSeek-V4-Flash on SophNet accepts `low` and `max` (HTTP 200, no error) but returns `rContent=0` — the level is "accepted" yet produces no thinking. Only `medium`/`high`/`xhigh` actually work. The sweep test catches this; the invalid-value probe alone would not.

### 4. agnes-2.0-flash: passing reasoning_effort disables thinking

This model returns thinking content when no `reasoning_effort` is sent, but sending **any** value (including `none`) turns thinking off. Configuring reasoning levels for it is counterproductive. The script will detect this pattern (sweep shows `null` has reasoning, all levels have none) and flag it.

### 5. OAuth/builtin providers cannot be probed

Providers with `apiKey: ""` (e.g. `builtin:zai*`, `builtin:bigmodel*`) use ZCode's OAuth flow, not a static key. The script skips them. Their `reasoning` config (`enabled`/`off`) is correct for the anthropic API and should not be changed.

### 6. Restart ZCode after applying

The ZCode client caches config at startup. After `--apply`, the user must restart the client for the new `reasoning.variants` to appear in the UI.

### 7. Upstream instability

Some providers (e.g. 老王 / panel.65584809.xyz) frequently return 502/503/timeout. The script will report these as "探测失败" and skip them in apply mode — it won't overwrite a model's config with data it couldn't verify. Re-run the probe later when the upstream recovers.

## Verification checklist

After `probe --apply --yes`:

1. Show the user the diff the script printed (which models changed, old → new variants).
2. Confirm the backup path so the user can roll back: `cp config.json.bak.<ts> config.json`.
3. Remind the user to restart the ZCode client.
4. Optionally re-run `probe` (without `--apply`) to confirm the new config matches the probe results.

## Files

- `scripts/probe.mjs` — the helper. Always invoke via absolute path. Subcommand: `probe`. Flags: `--apply --yes` (write), `--only <list>` (filter providers), `--json` (machine output). Node-only, no npm dependencies.