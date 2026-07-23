#!/usr/bin/env node
// probe.mjs — ZCode 模型思考档位(reasoning effort)探测与修正脚本
//
// 三阶段流程:
//   1. 解析 ~/.zcode/v2/config.json,提取所有 provider 下的 model + 现有 reasoning 配置
//   2. 传非法值 "xxx" 探测:从 400 报错信息里提取 API 自报的合法取值列表
//   3. 遍历实测:对"不校验"(传非法值返回 200)的模型,遍历候选档位,看思考内容/token 是否变化
//
// 用法:
//   node probe.mjs probe              — 只探测,输出结果表格(不修改 config)
//   node probe.mjs probe --apply --yes — 探测并修正 config.json
//   node probe.mjs probe --only sophnet,ollama — 限定 provider
//   node probe.mjs probe --json       — 输出原始 JSON(便于 agent 解析)
//
// 安全:dry-run 默认;--apply 才写;写入前自动备份 config.json 到 .bak.<timestamp>

import fs from 'fs';
import https from 'https';
import http from 'http';
import path from 'path';
import { homedir } from 'os';
import { fileURLToPath } from 'url';

const CONFIG_PATH = path.join(homedir(), '.zcode', 'v2', 'config.json');

// ── 候选档位(覆盖所有已知命名约定)──────────────────────────────────────
const SWEEP_LEVELS = ['none', 'off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];

// ── HTTP 请求封装 ──────────────────────────────────────────────────────
function httpRequest(url, headers, body, timeoutMs = 90000) {
  return new Promise((resolve) => {
    const u = new URL(url);
    const lib = u.protocol === 'https:' ? https : http;
    const data = body ? JSON.stringify(body) : null;
    const h = { ...headers };
    if (data) h['Content-Type'] = 'application/json';
    const r = lib.request({
      hostname: u.hostname,
      port: u.port || (u.protocol === 'https:' ? 443 : 80),
      path: u.pathname + u.search,
      method: 'POST',
      headers: h,
    }, (res) => {
      let buf = '';
      res.on('data', (d) => buf += d);
      res.on('end', () => resolve({ status: res.statusCode, body: buf }));
    });
    r.on('error', (e) => resolve({ status: -1, body: String(e) }));
    r.on('timeout', () => { r.destroy(); resolve({ status: -2, body: 'TIMEOUT' }); });
    if (timeoutMs) r.setTimeout(timeoutMs);
    if (data) r.write(data);
    r.end();
  });
}

// ── 解析 config.json ───────────────────────────────────────────────────
function parseConfig() {
  const cfg = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
  const items = [];
  for (const [pid, p] of Object.entries(cfg.provider || {})) {
    const hasKey = !!(p.options && p.options.apiKey && p.options.apiKey.length > 0);
    for (const [mn, m] of Object.entries(p.models || {})) {
      items.push({
        pid, provider: p.name, kind: p.kind,
        baseURL: p.options.baseURL, apiKey: p.options.apiKey,
        hasKey,
        modelId: m.name || mn,
        modelKey: mn,
        currentVariants: m.reasoning ? m.reasoning.variants : null,
        currentDefault: m.reasoning ? m.reasoning.defaultVariant : null,
      });
    }
  }
  return { cfg, items };
}

// ── 阶段2:传非法值探测 ──────────────────────────────────────────────────
async function probeInvalid(item) {
  const body = {
    model: item.modelId,
    messages: [{ role: 'user', content: '1+1=?' }],
    max_tokens: 50,
    reasoning_effort: 'xxx',
  };
  const res = await httpRequest(
    item.baseURL + '/chat/completions',
    { Authorization: 'Bearer ' + item.apiKey },
    body,
  );

  const result = { method: 'invalid', http: res.status };

  if (res.status === -2) { result.note = 'TIMEOUT'; return result; }
  if (res.status === -1) { result.note = res.body.slice(0, 120); return result; }

  let j = null;
  try { j = JSON.parse(res.body); } catch (_) {}

  if (res.status === 200) {
    // API 不校验 —— 标记为需遍历实测
    result.validates = false;
    return result;
  }

  // 尝试从报错信息提取 "must be one of: 'a', 'b', ..."
  let errMsg = '';
  if (j) {
    errMsg =
      (j.error && (j.error.message || j.error.detail)) ||
      j.message || j.detail || '';
    if (typeof errMsg === 'object') errMsg = JSON.stringify(errMsg);
  }
  if (!errMsg) errMsg = res.body.slice(0, 500);

  result.errMsg = String(errMsg).slice(0, 300);

  const m = String(errMsg).match(/must be one of[^:]*:\s*([^\n]+)/i);
  if (m) {
    // 提取引号内的取值
    const levels = m[1].match(/'([^']+)'/g);
    if (levels) {
      result.declaredLevels = levels.map((s) => s.replace(/'/g, ''));
    } else {
      result.declaredLevels = m[1].trim();
    }
    result.validates = true;
  } else {
    // 尝试其他模式: "Input should be 'a', 'b' or 'c'"
    const m2 = String(errMsg).match(/(?:Input should be|valid levels?:|allowed values?:|supported values?:)\s*([^\n]+)/i);
    if (m2) {
      const levels = m2[1].match(/'([^']+)'/g);
      if (levels) {
        result.declaredLevels = levels.map((s) => s.replace(/'/g, ''));
        result.validates = true;
      } else {
        // "valid levels: low, medium, high"(无引号)
        const bare = m2[1].match(/(\w+)/g);
        if (bare && bare.length > 1) {
          result.declaredLevels = bare;
          result.validates = true;
        } else {
          result.validates = 'unknown';
        }
      }
    } else {
      result.validates = 'unknown';
    }
  }

  return result;
}

// ── 阶段3:遍历实测(对不校验的模型)──────────────────────────────────────
async function probeSweep(item) {
  const results = [];
  // 加 null 基线(不发 reasoning_effort)
  const levels = [null, ...SWEEP_LEVELS];
  for (const level of levels) {
    const body = {
      model: item.modelId,
      messages: [{ role: 'user', content: '1+1=?' }],
      max_tokens: 200,
    };
    if (level !== null) body.reasoning_effort = level;

    const res = await httpRequest(
      item.baseURL + '/chat/completions',
      { Authorization: 'Bearer ' + item.apiKey },
      body,
    );

    const r = { level, http: res.status };
    if (res.status === -2) { r.note = 'TIMEOUT'; results.push(r); continue; }
    if (res.status === -1) { r.note = res.body.slice(0, 100); results.push(r); continue; }

    let j = null;
    try { j = JSON.parse(res.body); } catch (_) {}

    if (j && j.choices) {
      const msg = j.choices[0].message || {};
      const rc = msg.reasoning_content || msg.reasoning || msg.thinking || null;
      r.rContent = rc ? rc.length : 0;
      const u = j.usage || {};
      r.rTokens =
        (u.completion_tokens_details && u.completion_tokens_details.reasoning_tokens) || 0;
      r.ok = true;
    } else {
      r.ok = false;
      if (j && j.error) r.note = (j.error.message || JSON.stringify(j.error)).slice(0, 100);
      else r.note = res.body.slice(0, 100);
    }
    results.push(r);
    // 同一模型串行,避免限流
    await new Promise((rr) => setTimeout(rr, 1500));
  }
  return results;
}

// ── 判定:哪些档位真正生效 ────────────────────────────────────────────────
function judgeEffectiveLevels(sweepResults) {
  const effective = [];
  const closeLevels = []; // 能真正关闭思考的档位
  for (const r of sweepResults) {
    if (r.ok !== true) continue;
    const hasReasoning = (r.rContent && r.rContent > 0) || (r.rTokens && r.rTokens > 0);
    if (hasReasoning) {
      if (r.level !== null) effective.push(r.level);
    } else if (r.level !== null) {
      // rContent=0 且 rTokens=0 —— 可能是关闭档位
      closeLevels.push(r.level);
    }
  }
  return { effective, closeLevels };
}

// ── 生成建议配置 ──────────────────────────────────────────────────────────
function suggestConfig(probeResult) {
  // anthropic kind 不改(保持 enabled/off)
  if (probeResult.item.kind === 'anthropic') {
    return { skip: true, reason: 'anthropic kind,保持 enabled/off(OAuth provider)' };
  }

  const invalidResult = probeResult.stages.invalid;
  const sweepResults = probeResult.stages.sweep;

  let variants = null;
  let confidence = 'high';

  if (invalidResult && invalidResult.declaredLevels && Array.isArray(invalidResult.declaredLevels)) {
    // 阶段2 拿到了 API 自报的合法取值
    variants = invalidResult.declaredLevels;
    confidence = 'high';
  }

  if (!variants && sweepResults) {
    // 阶段3 遍历实测
    const { effective, closeLevels } = judgeEffectiveLevels(sweepResults);
    if (effective.length === 0 && closeLevels.length === 0) {
      // 完全无响应 —— 参数可能被忽略
      return { skip: true, reason: '模型对 reasoning_effort 无响应,参数可能被忽略' };
    }
    // 合并关闭档位 + 生效档位,去重
    const all = [...closeLevels, ...effective.filter((l) => l !== null && !closeLevels.includes(l))];
    // 过滤掉 null 和 off(off 不通用,优先 none)
    variants = all.filter((l) => l !== null && l !== 'off');
    if (variants.length === 0) {
      return { skip: true, reason: '无法确定有效档位' };
    }
    confidence = 'medium';
  }

  if (!variants) {
    return { skip: true, reason: '探测失败(超时/上游不可用)' };
  }

  // 选默认档:优先 medium,否则取中位数
  let defaultVariant;
  if (variants.includes('medium')) {
    defaultVariant = 'medium';
  } else if (variants.includes('high')) {
    defaultVariant = 'high';
  } else {
    defaultVariant = variants[Math.floor(variants.length / 2)];
  }

  return { variants, defaultVariant, confidence };
}

// ── 主流程 ────────────────────────────────────────────────────────────────
async function main() {
  // 解析命令行参数
  const args = process.argv.slice(2);
  const subcommand = args[0] || 'probe';
  const apply = args.includes('--apply');
  const yes = args.includes('--yes');
  const jsonOut = args.includes('--json');
  const onlyArg = args.find((a) => a.startsWith('--only'));
  let only = null;
  if (onlyArg) {
    const val = onlyArg.includes('=') ? onlyArg.replace('--only=', '') : args[args.indexOf(onlyArg) + 1];
    if (val && !val.startsWith('--')) only = val.split(',');
  }

  const { cfg, items } = parseConfig();

  // 过滤:跳过无 apiKey 的(OAuth),可选 --only 过滤
  const targets = items.filter((it) => {
    if (!it.hasKey) return false;
    if (only && !only.some((o) => it.pid.includes(o) || it.provider.toLowerCase().includes(o.toLowerCase()))) return false;
    return true;
  });

  const skipped = items.filter((it) => !targets.includes(it));

  if (!jsonOut) {
    console.error(`\n配置路径: ${CONFIG_PATH}`);
    console.error(`待探测模型: ${targets.length} 个,跳过: ${skipped.length} 个(无 apiKey 或被 --only 排除)\n`);
  }

  // 按 provider 分组:跨 provider 并行,单 provider 串行
  const byProvider = {};
  for (const it of targets) {
    (byProvider[it.pid] = byProvider[it.pid] || []).push(it);
  }

  const allResults = [];

  await Promise.all(
    Object.entries(byProvider).map(async ([pid, list]) => {
      for (const item of list) {
        const result = { item: { ...item, apiKey: undefined }, stages: {} };

        // 阶段2:传非法值
        const invalidRes = await probeInvalid(item);
        result.stages.invalid = invalidRes;

        // 阶段3:如果 API 不校验(返回 200),遍历实测
        if (invalidRes.http === 200 && invalidRes.validates === false) {
          result.stages.sweep = await probeSweep(item);
        }

        // 生成建议
        result.suggestion = suggestConfig(result);

        allResults.push(result);

        if (!jsonOut) {
          // 实时输出进度
          const tag = result.stages.invalid.validates === true
            ? 'API自报'
            : result.stages.invalid.validates === false
              ? '遍历实测'
              : '探测失败';
          const levels = result.stages.invalid.declaredLevels
            ? (Array.isArray(result.stages.invalid.declaredLevels)
                ? result.stages.invalid.declaredLevels.join(',')
                : result.stages.invalid.declaredLevels)
            : result.stages.sweep
              ? judgeEffectiveLevels(result.stages.sweep).effective.join(',') || '(无生效档位)'
              : '—';
          process.stderr.write(`  ✓ ${item.provider} / ${item.modelKey}  [${tag}]  支持: ${levels}\n`);
        }

        // 单 provider 内请求间隔
        await new Promise((r) => setTimeout(r, 1000));
      }
    }),
  );

  // ── 输出 ──────────────────────────────────────────────────────────────
  if (jsonOut) {
    console.log(JSON.stringify(allResults, null, 2));
  } else {
    printTable(allResults);
  }

  // ── apply:写入 config ──────────────────────────────────────────────────
  if (apply) {
    if (!yes) {
      console.error('\n⚠ --apply 需要 --yes 确认。重新运行并加 --yes。');
      process.exit(1);
    }

    // 备份
    const ts = new Date().toISOString().replace(/[:.]/g, '').slice(0, 14);
    const bakPath = CONFIG_PATH + '.bak.' + ts;
    fs.copyFileSync(CONFIG_PATH, bakPath);
    console.error(`\n已备份: ${bakPath}`);

    let applied = 0;
    let skippedApply = 0;
    for (const r of allResults) {
      const s = r.suggestion;
      if (s.skip) { skippedApply++; continue; }
      const p = cfg.provider[r.item.pid];
      if (!p) continue;
      const m = p.models[r.item.modelKey];
      if (!m) continue;
      m.reasoning = {
        enabled: true,
        variants: s.variants,
        defaultVariant: s.defaultVariant,
      };
      applied++;
      console.error(`  ✓ ${r.item.provider} / ${r.item.modelKey}  -> ${JSON.stringify(s.variants)} (default=${s.defaultVariant})`);
    }
    fs.writeFileSync(CONFIG_PATH, JSON.stringify(cfg, null, 2));
    console.error(`\n已写入 ${CONFIG_PATH}: 修改 ${applied} 个,跳过 ${skippedApply} 个`);
    console.error('⚠ 请重启 ZCode 客户端使配置生效。');
  }
}

// ── 人类可读表格输出 ────────────────────────────────────────────────────────
function printTable(results) {
  console.log('\n' + '='.repeat(100));
  console.log('探测结果');
  console.log('='.repeat(100));

  for (const r of results) {
    const it = r.item;
    console.log(`\n--- ${it.provider} | ${it.modelKey} (id: ${it.modelId}) ---`);
    console.log(`  当前配置: ${it.currentVariants ? JSON.stringify(it.currentVariants) + ' (default=' + it.currentDefault + ')' : '(未配置 reasoning)'}`);

    const inv = r.stages.invalid;
    if (inv) {
      if (inv.validates === true && inv.declaredLevels) {
        const lv = Array.isArray(inv.declaredLevels) ? inv.declaredLevels.join(', ') : inv.declaredLevels;
        console.log(`  阶段2 [传非法值]: HTTP ${inv.http} → API 自报支持: ${lv}`);
      } else if (inv.validates === false) {
        console.log(`  阶段2 [传非法值]: HTTP ${inv.http} → 不校验,进入遍历实测`);
      } else {
        console.log(`  阶段2 [传非法值]: HTTP ${inv.http} → ${(inv.note || inv.errMsg || '').slice(0, 80)}`);
      }
    }

    if (r.stages.sweep) {
      console.log(`  阶段3 [遍历实测]:`);
      const { effective, closeLevels } = judgeEffectiveLevels(r.stages.sweep);
      for (const s of r.stages.sweep) {
        if (s.ok !== true && s.ok !== undefined) continue;
        if (s.ok === undefined && s.note) continue;
        const marker = effective.includes(s.level) ? '✅生效' : closeLevels.includes(s.level) ? '🔒关闭' : '⚠️空';
        console.log(`    [${String(s.level).padEnd(8)}] rContent=${String(s.rContent || 0).padEnd(5)} rTokens=${String(s.rTokens || 0).padEnd(5)} ${marker}`);
      }
      if (effective.length) console.log(`  → 生效档位: ${effective.join(', ')}`);
      if (closeLevels.length) console.log(`  → 关闭档位: ${closeLevels.join(', ')}`);
    }

    const s = r.suggestion;
    if (s.skip) {
      console.log(`  建议: 跳过 — ${s.reason}`);
    } else {
      console.log(`  建议: variants=${JSON.stringify(s.variants)} default=${s.defaultVariant} (置信度:${s.confidence})`);
    }
  }
  console.log('\n' + '='.repeat(100));
}

main().catch((e) => {
  console.error('Fatal:', e);
  process.exit(1);
});