import { canonical } from "./fields.js";
import { branchKey } from "./branch.js";

export function appliedPortKey(permit) {
  return canonical({
    port: permit.port,
    branch: permit.branch,
    capability: permit.capability,
    version: permit.version,
    digest: permit.digest
  });
}

export { branchKey };

export function matchCalls(receipt, plan) {
  const reasons = [];
  const pastCalls = new Map(receipt.calls.map(call => [call.id, call]));
  for (const call of plan.calls) {
    const previous = pastCalls.get(call.id);
    if (!previous) {
      reasons.push(call.id + " 尚未确认");
    } else if (previous.port !== call.port || previous.branch !== call.branch) {
      reasons.push(call.id + " 现在使用 " + call.port + " · " + call.branch);
    } else if (canonical(previous.input) !== canonical(call.call.sample)) {
      reasons.push(call.id + " 的确认示例已改变");
    }
  }
  const currentIds = new Set(plan.calls.map(call => call.id));
  for (const call of receipt.calls) {
    if (!currentIds.has(call.id)) reasons.push(call.id + " 已从模板移除");
  }
  return reasons;
}
