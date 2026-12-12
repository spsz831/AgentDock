import type { CheckStatus, DoctorCheck, ReportData } from '../manifest/types';
import { resolveAgentAdapter } from '../agents/registry';

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function statusLabel(status: CheckStatus): string {
  return status === 'pass' ? 'PASS' : status === 'warn' ? 'WARN' : 'FAIL';
}

function statusColor(status: CheckStatus): string {
  return status === 'pass' ? '#12b76a' : status === 'warn' ? '#f79009' : '#f04438';
}

function gradeClass(grade: string): string {
  return `grade-${grade.toLowerCase()}`;
}

function renderGauge(report: ReportData): string {
  const radius = 58;
  const circumference = 2 * Math.PI * radius;
  const offset = circumference * (1 - report.score / 100);
  return `
    <div class="gauge">
      <svg viewBox="0 0 140 140" class="gauge-svg" role="img" aria-label="环境健康度 ${report.score} 分">
        <circle class="gauge-track" cx="70" cy="70" r="${radius}" />
        <circle class="gauge-value ${gradeClass(report.grade)}" cx="70" cy="70" r="${radius}"
          stroke-dasharray="${circumference.toFixed(2)}" stroke-dashoffset="${offset.toFixed(2)}" />
      </svg>
      <div class="gauge-center">
        <span class="gauge-score">${report.score}</span>
        <span class="gauge-unit">/ 100</span>
      </div>
    </div>`;
}

function renderInventory(report: ReportData): string {
  if (report.inventory.agents.length === 0) {
    return '<p class="muted">未捕获到可迁移定义。</p>';
  }
  const rows = report.inventory.agents
    .map((item) => {
      const label = resolveAgentAdapter(item.agent)?.displayName ?? item.agent;
      return `
      <tr>
        <td><strong>${escapeHtml(label)}</strong></td>
        <td>${item.mcp}</td>
        <td>${item.skills}</td>
        <td>${item.agents}</td>
        <td>${item.plugins}</td>
        <td>${item.hooks}</td>
        <td>${item.memory}</td>
        <td>${item.settings}</td>
        <td><strong>${item.total}</strong></td>
      </tr>`;
    })
    .join('');
  return `
    <p class="muted">仅列出捕获到可迁移定义的工具；未列出的工具不代表未被检测。</p>
    <table class="inventory">
      <thead>
        <tr>
          <th>助手</th><th>MCP</th><th>Skill</th><th>Agent</th><th>Plugin</th>
          <th>Hook</th><th>记忆</th><th>Settings</th><th>合计</th>
        </tr>
      </thead>
      <tbody>${rows}</tbody>
    </table>
    <p class="inventory-total">共 <strong>${report.inventory.totalEntries}</strong> 项可迁移定义，隔离 <strong>${report.inventory.secretsCount}</strong> 个机密。</p>`;
}

function renderFinding(check: DoctorCheck, finding: DoctorCheck['findings'][number]): string {
  const path = finding.path ? ` <code>${escapeHtml(finding.path)}</code>` : '';
  return `<li class="finding finding--${finding.severity}"><span class="dot" style="background:${statusColor(check.status)}"></span>${escapeHtml(finding.message)}${path}</li>`;
}

function renderCheck(check: DoctorCheck): string {
  const findings = check.findings.length
    ? `<ul class="findings">${check.findings.map((finding) => renderFinding(check, finding)).join('')}</ul>`
    : '';
  const remediation = check.remediation && check.status !== 'pass'
    ? `<div class="remediation"><span class="remediation-label">建议</span>${escapeHtml(check.remediation)}</div>`
    : '';
  return `
    <article class="check check--${check.status}">
      <div class="check-head">
        <span class="badge badge--${check.status}">${statusLabel(check.status)}</span>
        <h3>${escapeHtml(check.label)}</h3>
      </div>
      <p class="check-detail">${escapeHtml(check.detail)}</p>
      ${findings}
      ${remediation}
    </article>`;
}

function renderRemediation(report: ReportData): string {
  const actionable = report.checks.filter((check) => check.remediation && check.status !== 'pass');
  if (actionable.length === 0) {
    return '<p class="muted">未发现需要处理的问题。</p>';
  }
  const items = actionable
    .map((check) => `
      <li>
        <div class="todo-head"><span class="badge badge--${check.status}">${statusLabel(check.status)}</span> ${escapeHtml(check.label)}</div>
        <p>${escapeHtml(check.remediation as string)}</p>
      </li>`)
    .join('');
  return `<ol class="todo-list">${items}</ol>`;
}

