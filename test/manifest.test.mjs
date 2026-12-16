import assert from "node:assert/strict";
import { readFile, stat } from "node:fs/promises";
import test from "node:test";

const root = new URL("../", import.meta.url);
const read = (path) => readFile(new URL(path, root), "utf8");

test("the package publishes display metadata and declares the DSH versions it supports", async () => {
  const pkg = JSON.parse(await read("package.json"));
  assert.equal(pkg.engines.dsh, ">=0.2.2-rc.1 <0.3.0", "the runtime contract is explicit, not only implied by peers");
  assert.equal(pkg.exports["./icon"], "./icon.svg");
  assert.equal(pkg.exports["./locale/*.json"], "./locale/*.json");
  for (const entry of ["locale/*.json", "icon.svg", "docs/"]) assert.ok(pkg.files.includes(entry), `${entry} ships`);
  for (const file of ["icon.svg", "locale/en.json", "locale/zh.json", "docs/DETAIL.md", "docs/preview.svg"]) {
    assert.ok((await stat(new URL(file, root))).size > 0, `${file} exists`);
  }
});

test("both locales name the same detail document and describe the plugin", async () => {
  const en = JSON.parse(await read("locale/en.json"));
  const zh = JSON.parse(await read("locale/zh.json"));
  for (const locale of [en, zh]) {
    assert.equal(locale.meta.detail, "docs/DETAIL.md");
    assert.ok(locale.meta.title.trim().length > 0);
    assert.ok(locale.meta.description.trim().length > 30, "the description explains the capability");
  }
  assert.notEqual(en.meta.title, zh.meta.title, "the Chinese title is localized");
});

test("the detail document is one image line and the icon stays inside the display limits", async () => {
  const detail = await read("docs/DETAIL.md");
  assert.match(detail, /^!\[[^\]]+\]\(preview\.svg\)\n$/, "exactly one image with meaningful alternative text");
  const icon = await read("icon.svg");
  assert.match(icon, /width="36" height="36" viewBox="0 0 36 36"/);
  assert.doesNotMatch(icon, /<text|<script|foreignObject|onload=/, "the icon is self-contained geometry");
  assert.ok((await stat(new URL("icon.svg", root))).size <= 256 * 1024, "the icon is within the 256 KiB limit");
});
