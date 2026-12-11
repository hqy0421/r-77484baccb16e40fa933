import { describeSignature, sameSignature, valueIssue } from "../contract/abi.js";
import { versionDecision } from "../contract/version.js";
import { indexBranches, indexPort } from "../evidence/index.js";
import { branchKey } from "../contract/branch.js";

function finding(code, text, group) {
  return { code, text, group };
}

function checkDeclaration(declaration, actual, host, issues) {
  if (!declaration) {
    issues.push(finding("undeclared", "产物包含声明未公开的出口分支", "declaration"));
    return;
  }
  const capability = host.capabilities.find(row => row.id === declaration.capability);
  if (!capability) {
    issues.push(finding("unknown-capability", "宿主未编目能力 " + declaration.capability, "host"));
  } else {
    const version = versionDecision(declaration.host, capability.version);
    if (!version.allowed) {
      issues.push(finding("host-version", version.reason, "host"));
    }
    if (!sameSignature(declaration.abi, capability.abi)) {
      issues.push(finding("host-abi", "宿主 ABI 为 " + describeSignature(capability.abi), "host"));
    }
  }
  if (!actual) {
    issues.push(finding("missing-port", "产物未列出该出口分支", "artifact"));
    return;
  }
  if (actual.visibility !== "public") {
    issues.push(finding("internal", "实际产物将该出口列为内部接口", "artifact"));
  }
  if (declaration.capability !== actual.capability) {
    issues.push(finding("capability-mismatch", "实际能力为 " + actual.capability, "artifact"));
  }
  if (declaration.version.text !== actual.version.text) {
    issues.push(finding("version-mismatch", "实际出口版本 " + actual.version.text, "artifact"));
  }
  if (!sameSignature(declaration.abi, actual.abi)) {
    issues.push(finding("abi-mismatch", "产物 ABI 为 " + describeSignature(actual.abi), "artifact"));
  }
}

function checkWitness(witness, actual, artifact, issues) {
  if (!witness) {
    issues.push(finding("missing-witness", "未记录出口分支的独立操作见证", "witness"));
    return;
  }
  if (!actual || !artifact) return;
  if (witness.artifact !== actual.artifact || witness.artifactDigest !== artifact.digest) {
    issues.push(finding("witness-artifact", "见证对应的产物身份与索引不符", "witness"));
  }
  if (witness.version.text !== actual.version.text) {
    issues.push(finding("witness-version", "见证版本 " + witness.version.text + " 不符", "witness"));
  }
  if (!sameSignature(witness.abi, actual.abi)) {
    issues.push(finding("witness-abi", "见证签名与实际出口分支不一致", "witness"));
  }
  const input = valueIssue(actual.abi.input, witness.input);
  const output = valueIssue(actual.abi.output, witness.output);
  if (input) {
    issues.push(finding("witness-input", "见证输入 " + input, "witness"));
  }
  if (output) {
    issues.push(finding("witness-output", "见证输出 " + output, "witness"));
  }
}

export function auditBranch(build, host, portId, branchId) {
  const declaration = build.manifest.exports.find(
    row => row.id === portId && row.branch === branchId
  );
  const found = indexPort(build.index, portId, branchId);
  const actual = found?.port;
  const artifact = found?.artifact;
  const witness = build.witnesses.witnesses.find(
    row => row.id === portId && row.branch === branchId
  );
  const issues = build.issues.map(text => finding("wrong-build", text, "build"));
  checkDeclaration(declaration, actual, host, issues);
  if (actual && !artifact) {
    issues.push(finding("missing-artifact", "没有出口对应的产物条目 " + actual.artifact, "artifact"));
  }
  checkWitness(witness, actual, artifact, issues);
  return {
    id: portId,
    branch: branchId,
    key: branchKey(portId, branchId),
    label: declaration?.label ?? (actual ? portId + " · " + branchId : portId),
    declaration: declaration ?? null,
    actual: actual ?? null,
    artifact: artifact ?? null,
    witness: witness ?? null,
    issues,
    eligible: issues.length === 0
  };
}

// 对同一出口的所有实际分支逐分支审计。
export function auditPort(build, host, portId) {
  const branchIds = new Set([
    ...build.manifest.exports.filter(row => row.id === portId).map(row => row.branch),
    ...indexBranches(build.index, portId).map(row => row.branch),
    ...build.witnesses.witnesses.filter(row => row.id === portId).map(row => row.branch)
  ]);
  return Array.from(branchIds).sort().map(branchId => auditBranch(build, host, portId, branchId));
}

// 按调用的输入 ABI 与能力解析同名出口下的分支：
// 0 个匹配、多个同等匹配都不裁决；只有唯一匹配才返回该分支。
export function resolveBranch(build, call) {
  const candidates = indexBranches(build.index, call.port)
    .filter(row => row.capability === call.capability && sameSignature(row.abi, call.abi));
  if (candidates.length === 0) {
    return { state: "none", branch: null, matches: [] };
  }
  if (candidates.length > 1) {
    return {
      state: "ambiguous",
      branch: null,
      matches: candidates.map(row => row.branch).sort()
    };
  }
  return { state: "unique", branch: candidates[0].branch, matches: [candidates[0].branch] };
}
