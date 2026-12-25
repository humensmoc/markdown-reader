/** Hovering a footnote: citations read as sources with clickable links; only highlight comments read as comments. */
const assert = require("node:assert/strict");
const { start } = require("./live-test-harness");

const source = [
  "# 脚注",
  "",
  "正文引用[^4]，另有说明[^n]。",
  "",
  "这是==重点==[^mark-abc]，手写==批注==。[^c]，再次引用[^4]。",
  "",
  "[^4]: Kirill — 经笔记[《General》](references/General.md) - https://example.com/a",
  "[^n]: 没有链接的说明",
  "[^mark-abc]: 我的评论 https://example.com/b",
  "[^c]: 手写评论",
  ""
].join("\n");

async function check(mode) {
  const h = await start({ mode });
  const { page } = h;
  const refs = page.locator(mode === "read" ? ".report-content p .footnote-ref a" : "button.footnote-ref");
  const popover = page.locator("#citeHoverPopover");
  const hover = async (index) => {
    await page.mouse.move(2, 2);
    await popover.waitFor({ state: "hidden" }).catch(() => {});
    await refs.nth(index).hover();
    await popover.waitFor({ state: "visible" });
    return { title: await popover.locator(".cite-hover-title").textContent(), summary: await popover.locator(".cite-hover-summary").textContent(),
      links: await popover.locator("a").evaluateAll((links) => links.map((a) => a.getAttribute("href"))), comment: await popover.evaluate((el) => el.classList.contains("footnote-hover-popover")) };
  };
  try {
    await h.load(source);
    await refs.first().waitFor();
    assert.equal(await refs.count(), 5);
    const cite = await hover(0);
    assert.match(cite.title, /^来源 /);
    assert.equal(cite.summary, "Kirill — 经笔记《General》");
    assert.deepEqual(cite.links, ["references/General.md", "https://example.com/a"]);
    assert.equal(cite.comment, false);
    const before = h.sent.length;
    await popover.locator("a").nth(0).click();
    await hover(0);
    await popover.locator("a").nth(1).click();
    await page.waitForTimeout(50);
    assert.deepEqual(h.sent.slice(before).filter((m) => /^open/.test(m.type)),
      [{ type: "openFile", href: "references/General.md" }, { type: "openExternal", href: "https://example.com/a" }]);
    const note = await hover(1);
    assert.match(note.title, /^脚注 /);
    assert.equal(note.summary, "没有链接的说明");
    for (const [index, text] of [[2, "我的评论 https://example.com/b"], [3, "手写评论"]]) {
      const comment = await hover(index);
      assert.match(comment.title, /^评论/);
      assert.equal(comment.summary, text);
      assert.equal(comment.comment, true);
    }
    assert.match((await hover(4)).title, /^来源 /);
    assert.deepEqual(h.errors, []);
    console.log(`ok - ${mode}: citations, notes and highlight comments are told apart`);
  } finally {
    await h.close();
  }
}

Promise.all([check("read"), check("live")]).catch((error) => { console.error(error); process.exitCode = 1; });