function renderShareCard(report: ReportData): string {
  const pass = report.checks.filter((check) => check.status === 'pass').length;
  const warn = report.checks.filter((check) => check.status === 'warn').length;
  const fail = report.checks.filter((check) => check.status === 'fail').length;
  return `
    <section class="share-card">
      <div class="share-card-head">
        <div>
          <div class="share-card-kicker">可安全分享的摘要 · 已脱敏</div>
          <div class="share-card-title">AgentDock 环境健康度</div>
        </div>
        <div class="share-grade ${gradeClass(report.grade)}">${report.grade}</div>
      </div>
      <div class="share-score">${report.score}<span> / 100</span></div>
      <div class="share-stats">
        <div class="share-stat"><span class="share-stat-value">${report.inventory.totalEntries}</span><span class="share-stat-label">可迁移定义</span></div>
        <div class="share-stat"><span class="share-stat-value">${report.inventory.secretsCount}</span><span class="share-stat-label">隔离机密</span></div>
        <div class="share-stat"><span class="share-stat-value">${pass} / ${warn} / ${fail}</span><span class="share-stat-label">通过 / 警告 / 失败</span></div>
      </div>
      <p class="share-card-note">仅含评分与数量，不含路径、变量名与配置内容。由 AgentDock 生成。</p>
    </section>`;
}

function renderNextSteps(report: ReportData): string {
  // 按体检模式给出可复制的下一步命令：live → 先 scan 再打包；scan → 打包；
  // package → 审计 + 安装。全部本地执行，不联网、不上传。
  const steps: { title: string; detail: string; command: string }[] = [];
  if (report.mode === 'package') {
    steps.push(
      {
        title: '审计安装包',
        detail: '检查完整性、签名与供应链风险，确认无泄露后再安装。',
        command: `agentdock verify ${'<包目录>'} --strict`,
      },
      {
        title: '安装到目标机',
        detail: '按 .env.example 填好真实值后安装；冲突项默认跳过。',
        command: `agentdock install ${'<包目录>'} ${'<目标目录>'}`,
      },
    );
  } else if (report.mode === 'scan') {
    steps.push(
      {
        title: '生成可分发安装包',
        detail: '令牌自动打码为占位符，真实值留在本机 .env。',
        command: `agentdock pack --from-scan ${'<扫描目录>/agentdock.scan.yml'} --out ${'<包目录>'} --zip`,
      },
      {
        title: '审计安装包',
        detail: '确认没有明文令牌、完整性校验通过。',
        command: `agentdock doctor --package ${'<包目录>'}`,
      },
    );
  } else {
    steps.push(
      {
        title: '扫描当前环境',
        detail: '生成迁移清单，并隔离配置中的密钥。',
        command: 'agentdock scan --agent all --out ./agentdock-scan',
      },
      {
        title: '打包并打码',
        detail: '把 scan 产物打成安装包，令牌替换为占位符。',
        command: `agentdock pack --from-scan ./agentdock-scan/agentdock.scan.yml --out ./agentdock-package --zip`,
      },
      {
        title: '在目标机还原',
        detail: '先填 .env，再安装；可加 --dry-run 预览。',
        command: `agentdock install ./agentdock-package ${'<目标目录>'}`,
      },
    );
  }

  const items = steps
    .map((step, index) => `
      <li class="step">
        <div class="step-head"><span class="step-index">${index + 1}</span><span class="step-title">${escapeHtml(step.title)}</span></div>
        <p class="step-detail">${escapeHtml(step.detail)}</p>
        <code class="step-command">${escapeHtml(step.command)}</code>
      </li>`)
    .join('');

  return `
    <section class="card">
      <h2>下一步</h2>
      <ol class="steps">${items}</ol>
      <p class="muted">所有命令均在本机执行，不联网、不上传配置。完整用法见 <code>agentdock --help</code>。</p>
    </section>`;
}

