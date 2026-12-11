import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { listen } from "../serve/local.js";
import { EvidenceTransport } from "../evidence/transport.js";
import { Workspace } from "../evidence/workspace.js";
import { compareReports, eligiblePorts, reportBuild } from "../audit/report.js";
import { resolveBranch } from "../audit/port.js";
import { reconcileBuild } from "../audit/reconcile.js";
import { ApprovalLedger } from "../approval/ledger.js";
import { MemoryStorage } from "./memory.mjs";
import { ApprovalSession } from "../approval/session.js";
import { projectTicketImpact } from "../approval/impact.js";
import { ArtifactLoader } from "../runtime/operation.js";
import { classifyReceipt, ConfirmationService } from "../runtime/confirm.js";
import { ConfirmationRegister } from "../runtime/register.js";
import { HandoffJournal, recheckHandoff } from "../runtime/handoff.js";

let server;
before(async () => {
  server = await listen(fileURLToPath(new URL("../dist", import.meta.url)));
});
after(async () => { await server?.close(); });

async function setup() {
  const transport = new EvidenceTransport(path => fetch(new URL(path, server.url)));
  const workspace = new Workspace(transport);
  await workspace.open();
  const build = await workspace.loadBuild("editor-winter");
  const report = reportBuild(build, workspace.host);
  const store = new MemoryStorage();
  const ledger = new ApprovalLedger(store);
  const register = new ConfirmationRegister(store);
  const loader = new ArtifactLoader(transport);
  const service = new ConfirmationService(ledger, loader, register);
  const ticket = id => workspace.host.tickets.find(ticket => ticket.id === id);
  return { transport, workspace, build, report, ledger, loader, service, register, ticket };
}

test("真实编目区分隔离原因，内部实现不参与上架", async () => {
  const { report } = await setup();
  assert.deepEqual(eligiblePorts(report).sort(), [
    "caption::main",
    "label::main",
    "layout::short-text",
    "layout::title",
    "letter-count::main"
  ]);
  assert.ok(!report.rows.some(row => row.id === "private-note"));
  const issues = key => report.rows.find(row => row.key === key).issues.map(issue => issue.code);
  assert.ok(issues("unused-preview::main").includes("undeclared"));
  assert.ok(issues("new-count::main").includes("version-mismatch"));
  assert.deepEqual(issues("short-label::main"), ["missing-witness"]);
  assert.ok(issues("caption-ready::main").includes("host-version"));
});

test("构建变化比较 ABI 版次和见证状态", async () => {
  const { report, workspace } = await setup();
  const spring = reportBuild(await workspace.loadBuild("editor-spring"), workspace.host);
  const diff = compareReports(report, spring);
  assert.deepEqual(diff.find(row => row.key === "new-count::main").changes, ["移除"]);
  assert.ok(diff.find(row => row.key === "label::main").changes.includes("版本"));
  assert.ok(diff.find(row => row.key === "short-label::main").changes.includes("审计结果"));
  assert.equal(diff.find(row => row.key === "caption::main").kind, "same");
});

test("选框替换不能批准隔离项或覆盖新批准", async () => {
  const { report, ledger } = await setup();
  const session = new ApprovalSession(ledger, report);
  const other = new ApprovalSession(ledger, report);
  assert.throws(() => session.toggle("short-label::main", true), /不能进入/);
  session.toggle("caption::main", true);
  session.save("编辑甲", "标题上架");
  assert.throws(() => other.save("编辑乙", "过期选择"), /过期/);
  assert.deepEqual(ledger.current(report).ports.map(p => p.port + "::" + p.branch), ["caption::main"]);
});

test("批准影响预览预测将放行的确认，草稿不会改变运行时或资源读取", async () => {
  const { report, ledger, service, ticket, workspace, transport } = await setup();
  const session = new ApprovalSession(ledger, report);
  session.toggle("caption::main", true);
  const preview = projectTicketImpact(session, workspace.host);
  const title = preview.rows.find(row => row.id === "title-review");
  const layout = preview.rows.find(row => row.id === "layout-review");
  assert.equal(title.state, "opens");
  assert.equal(layout.after, false);
  assert.deepEqual(layout.effects.map(row => row.port), ["caption"]);
  assert.equal(service.prepare(report, ticket("title-review")).ready, false);
  assert.equal(transport.history().filter(row => row.path.includes("/artifacts/")).length, 0);
  ledger.replace(report, [], 0, "编辑甲", "选择范围已变");
  assert.equal(projectTicketImpact(session, workspace.host).state, "stale");
});

test("同名排版出口按输入分支独立授权，记录分支批准不能放行文本分支输入", async () => {
  const { report, ledger, ticket, service } = await setup();
  // 只批准标题记录分支，不批准短标文本分支。
  ledger.replace(report, ["caption::main", "layout::title"], 0, "复核人", "仅记录分支");
  const recordPlan = service.prepare(report, ticket("layout-review"));
  assert.equal(recordPlan.ready, true);
  const textPlan = service.prepare(report, ticket("layout-text-review"));
  assert.equal(textPlan.ready, false);
  assert.ok(textPlan.calls[0].issues.some(reason => reason.includes("layout::short-text")));
  const textReceipt = await service.confirm(report, ticket("layout-text-review"));
  assert.equal(textReceipt.status, "blocked");
  // 追加批准文本分支后，文本确认才可放行。
  ledger.replace(report, ["caption::main", "layout::title", "layout::short-text"], 1, "复核人", "增加文本分支");
  const textNow = await service.confirm(report, ticket("layout-text-review"));
  assert.equal(textNow.status, "confirmed");
  assert.equal(textNow.calls[0].branch, "short-text");
  assert.equal(textNow.calls[0].output, 8);
});

