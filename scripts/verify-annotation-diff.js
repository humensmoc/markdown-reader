// Renders an annotation with change_pairs and archived rounds in read mode and checks
// inline diff, card/body linking, history relocation and the diff view toggles.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const harness = require("./live-test-harness");
const shots = fs.mkdtempSync(path.join(os.tmpdir(), "markdown-reader-annotation-diff-"));

const doc = [
  "# 摘要",
  "",
  "情绪几乎都集中在恋爱线：闪婚、告白被截胡、未经玩家同意就分手、表白被拒。这和系列的设计重心有关：恋爱是事件分支最多、最依赖玩家介入的系统。",
  "",
  "没有某种性格稳定地受欢迎或被讨厌。玩家把性格当作还原原角色的工具。被嫌弃的是三种行为：太好人、渣、不停吵架，评价落在行为上而不是性格标签上。",
  "",
  "<!-- mr-annotation:start",
  'id: "diff-1"',
  'quote: "情绪几乎都集中在恋爱线"',
  'status: "pending_review"',
  "round: 2",
  'round_request: "三种被嫌弃行为的例子别删，保留下来"',
  'change_pairs: [{"before":"玩家把性格当作还原原角色的工具，评价落在行为上而不是性格标签上。","after":"玩家把性格当作还原原角色的工具。被嫌弃的是三种行为：太好人、渣、不停吵架，评价落在行为上而不是性格标签上。"}]',
  'change_quotes: ["玩家把性格当作还原原角色的工具。被嫌弃的是三种行为：太好人、渣、不停吵架，评价落在行为上而不是性格标签上。"]',
  'ai_reply: "已恢复三种行为的例子，并保留上轮的归纳句。"',
  'rounds: [{"round":1,"request":"","change_pairs":[{"before":"玩家把性格当作还原原角色的工具，被嫌弃的是三种行为：太好人、渣、不停吵架。","after":"玩家把性格当作还原原角色的工具，评价落在行为上而不是性格标签上。"},{"before":"","after":"这和系列的设计重心有关：恋爱是事件分支最多、最依赖玩家介入的系统。"}],"change_quotes":[],"ai_changes":[],"ai_reply":"删去了例子，补了一句归纳。","result":"rejected","at":"2026-12-14T02:20:00.000Z"}]',
  "-->",
  "> **批注：情绪几乎都集中在恋爱线**",
  ">",
  "> 是不是因为只有恋爱线设计得足够丰富",
  "<!-- mr-annotation:end -->",
  ""
].join("\n");

(async () => {
  const app = await harness.start({ mode: "read" });
  const { page, errors } = app;
  try {
    await app.load(doc);
    await page.waitForSelector(".annotation-card");
    const card = page.locator(".annotation-card");
    assert.match(await card.locator(".annotation-card-status").textContent(), /第 2 轮/);
    assert.match(await card.locator(".annotation-card-request").textContent(), /例子别删/);
    assert.equal(await card.locator(":scope > .annotation-diff-block").count(), 1, "Current round shows one diff block");

    const added = await page.locator(".report-content mark.annotation-diff-add").allTextContents();
    assert(added.join("").includes("被嫌弃的是三种行为"), "Inline diff marks inserted text");
    const pastCount = await page.locator(".report-content mark.annotation-diff-past").count();
    assert(pastCount > 0, "History change still in the body is highlighted");

    // Body diff -> card block.
    await page.locator(".report-content mark.annotation-diff-add").first().click();
    assert(await card.evaluate((element) => element.classList.contains("is-active")));
    assert(await card.locator(":scope > .annotation-diff-block").evaluate((element) => element.classList.contains("is-current")));
    assert(await page.locator(".report-content mark.annotation-diff-add.is-current").count() > 0);
    await page.screenshot({ path: path.join(shots, "annotation-diff-current.png") });

    // History: rewritten change relocates to its successor; surviving change highlights itself.
    await card.locator(".annotation-round-history > summary").click();
    const historyBlocks = card.locator(".annotation-round .annotation-diff-block");
    assert.equal(await historyBlocks.count(), 2);
    assert.match(await historyBlocks.nth(0).locator(".annotation-diff-state").textContent(), /已被第 2 轮改写/);
    assert.match(await historyBlocks.nth(1).locator(".annotation-diff-state").textContent(), /仍在正文/);
    await historyBlocks.nth(0).click();
    assert.match(await historyBlocks.nth(0).locator(".annotation-diff-note").textContent(), /接替它的第 2 轮改动/);
    assert(await page.locator(".report-content mark.annotation-diff-add.is-current").count() > 0, "Relocated to successor change");
    await historyBlocks.nth(1).click();
    assert(await page.locator(".report-content mark.annotation-diff-past.is-current").count() > 0);
    await page.screenshot({ path: path.join(shots, "annotation-diff-history.png") });

    // Body click on a history change opens the history and marks its block.
    await page.locator(".report-content mark.annotation-diff-past").first().click();
    assert(await historyBlocks.nth(1).evaluate((element) => element.classList.contains("is-current")));

    // Relative-to-original base shows both rounds as diffs.
    await page.locator("#annotationDiffBaseButton").click();
    assert.equal(await page.locator("#annotationDiffBaseButton").textContent(), "相对原文");
    assert.equal(await page.locator(".report-content mark.annotation-diff-past").count(), 0);
    assert(await page.locator(".report-content mark.annotation-diff-add").count() >= 2);
    const deleted = await page.locator(".report-content .annotation-diff-del").evaluateAll((items) => items.map((item) => item.dataset.text));
    assert(deleted.length > 0, "Original base shows text deleted since the first round");
    await page.screenshot({ path: path.join(shots, "annotation-diff-original.png") });
    // Clean view hides deletions.
    await page.locator("#annotationDiffViewButton").click();
    assert.equal(await page.locator(".report-content .annotation-diff-del").first().evaluate((element) => getComputedStyle(element).display), "none");
    await page.locator("#annotationDiffViewButton").click();
    await page.locator("#annotationDiffBaseButton").click();

    // Reject requires a request.
    await card.locator(".annotation-reject-button").click();
    assert.equal(await card.locator(".annotation-reject-error").isVisible(), true);

    // Clicking the active card again clears the highlight.
    await card.locator(".annotation-card-body").click();
    await card.locator(".annotation-card-body").click();
    assert.equal(await card.evaluate((element) => element.classList.contains("is-active")), false);

    assert.deepEqual(errors, []);
    console.log(`Annotation diff verification passed: inline diff, card linking, history relocation, base and view toggles, reject validation. Screenshots: ${shots}`);
  } finally {
    await app.close();
  }
})().catch((error) => { console.error(error); process.exitCode = 1; });
