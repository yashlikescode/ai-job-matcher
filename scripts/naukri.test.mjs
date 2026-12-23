import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";
import test from "node:test";
import { calculateMatch, extractKeywords } from "../src/shared.js";
import { description, candidateProfile, keySkills } from "./fixtures/naukri-job.mjs";

const source = (await readFile(new URL("../src/content.js", import.meta.url), "utf8"))
  .replace('import { calculateMatch } from "./shared.js";', "")
  .split("function createOverlay()")[0];

// Model adjacent inline chips without whitespace, as well as removable controls.
function section({ following = true, visible = true, bodyVisible = true, body = true } = {}) {
  const parts = [description, candidateProfile, ...keySkills, "Python recommended jobs"];
  return {
    following,
    getClientRects: () => visible ? [1] : [],
    querySelector: () => body ? { getClientRects: () => bodyVisible ? [1] : [] } : null,
    cloneNode() {
      const nodes = parts.map(text => ({
        text, prefix: "", suffix: "",
        before(value) { this.prefix += value; },
        after(value) { this.suffix += value; },
        remove() { this.text = ""; }
      }));
      return {
        querySelectorAll(selector) {
          return selector.includes("button") ? nodes.slice(-1) : nodes.slice(0, -1);
        },
        get textContent() { return nodes.map(node => node.prefix + node.text + node.suffix).join(""); }
      };
    }
  };
}

function extract(sections, hasHeader = true) {
  const header = { compareDocumentPosition: node => node.following ? 4 : 2 };
  const context = vm.createContext({
    location: { hostname: "www.naukri.com" },
    Node: { DOCUMENT_POSITION_FOLLOWING: 4 },
    document: {
      getElementById: () => hasHeader ? header : null,
      querySelectorAll: () => sections
    }
  });
  vm.runInContext(source, context);
  return vm.runInContext("getJobText()", context);
}

test("Naukri includes candidate requirements and separates adjacent Key Skills chips", () => {
  const text = extract([section()]);
  assert.ok(text.includes("2+ yrs relevant Java & PMS"));
  assert.ok(text.includes("Hotel/Property Management Systems"));
  assert.ok(text.includes("Java Spring Boot Rest API Development"));
  const expected = [description, candidateProfile, ...keySkills].join(" ");
  assert.deepEqual(extractKeywords(text), extractKeywords(expected));
  assert.equal(calculateMatch("Java", text).jobKeywordCount, 31);
  assert.ok(!text.includes("Python"));
});

test("Naukri ignores earlier and hidden sections and stops at the active job", () => {
  assert.equal(extract([section({ following: false }), section({ visible: false }), section()]), extract([section()]));
  assert.equal(extract([section()], false), "");
  assert.equal(extract([section({ following: false })]), "");
  for (const unavailable of [{ body: false }, { bodyVisible: false }]) {
    // A later section may be a recommendation while the active job is loading.
    assert.equal(extract([section(unavailable), section()]), "");
  }
});
