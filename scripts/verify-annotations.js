const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const ts = require("typescript");

const root = path.join(__dirname, "..");
const source = fs.readFileSync(path.join(root, "src/extension.ts"), "utf8");
let activeDocument;
const vscode = {
  Range: class { constructor(start, end) { this.start = start; this.end = end; } },
  WorkspaceEdit: class {
    edits = [];
    replace(uri, range, text) { this.edits.push({ ...range, text }); }
    insert(uri, position, text) { this.edits.push({ start: position, end: position, text }); }
  },
  workspace: {
    async applyEdit(edit) {
      for (const { start, end, text } of edit.edits.sort((a, b) => b.start - a.start)) {
        activeDocument.content = activeDocument.content.slice(0, start) + text + activeDocument.content.slice(end);
      }
      return true;
    }
  }
};
const backend = { exports: {}, require: (name) => name === "vscode" ? vscode : name === "path" ? path : {} };
vm.createContext(backend);
vm.runInContext(ts.transpileModule(`${source}\nexports.TestProvider = ReportMarkdownEditorProvider;`, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
}).outputText, backend);
const provider = new backend.exports.TestProvider({});

const viewerSource = fs.readFileSync(path.join(root, "media/reportViewer.js"), "utf8");
const viewerAst = ts.createSourceFile("viewer.js", viewerSource, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
const functions = viewerAst.statements.filter(ts.isFunctionDeclaration).map((node) => node.getText(viewerAst)).join("\n");
const frontend = {};
vm.createContext(frontend);
vm.runInContext(functions, frontend);

function document(content) {
  activeDocument = { content, uri: "test.md", getText() { return this.content; }, positionAt(offset) { return offset; }, async save() { return true; } };
  return activeDocument;
}
function annotation(status = "pending_review", id = "test") {
  return [
    "<!-- mr-annotation:start", `id: "${id}"`, 'quote: "原文"',
    ...(status ? [`status: "${status}"`] : []),
    'change_quotes: ["修改后正文"]', 'custom_field: "保留"',
    'resolved_at: "old-time"', "-->", "> **批注：原文**", ">", "> 原要求",
    ">", "> **AI 回复：**", ">", "> 上次改动说明", "<!-- mr-annotation:end -->"
  ].join("\n");
}
function parsed(doc) { return frontend.preprocessMarkdownContent(doc.content).annotations; }

async function verify() {
  for (const eol of ["\n", "\r\n"]) {
    const prefix = '---\ntags: [test]\n---\n# 标题\n\n修改后正文\n\n';
    const oldGuide = "<!-- mr-annotation:ai-guide\n旧版指南\n-->\n\n";
    const sibling = annotation("open", "untouched");
    const doc = document((prefix + oldGuide + annotation() + "\n\n" + sibling).replace(/\n/g, eol));
    await provider.updateAnnotation(doc, { annotationId: "test", comment: "验收失败，请补充条件", status: "open" });
    let item = parsed(doc)[0];
    assert.equal(item.status, "open");
    assert.equal(item.body, "验收失败，请补充条件");
    assert.equal(item.reply, "上次改动说明");
    assert.equal(item.resolvedAt, "");
    assert.equal(item.changeQuotes[0], "修改后正文");
    assert(doc.content.startsWith(prefix.replace(/\n/g, eol)), "Preserve body and frontmatter");
    assert(doc.content.endsWith(sibling.replace(/\n/g, eol)), "Preserve unrelated annotation");
    assert(doc.content.includes('custom_field: "保留"'));
    assert(!doc.content.includes("旧版指南"));
    assert.equal((doc.content.match(/mr-annotation:ai-guide/g) || []).length, 1);
    assert(doc.content.includes('status 改为 "pending_review"'));
    if (eol === "\r\n") assert(!/(?<!\r)\n/.test(doc.content), "Preserve CRLF");

    await provider.updateAnnotation(doc, { annotationId: "test", comment: "修订要求", status: "pending_review" });
    assert.equal(parsed(doc)[0].status, "pending_review");
    await provider.updateAnnotation(doc, { annotationId: "test", comment: "只改文字" });
    assert.equal(parsed(doc)[0].status, "pending_review", "Omitted status preserves current state");
    assert.equal((doc.content.match(/mr-annotation:ai-guide/g) || []).length, 1);
    const beforeInvalid = doc.content;
    await assert.rejects(provider.updateAnnotation(doc, { annotationId: "test", comment: "test", status: "resolved" }));
    assert.equal(doc.content, beforeInvalid, "Reject resolving through edit message");
    await provider.resolveAnnotation(doc, { annotationId: "test" });
    item = parsed(doc)[0];
    assert.equal(item.status, "resolved");
    assert(Number.isFinite(Date.parse(item.resolvedAt)));
    assert.equal(item.reply, "上次改动说明");
  }

  const legacy = document("# 原正文\n\n" + annotation(null));
  assert.equal(parsed(legacy)[0].status, "open");
  await provider.updateAnnotation(legacy, { annotationId: "test", comment: "补充要求", status: "pending_review" });
  assert.equal(parsed(legacy)[0].status, "pending_review");
  assert.equal((legacy.content.match(/mr-annotation:ai-guide/g) || []).length, 1);
  assert(legacy.content.startsWith("# 原正文\n\n"));

  const fresh = document("# 新文档\n");
  await provider.insertAnnotation(fresh, { selectedText: "新文档", comment: "请修改" });
  assert.equal(parsed(fresh)[0].status, "open");
  assert(fresh.content.includes("pending_review"));
  assert(fresh.content.includes("ai_reply"));
  assert(fresh.content.includes("ai_changes"));

  // Structured metadata ai_reply & ai_changes keep blockquote clean and survive edit/resolve.
  const structured = document([
    "# 标题", "", "新正文", "",
    "<!-- mr-annotation:start",
    'id: "structured-1"',
    'quote: "原正文"',
    'status: "pending_review"',
    'change_quotes: ["新正文"]',
    'ai_changes: ["删除了旧文案", "改写为新正文"]',
    'ai_reply: "已完成修改\\n请验收"',
    "-->",
    "> **批注：原正文**",
    ">",
    "> 去掉",
    "<!-- mr-annotation:end -->"
  ].join("\n"));
  let structuredItem = parsed(structured)[0];
  assert.equal(structuredItem.body, "去掉");
  assert.equal(structuredItem.reply, "已完成修改\n请验收");
  assert.deepEqual(Array.from(structuredItem.aiChanges), ["删除了旧文案", "改写为新正文"]);
  await provider.updateAnnotation(structured, { annotationId: "structured-1", comment: "补充说明", status: "open" });
  structuredItem = parsed(structured)[0];
  assert.equal(structuredItem.body, "补充说明");
  assert.equal(structuredItem.reply, "已完成修改\n请验收");
  assert.deepEqual(Array.from(structuredItem.aiChanges), ["删除了旧文案", "改写为新正文"]);
  await provider.resolveAnnotation(structured, { annotationId: "structured-1" });
  structuredItem = parsed(structured)[0];
  assert.equal(structuredItem.status, "resolved");
  assert.equal(structuredItem.reply, "已完成修改\n请验收");
  assert.deepEqual(Array.from(structuredItem.aiChanges), ["删除了旧文案", "改写为新正文"]);

  // Legacy inline same-line **AI 回复：** in blockquote should split cleanly into reply.
  const inlineReplyDoc = document([
    "# 标题", "",
    "<!-- mr-annotation:start",
    'id: "inline-1"',
    'quote: "原选文"',
    'status: "resolved"',
    "-->",
    "> **批注：原选文**",
    ">",
    "> 去掉",
    ">",
    "> **AI 回复：** 已删除 `src/ui/WordsPanel.js` 副标题。",
    "<!-- mr-annotation:end -->"
  ].join("\n"));
  const inlineItem = parsed(inlineReplyDoc)[0];
  assert.equal(inlineItem.body, "去掉");
  assert.equal(inlineItem.reply, "已删除 `src/ui/WordsPanel.js` 副标题。");

  // Rejecting archives the current round (change_pairs, reply) into rounds and opens the next round.
  for (const eol of ["\n", "\r\n"]) {
    const rounds = document([
      "# 标题", "", "评价落在行为上。", "",
      "<!-- mr-annotation:start",
      'id: "round-1"',
      'quote: "被嫌弃的是三种行为"',
      'status: "pending_review"',
      'change_pairs: [{"before":"被嫌弃的是三种行为：渣。","after":"评价落在行为上。"}]',
      'change_quotes: ["评价落在行为上。"]',
      'ai_changes: ["删掉例子"]',
      'ai_reply: "已删去例子"',
      'custom_field: "保留"',
      "-->",
      "> **批注：被嫌弃的是三种行为**",
      ">",
      "> 精简一下",
      "<!-- mr-annotation:end -->"
    ].join(eol));
    let roundItem = parsed(rounds)[0];
    assert.equal(roundItem.round, 1);
    assert.deepEqual(JSON.parse(JSON.stringify(roundItem.changePairs)), [{ before: "被嫌弃的是三种行为：渣。", after: "评价落在行为上。" }]);
    await provider.rejectAnnotation(rounds, { annotationId: "round-1", comment: "例子别删 --> 保留" });
    roundItem = parsed(rounds)[0];
    assert.equal(roundItem.status, "open");
    assert.equal(roundItem.round, 2);
    assert.equal(roundItem.roundRequest, "例子别删 --> 保留");
    assert.equal(roundItem.body, "精简一下", "Original request stays in the blockquote");
    assert.equal(roundItem.reply, "", "Current reply cleared after archiving");
    assert.equal(roundItem.changePairs.length, 0);
    assert.equal(roundItem.changeQuotes.length, 0);
    assert.equal(roundItem.rounds.length, 1);
    assert.equal(roundItem.rounds[0].round, 1);
    assert.equal(roundItem.rounds[0].result, "rejected");
    assert.equal(roundItem.rounds[0].aiReply, "已删去例子");
    assert.equal(roundItem.rounds[0].changePairs[0].after, "评价落在行为上。");
    assert(rounds.content.includes('custom_field: "保留"'));
    assert(!/--> 保留/.test(rounds.content), "Escape comment terminators inside metadata");
    assert.equal((rounds.content.match(/mr-annotation:ai-guide/g) || []).length, 1);
    if (eol === "\r\n") assert(!/(?<!\r)\n/.test(rounds.content), "Preserve CRLF on reject");

    for (let index = 0; index < 4; index += 1) {
      await provider.rejectAnnotation(rounds, { annotationId: "round-1", comment: `第 ${index + 3} 轮要求` });
    }
    roundItem = parsed(rounds)[0];
    assert.equal(roundItem.round, 6);
    assert.equal(roundItem.rounds.length, 3, "Keep only the latest three archived rounds");
    assert.deepEqual(Array.from(roundItem.rounds.map((entry) => entry.round)), [3, 4, 5]);
    await provider.resolveAnnotation(rounds, { annotationId: "round-1" });
    await assert.rejects(provider.rejectAnnotation(rounds, { annotationId: "round-1", comment: "再改" }));
  }

  // Character diff keeps shared text and reports deletions and insertions in order.
  const ops = Array.from(frontend.computeAnnotationTextDiff("A、B、C。", "A。")).map((op) => `${op.type}:${op.text}`);
  assert.deepEqual(ops, ["equal:A", "delete:、B、C", "equal:。"]);
  assert.deepEqual(Array.from(frontend.computeAnnotationTextDiff("", "新增")).map((op) => op.type), ["insert"]);

  console.log("Annotation workflow verification passed: pending review, reopen, reject rounds, resolve, guide upgrade, structured ai_reply/ai_changes, legacy inline reply, text diff, preservation and CRLF.");
}

verify().catch((error) => { console.error(error); process.exitCode = 1; });
