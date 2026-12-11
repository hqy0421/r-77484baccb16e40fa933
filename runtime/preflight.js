import { reportRow } from "../audit/report.js";
import { resolveBranch } from "../audit/port.js";
import { sameSignature, describeSignature } from "../contract/abi.js";
import { branchKey } from "../contract/branch.js";
import { versionDecision } from "../contract/version.js";

// 按实际输入解析同名出口下的分支，并核对该分支的批准与见证。
function checkCall(build, report, approval, call) {
  const issues = [];

  // 先按调用的输入 ABI/能力解析分支：0 个或多个同等匹配都不能裁决。
  const resolution = resolveBranch(build, call);
  if (resolution.state === "none") {
    issues.push("出口 " + call.port + " 没有与确认单输入签名一致的分支");
    return blocked(call, null, null, issues);
  }
  if (resolution.state === "ambiguous") {
    issues.push("出口 " + call.port + " 的输入同时匹配多个分支 " + resolution.matches.join("、") + "，无法按排列顺序裁决");
    return blocked(call, null, null, issues);
  }

  const key = branchKey(call.port, resolution.branch);
  const row = reportRow(report, key);
  if (!row?.eligible) {
    issues.push("出口分支未通过当前构建审计 " + key);
  } else {
    if (call.capability !== row.declaration.capability) {
      issues.push("确认单所需能力为 " + call.capability);
    }
    const decision = versionDecision(call.accept, row.declaration.version);
    if (!decision.allowed) issues.push(decision.reason);
    if (!sameSignature(call.abi, row.declaration.abi)) {
      issues.push("确认单 ABI 为 " + describeSignature(call.abi));
    }
    // 文字/记录分支各自的独立见证，缺见证即不能签发。
    if (!row.witness) {
      issues.push("该出口分支缺少独立操作见证 " + key);
    }
  }

  // 授权位按 (出口, 分支) 匹配：已批准的记录分支不能放行只匹配文本分支的输入。
  const permit = approval?.ports.find(
    port => port.port === call.port && port.branch === resolution.branch
  );
  if (!permit) issues.push("出口分支未列入当前批准范围 " + key);

  return {
    id: call.id,
    port: call.port,
    branch: resolution.branch,
    key,
    call,
    row,
    permit: permit ?? null,
    issues,
    ready: issues.length === 0
  };
}

function blocked(call, row, permit, issues) {
  return { id: call.id, port: call.port, branch: null, key: null, call, row, permit, issues, ready: false };
}

export function planTicket(report, approval, ticket) {
  const problems = [];
  if (!approval) {
    problems.push("当前构建没有可用的批准记录");
  } else if (approval.build !== report.build || approval.key !== report.key) {
    problems.push("批准记录与当前审计身份不符");
  }
  const calls = ticket.calls.map(call => checkCall(report.evidence, report, approval, call));
  return {
    ticket,
    build: report.build,
    key: report.key,
    revision: approval?.revision ?? null,
    ready: problems.length === 0 && calls.every(call => call.ready),
    problems,
    calls
  };
}

export function explainPlan(plan) {
  const reasons = [...plan.problems];
  for (const call of plan.calls) {
    for (const issue of call.issues) {
      reasons.push(call.id + " · " + issue);
    }
  }
  return reasons;
}

export function ticketOverview(host, report, approval) {
  return host.tickets.map(ticket => {
    const plan = planTicket(report, approval, ticket);
    return {
      id: ticket.id,
      label: ticket.label,
      purpose: ticket.purpose,
      ready: plan.ready,
      reasons: explainPlan(plan),
      callCount: plan.calls.length,
      readyCount: plan.calls.filter(call => call.ready).length
    };
  });
}