const STYLES = `
  :root {
    color-scheme: light;
    --bg: #f4f6fb;
    --card: #ffffff;
    --ink: #101828;
    --muted: #667085;
    --border: #e6e9f0;
    --accent: #4f46e5;
    --pass: #12b76a;
    --warn: #f79009;
    --fail: #f04438;
  }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    background: var(--bg);
    color: var(--ink);
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", Roboto, sans-serif;
    line-height: 1.6;
  }
  .page { max-width: 980px; margin: 0 auto; padding: 40px 20px 64px; }
  header { margin-bottom: 24px; }
  .brand { display: flex; align-items: center; gap: 10px; font-weight: 700; letter-spacing: .2px; }
  .brand-mark {
    width: 30px; height: 30px; border-radius: 9px;
    background: linear-gradient(135deg, #6366f1, #22d3ee);
  }
  .meta { color: var(--muted); font-size: 13px; margin-top: 8px; word-break: break-all; }
  .profile-note {
    margin-top: 12px; padding: 12px 14px; border-radius: 10px;
    background: #fffaeb; border: 1px solid #fedf89; color: #93370d; font-size: 13px;
  }
  .card {
    background: var(--card); border: 1px solid var(--border); border-radius: 16px;
    padding: 24px; margin-bottom: 20px; box-shadow: 0 1px 2px rgba(16, 24, 40, .04);
  }
  h2 { font-size: 15px; text-transform: uppercase; letter-spacing: .08em; color: var(--muted); margin: 0 0 16px; }
  .hero { display: grid; grid-template-columns: 200px 1fr; gap: 24px; align-items: center; }
  .gauge { position: relative; width: 180px; height: 180px; }
  .gauge-svg { width: 180px; height: 180px; transform: rotate(-90deg); }
  .gauge-track { fill: none; stroke: #eef1f7; stroke-width: 13; }
  .gauge-value { fill: none; stroke: var(--accent); stroke-width: 13; stroke-linecap: round; }
  .gauge-value.grade-a { stroke: var(--pass); }
  .gauge-value.grade-b { stroke: #2e90fa; }
  .gauge-value.grade-c { stroke: var(--warn); }
  .gauge-value.grade-d { stroke: var(--fail); }
  .gauge-center {
    position: absolute; inset: 0; display: flex; flex-direction: column;
    align-items: center; justify-content: center;
  }
  .gauge-score { font-size: 44px; font-weight: 800; line-height: 1; }
  .gauge-unit { color: var(--muted); font-size: 13px; margin-top: 4px; }
  .hero-grade { display: inline-flex; align-items: center; gap: 10px; font-size: 20px; font-weight: 700; }
  .grade-chip {
    display: inline-flex; align-items: center; justify-content: center;
    width: 40px; height: 40px; border-radius: 12px; color: #fff; font-weight: 800;
  }
  .grade-chip.grade-a, .share-grade.grade-a { background: var(--pass); }
  .grade-chip.grade-b, .share-grade.grade-b { background: #2e90fa; }
  .grade-chip.grade-c, .share-grade.grade-c { background: var(--warn); }
  .grade-chip.grade-d, .share-grade.grade-d { background: var(--fail); }
  .hero-summary { color: var(--muted); margin: 10px 0 0; }
  .stat-line { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 14px; }
  .pill {
    border: 1px solid var(--border); border-radius: 999px; padding: 4px 11px;
    font-size: 12px; color: var(--muted); background: #fafbff;
  }
  .inventory { width: 100%; border-collapse: collapse; font-size: 14px; }
  .inventory th, .inventory td { padding: 10px 8px; text-align: right; border-bottom: 1px solid var(--border); }
  .inventory th:first-child, .inventory td:first-child { text-align: left; }
  .inventory th { color: var(--muted); font-weight: 600; font-size: 12px; text-transform: uppercase; letter-spacing: .04em; }
  .inventory tbody tr:last-child td { border-bottom: none; }
  .inventory-total { margin: 14px 0 0; color: var(--muted); font-size: 14px; }
  .check { border: 1px solid var(--border); border-left: 4px solid var(--border); border-radius: 12px; padding: 16px 18px; margin-bottom: 12px; }
  .check--pass { border-left-color: var(--pass); }
  .check--warn { border-left-color: var(--warn); background: #fffcf5; }
  .check--fail { border-left-color: var(--fail); background: #fff5f4; }
  .check-head { display: flex; align-items: center; gap: 10px; }
  .check-head h3 { margin: 0; font-size: 15px; }
  .check-detail { margin: 8px 0 0; color: #344054; font-size: 14px; }
  .badge {
    display: inline-block; padding: 2px 8px; border-radius: 999px;
    font-size: 11px; font-weight: 700; letter-spacing: .04em;
  }
  .badge--pass { background: #ecfdf3; color: #027a48; }
  .badge--warn { background: #fffaeb; color: #b54708; }
  .badge--fail { background: #fef3f2; color: #b42318; }
  .findings { margin: 10px 0 0; padding: 0; list-style: none; }
  .finding { display: flex; gap: 8px; align-items: flex-start; font-size: 13px; color: #475467; margin: 4px 0; }
  .finding .dot { width: 7px; height: 7px; border-radius: 50%; margin-top: 7px; flex: 0 0 auto; }
  .finding code { background: #f2f4f7; border-radius: 5px; padding: 1px 5px; font-size: 12px; word-break: break-all; }
  .remediation {
    margin-top: 10px; padding: 10px 12px; border-radius: 9px;
    background: #eef2ff; color: #3538cd; font-size: 13px;
  }
  .remediation-label { font-weight: 700; margin-right: 8px; }
  .todo-list { margin: 0; padding-left: 20px; }
  .todo-list li { margin-bottom: 14px; }
  .todo-list p { margin: 4px 0 0; color: var(--muted); font-size: 14px; }
  .todo-head { font-weight: 600; font-size: 14px; }
  .share-card {
    border: 1px dashed #c7d2fe; border-radius: 16px; padding: 24px;
    background: linear-gradient(135deg, #ffffff 0%, #f5f7ff 100%);
  }
  .share-card-head { display: flex; justify-content: space-between; align-items: flex-start; gap: 16px; }
  .share-card-kicker { font-size: 12px; color: var(--accent); font-weight: 700; letter-spacing: .04em; }
  .share-card-title { font-size: 20px; font-weight: 700; margin-top: 4px; }
  .share-grade {
    width: 52px; height: 52px; border-radius: 14px; color: #fff;
    display: flex; align-items: center; justify-content: center; font-size: 26px; font-weight: 800;
  }
  .share-score { font-size: 52px; font-weight: 800; margin: 18px 0 6px; }
  .share-score span { font-size: 18px; color: var(--muted); font-weight: 600; }
  .share-stats { display: flex; flex-wrap: wrap; gap: 28px; margin-top: 10px; }
  .share-stat { display: flex; flex-direction: column; }
  .share-stat-value { font-size: 22px; font-weight: 700; }
  .share-stat-label { font-size: 12px; color: var(--muted); }
  .share-card-note { margin: 18px 0 0; font-size: 12px; color: var(--muted); }
  .muted { color: var(--muted); font-size: 14px; }
  .steps { margin: 0; padding: 0; list-style: none; display: grid; gap: 12px; }
  .step { border: 1px solid var(--border); border-radius: 12px; padding: 14px 16px; background: #fafbff; }
  .step-head { display: flex; align-items: center; gap: 10px; }
  .step-index {
    width: 22px; height: 22px; border-radius: 999px; background: var(--accent); color: #fff;
    display: inline-flex; align-items: center; justify-content: center; font-size: 12px; font-weight: 700;
  }
  .step-title { font-weight: 600; font-size: 14px; }
  .step-detail { margin: 6px 0 8px; color: var(--muted); font-size: 13px; }
  .step-command {
    display: block; background: #101828; color: #e6e9f0; border-radius: 8px;
    padding: 9px 12px; font-size: 12px; word-break: break-all;
    font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  }
  @media (max-width: 640px) {
    .hero { grid-template-columns: 1fr; justify-items: center; text-align: center; }
    .stat-line { justify-content: center; }
    .page { padding: 24px 14px 48px; }
  }
`;

