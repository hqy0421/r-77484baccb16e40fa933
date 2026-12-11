export const MAIN_BRANCH = "main";

// 出口授权位的唯一键：同名出口下按分支区分，避免只按出口名裁决。
export function branchKey(portId, branch) {
  return portId + "::" + branch;
}
