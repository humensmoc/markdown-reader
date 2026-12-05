/**
 * Verifies extension-side Markdown link and Obsidian wikilink resolution in `src/reportData.ts`.
 */
const assert = require("node:assert/strict");
const fs = require("node:fs");
const Module = require("node:module");
const os = require("node:os");
const path = require("node:path");

class Uri {
  constructor(fsPath) {
    this.fsPath = fsPath;
    this.scheme = "file";
  }
  static file(fsPath) {
    return new Uri(fsPath);
  }
  toString() {
    return `file://${this.fsPath}`;
  }
}

const vscodeStub = {
  Uri,
  workspace: { getWorkspaceFolder: () => undefined },
  window: { showErrorMessage() {}, showWarningMessage() {} }
};

const originalLoad = Module._load;
Module._load = function patchedLoad(request, parent, isMain) {
  if (request === "vscode") return vscodeStub;
  return originalLoad.call(this, request, parent, isMain);
};

const {
  clearVaultNameIndexCache,
  locateMarkdownFile,
  resolveVaultRoot
} = require("../out/reportData.js");

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "mr-links-test-"));
try {
  fs.mkdirSync(path.join(tmpRoot, ".obsidian"), { recursive: true });
  fs.mkdirSync(path.join(tmpRoot, "_AI生成", "Project"), { recursive: true });
  fs.mkdirSync(path.join(tmpRoot, "AI", "VibeCoding"), { recursive: true });
  fs.mkdirSync(path.join(tmpRoot, "Notes", "Nested"), { recursive: true });

  const docDir = path.join(tmpRoot, "_AI生成", "Project");
  const siblingFile = path.join(docDir, "同级文档.md");
  const workflowFile = path.join(tmpRoot, "AI", "VibeCoding", "人机协作开发工作流调研.md");
  const spacedFile = path.join(tmpRoot, "Notes", "Nested", "My Spaced Note.md");

  fs.writeFileSync(siblingFile, "# sibling\n");
  fs.writeFileSync(workflowFile, "# workflow\n");
  fs.writeFileSync(spacedFile, "# spaced\n");

  clearVaultNameIndexCache();

  // 1. Document-relative link.
  assert.equal(locateMarkdownFile("./同级文档.md", docDir, tmpRoot), siblingFile);
  assert.equal(locateMarkdownFile("同级文档", docDir, tmpRoot), siblingFile);

  // 2. Vault-relative link.
  assert.equal(locateMarkdownFile("AI/VibeCoding/人机协作开发工作流调研", docDir, tmpRoot), workflowFile);
  assert.equal(locateMarkdownFile("/AI/VibeCoding/人机协作开发工作流调研.md", docDir, tmpRoot), workflowFile);

  // 3. Bare Obsidian wikilink in a different folder, with and without .md / #heading.
  assert.equal(locateMarkdownFile("人机协作开发工作流调研", docDir, tmpRoot), workflowFile);
  assert.equal(locateMarkdownFile("人机协作开发工作流调研.md", docDir, tmpRoot), workflowFile);
  assert.equal(locateMarkdownFile("人机协作开发工作流调研.md#第三节", docDir, tmpRoot), workflowFile);

  // 4. Partial subpath wikilink.
  assert.equal(locateMarkdownFile("VibeCoding/人机协作开发工作流调研", docDir, tmpRoot), workflowFile);

  // 5. URL-encoded Chinese and spaces.
  assert.equal(
    locateMarkdownFile(`${encodeURIComponent("人机协作开发工作流调研")}.md`, docDir, tmpRoot),
    workflowFile
  );
  assert.equal(locateMarkdownFile("My%20Spaced%20Note.md", docDir, tmpRoot), spacedFile);

  // 6. Newly created note after cache warm-up must still resolve.
  const newlyAdded = path.join(tmpRoot, "Notes", "新建笔记.md");
  fs.writeFileSync(newlyAdded, "# new\n");
  assert.equal(locateMarkdownFile("新建笔记", docDir, tmpRoot), newlyAdded);

  // 7. Missing file and anchor-only links return null.
  assert.equal(locateMarkdownFile("完全不存在的文章.md", docDir, tmpRoot), null);
  assert.equal(locateMarkdownFile("#仅锚点", docDir, tmpRoot), null);

  console.log("ok - synthetic unit checks passed");
} finally {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
}

// 8. Real document check if present on this machine.
const reportedDoc =
  "/Users/ahs/Documents/快捷指令/_AI生成/Project/个人 Web 小应用通用工程规范与多项目品牌统一方法论.md";
if (fs.existsSync(reportedDoc)) {
  const docDir = path.dirname(reportedDoc);
  const vaultRoot = resolveVaultRoot(docDir, undefined);
  assert.equal(vaultRoot, "/Users/ahs/Documents/快捷指令");

  const expectedTargets = [
    "人机协作开发工作流调研",
    "数据密集型网站前端标杆与密集数据表可用性参考",
    "网页前端设计灵感网站精选",
    "LocalMark 服务器存储迁移与网页版实施方案"
  ];
  for (const name of expectedTargets) {
    const resolved = locateMarkdownFile(`${name}.md`, docDir, vaultRoot);
    assert.ok(resolved && fs.existsSync(resolved), `expected wikilink [[${name}]] to resolve, got ${resolved}`);
    console.log(`ok - [[${name}]] -> ${path.relative(vaultRoot, resolved)}`);
  }
}

console.log("\nLink resolution verification passed.");