export function renderReportHtml(report: ReportData): string {
  const profileNote = report.profile === 'xinchuang'
    ? '<div class="profile-note">信创适配评估为启发式检查，结果需人工确认，不构成“已适配”结论。</div>'
    : '';
  const agentMeta = report.agent ? ` · agent=${escapeHtml(report.agent)}` : '';
  const target = escapeHtml(report.target || '—');
  const generatedAt = new Date().toLocaleString('zh-CN');

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>AgentDock Report</title>
<style>${STYLES}</style>
</head>
<body>
<div class="page">
  <header>
    <div class="brand"><span class="brand-mark"></span>AgentDock Report</div>
    <div class="meta">模式 ${escapeHtml(report.mode)}${agentMeta} · 目标 ${target} · 生成于 ${escapeHtml(generatedAt)}</div>
    ${profileNote}
  </header>

  <section class="card hero">
    ${renderGauge(report)}
    <div>
      <div class="hero-grade">
        <span class="grade-chip ${gradeClass(report.grade)}">${report.grade}</span>
        环境健康度 ${report.score} / 100
      </div>
      <p class="hero-summary">${escapeHtml(report.summary)}</p>
      <div class="stat-line">
        <span class="pill">可迁移定义 ${report.inventory.totalEntries}</span>
        <span class="pill">隔离机密 ${report.inventory.secretsCount}</span>
        <span class="pill">检查 ${report.checks.length} 项</span>
      </div>
    </div>
  </section>

  <section class="card">
    <h2>环境清单</h2>
    ${renderInventory(report)}
  </section>

  ${report.sharedSkills ? `<section class="card">
    <h2>共享 Skills 目录</h2>
    <p>共享目录：<code>${escapeHtml(report.sharedSkills.path)}</code></p>
    <p>发现含 SKILL.md 的直接子目录 <strong>${report.sharedSkills.recognized}</strong> 个；不可识别的直接子项（无 SKILL.md 或断链等）<strong>${report.sharedSkills.unrecognized}</strong> 个。</p>
    <p class="muted">${escapeHtml(report.sharedSkills.note)}</p>
  </section>` : ''}

  <section class="card">
    <h2>检查明细</h2>
    ${report.checks.map((check) => renderCheck(check)).join('')}
  </section>

  <section class="card">
    <h2>修复建议</h2>
    ${renderRemediation(report)}
  </section>

  ${renderNextSteps(report)}

  ${renderShareCard(report)}
</div>
</body>
</html>
`;
}