test("一个输入匹配多个同等分支时不能按排列顺序裁决，无匹配也不放行", () => {
  const textAbi = { input: { kind: "text" }, output: { kind: "integer" } };
  const call = { port: "layout", capability: "editor-layout-text", abi: textAbi };
  const ambiguous = { index: { ports: [
    { id: "layout", branch: "alpha", capability: call.capability, abi: textAbi },
    { id: "layout", branch: "beta", capability: call.capability, abi: textAbi }
  ] } };
  const ambiguity = resolveBranch(ambiguous, call);
  assert.equal(ambiguity.state, "ambiguous");
  assert.deepEqual(ambiguity.matches, ["alpha", "beta"]);

  const unique = { index: { ports: [
    { id: "layout", branch: "alpha", capability: call.capability, abi: textAbi },
    { id: "layout", branch: "beta", capability: call.capability,
      abi: { input: { kind: "record", members: [] }, output: { kind: "integer" } } }
  ] } };
  assert.deepEqual(resolveBranch(unique, call), { state: "unique", branch: "alpha", matches: ["alpha"] });

  const none = { index: { ports: [
    { id: "layout", branch: "beta", capability: call.capability,
      abi: { input: { kind: "flag" }, output: { kind: "integer" } } }
  ] } };
  assert.equal(resolveBranch(none, call).state, "none");
});

test("已批准标题确认和被阻止排版的资源读取不同，撤出后旧凭据失效", async () => {
  const { report, ledger, transport, ticket, service, register } = await setup();
  ledger.replace(report, ["caption::main"], 0, "复核人", "使用标题");
  const blocked = await service.confirm(report, ticket("layout-review"));
  assert.equal(blocked.status, "blocked");
  assert.equal(transport.history().filter(row => row.path.includes("/artifacts/")).length, 0);
  const confirmed = await service.confirm(report, ticket("title-review"));
  assert.equal(confirmed.status, "confirmed");
  assert.equal(confirmed.calls[0].output.caption, "冬季目录");
  ledger.replace(report, ["caption::main", "layout::title"], 1, "复核人", "增加排版");
  const layout = await service.confirm(report, ticket("layout-review"));
  assert.equal(layout.status, "confirmed");
  assert.deepEqual(layout.calls[1].output, { width: 12, fits: true });
  assert.equal(layout.receipt.calls[1].branch, "title");
  assert.equal(transport.history().filter(row => row.path.includes("/artifacts/")).length, 2);
  ledger.replace(report, ["caption::main"], 2, "复核人", "撤出排版");
  assert.equal(classifyReceipt(report, ledger.current(report), register.get(1), ticket("title-review")).state, "active");
  assert.equal(classifyReceipt(report, ledger.current(report), register.get(2), ticket("layout-review")).state, "withdrawn");
});

test("读取过程中批准改变，本次确认不写入登记册", async () => {
  const { report, ledger, ticket, loader, register } = await setup();
  ledger.replace(report, ["caption::main"], 0, "复核人", "增加标题");
  const changingLoader = {
    async get(build, descriptor) {
      const product = await loader.get(build, descriptor);
      ledger.replace(report, [], 1, "复核人", "撤出标题");
      return product;
    }
  };
  const outcome = await new ConfirmationService(ledger, changingLoader, register)
    .confirm(report, ticket("title-review"));
  assert.equal(outcome.status, "blocked");
  assert.equal(register.list().length, 0);
});

test("实际产物复验可复现合法见证，隔离出口不能因此可用", async () => {
  const { report, build, loader, service, ticket } = await setup();
  const result = await reconcileBuild(build, report, loader);
  assert.equal(result.artifacts.every(row => row.state === "verified"), true);
  assert.equal(result.artifacts.find(row => row.id === "label-tools").actualPorts, 3);
  assert.equal(result.witnesses.find(row => row.key === "caption::main").state, "reproduced");
  assert.equal(result.witnesses.find(row => row.key === "short-label::main").state, "held");
  assert.equal(service.prepare(report, ticket("short-caption")).ready, false);
});

test("本机产物响应支持内容版本确认并提供正确媒体类型", async () => {
  const url = new URL("data/builds/editor-winter/artifacts/caption.json", server.url);
  const response = await fetch(url);
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type"), /application\/json/);
  assert.match(response.headers.get("content-security-policy"), /connect-src 'self'/);
  await response.arrayBuffer();
  const validated = await fetch(url, { headers: { "If-None-Match": response.headers.get("etag") } });
  assert.equal(validated.status, 304);
});

test("排版交接使用实际出口返回值，重复签发复用记录，撤出宽度后停止交接", async () => {
  const { report, ledger, workspace, ticket, service, register } = await setup();
  const template = workspace.host.handoffs[0];
  const layout = ticket("layout-review");
  const journal = new HandoffJournal(new MemoryStorage());
  const grant = ledger.replace(report, ["caption::main", "layout::title"], 0, "复核人", "排版");
  const { receipt } = await service.confirm(report, layout);
  assert.equal(journal.save(report, grant, receipt, ticket("title-review"), template).status, "blocked");
  const issued = journal.save(report, grant, receipt, layout, template);
  assert.equal(issued.status, "issued");
  assert.deepEqual(issued.record.values.map(value => value.value), ["冬季目录", 12]);
  assert.deepEqual(issued.record.values.map(value => value.branch), ["main", "title"]);
  assert.equal(journal.save(report, grant, receipt, layout, template).status, "existing");
  const reduced = ledger.replace(report, ["caption::main"], 1, "复核人", "撤出宽度");
  assert.equal(journal.save(report, reduced, receipt, layout, template).status, "blocked");
  assert.equal(recheckHandoff(issued.record, report, reduced, register, workspace.host).current, false);
});
