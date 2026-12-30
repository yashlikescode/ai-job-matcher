import { calculateMatch } from "../src/shared.js";
import { enabledResumes } from "../src/resumes.js";
import { isOracleCandidateSite, isSupportedJobSite } from "../src/job-sites.js";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";
import test from "node:test";

const source = (await readFile(new URL("../src/content.js", import.meta.url), "utf8"))
  .replace(/^import .*;\n/gm, "");

function element() {
  const classes = new Set();
  const properties = new Map();
  return {
    style: {
      setProperty: (key, value, priority) => properties.set(key, { value, priority }),
      removeProperty: key => properties.delete(key),
      getPropertyValue: key => properties.get(key)?.value ?? "",
      getPropertyPriority: key => properties.get(key)?.priority ?? ""
    },
    classList: {
      contains: value => classes.has(value),
      remove: value => classes.delete(value),
      toggle(value, force = !classes.has(value)) {
        if (force) classes.add(value);
        else classes.delete(value);
        return force;
      }
    },
    attributes: {},
    setAttribute(key, value) { this.attributes[key] = value; },
    addEventListener(type, callback) { this[type] = callback; },
    contains(node) { return node === this; },
    setPointerCapture(id) { this.capturedPointer = id; },
    hasPointerCapture(id) { return this.capturedPointer === id; },
    releasePointerCapture() { this.capturedPointer = undefined; },
    children: [],
    replaceChildren() { this.children = []; },
    append(...children) { this.children.push(...children); }
  };
}

async function setup(savedMode, initialText = "", savedValues = {}, hostname = "www.linkedin.com", href = "https://www.linkedin.com/careers/jobs/first", querySelector) {
  const requests = [];
  const replies = [];
  let host;
  let changed;
  let mutation;
  let jobText = initialText;
  let pageText = "Current page text with Java and Python skills";
  let holdResume = false;
  let releaseResume;
  let disconnected = false;
  let apiError;
  let messageListener;
  const timers = [];
  const nodes = Object.fromEntries([
    "#compact", "#meter-only", "#comparison", ".columns", ".panel", ".title", ".header", ".resize-handle", "#toggle", "#close", "#score-page", ".settings", ".score", ".score-ring", ".summary", ".matched", ".missing", ".comparison-scores"
  ].map(key => [key, element()]));
  nodes["#comparison"].content = { firstElementChild: {
    cloneNode() {
      const parts = Object.fromEntries([".filename", ".score", ".score-ring", ".summary", ".matched", ".missing", ".comparison-scores"]
        .map(key => [key, element()]));
      parts[".score-ring"].cloneNode = () => ({ textContent: parts[".score"].textContent });
      parts[".matched"].nextElementSibling = element();
      parts[".missing"].nextElementSibling = element();
      if (!nodes[".columns"].children.length) Object.assign(nodes, parts);
      return { querySelector: key => parts[key] };
    }
  } };
  const shadow = {
    querySelector: key => nodes[key],
    querySelectorAll: () => [],
    getElementById: key => nodes[`#${key}`] ?? nodes[`.${key}`]
  };
  nodes[".panel"].getBoundingClientRect = () => {
    const border = /box-sizing:\s*border-box/.test(shadow.innerHTML) ? 0 : 2;
    return {
      width: (parseFloat(nodes[".panel"].style.getPropertyValue("width")) || 302) + border,
      height: (parseFloat(nodes[".panel"].style.getPropertyValue("height")) || 620) + border
    };
  };
  const storage = { panelMode: savedMode, ...savedValues };
  const context = vm.createContext({
    location: { hostname, href, get pathname() { return new URL(this.href).pathname; } },
    window: { innerWidth: 1000, innerHeight: 800, addEventListener(type, callback) { this[type] = callback; } },
    document: {
      querySelector,
      documentElement: { append: node => { host = node; } },
      getElementById: () => host,
      createElement: () => ({
        ...element(),
        remove() { if (host === this) host = undefined; },
        getBoundingClientRect() {
          const width = nodes[".panel"].classList.contains("collapsed") ? 50 : nodes[".panel"].getBoundingClientRect().width;
          const right = context.window.innerWidth - (parseFloat(this.style.getPropertyValue("right")) || 16);
          return { width, height: 50, right, top: parseFloat(this.style.getPropertyValue("top")) || 72 };
        },
        attachShadow() { this.shadowRoot = shadow; return shadow; }
      })
    },
    chrome: {
      runtime: { id: "test", onMessage: { addListener(listener) { messageListener = listener; } }, getURL: path => `chrome-extension://test/${path}`, sendMessage(message) {
        if (apiError) throw apiError;
        requests.push(message);
        return new Promise((resolve, reject) => replies.push({ resolve, reject }));
      } },
      storage: {
        local: {
          get: async key => {
            if (apiError) throw apiError;
            if (key.includes("resume") && holdResume) {
              await new Promise(resolve => { releaseResume = resolve; });
            }
            return Array.isArray(key) ? Object.fromEntries(key.map(name => [name, storage[name]])) : { [key]: storage[key] };
          },
          set: async values => {
            if (apiError) throw apiError;
            const changes = {};
            for (const [key, newValue] of Object.entries(values)) {
              changes[key] = { oldValue: storage[key], newValue };
              storage[key] = newValue;
            }
            changed(changes, "local");
          }
        },
        onChanged: { addListener: listener => { changed = listener; } }
      }
    },
    MutationObserver: class {
      constructor(callback) { mutation = callback; }
      observe() {}
      disconnect() { disconnected = true; }
    },
    setTimeout: callback => { timers.push(callback); return timers.length; },
    clearTimeout: () => { timers.length = 0; },
    calculateMatch, enabledResumes, isOracleCandidateSite, isSupportedJobSite,
    currentJobText: () => jobText,
    currentPageText: () => pageText
  });
  vm.runInContext(source, context);
  if (!querySelector) context.getJobText = context.currentJobText;
  context.getPageText = context.currentPageText;
  const settle = async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); };
  await settle();
  return {
    nodes, storage, requests,
    ping() {
      let response;
      messageListener({ type: "PING_CONTENT" }, {}, value => { response = value; });
      return response;
    },
    replaceHost() { host = { remove() { host = undefined; } }; },
    async reply(index, result) { replies[index].resolve(result); await settle(); },
    async rejectReply(index, error) { replies[index].reject(error); await settle(); },
    invalidate({ keepRuntimeId = false, throwingRuntime = false } = {}) {
      apiError = new Error('Extension context invalidated.');
      if (throwingRuntime) {
        Object.defineProperty(context.chrome, 'runtime', { get() { throw apiError; } });
      } else if (!keepRuntimeId) {
        delete context.chrome.runtime.id;
      }
    },
    get disconnected() { return disconnected; },
    async setValues(values) { await context.chrome.storage.local.set(values); await this.flush(); },
    get host() { return host; },
    get collapsed() { return nodes[".panel"].classList.contains("collapsed"); },
    async flush() {
      await settle();
      while (timers.length) { timers.shift()(); await settle(); }
    },
    async navigate(text, url) {
      if (url) context.location.href = url;
      jobText = text; mutation(); await this.flush();
    },
    setPageText(text) { pageText = text; },
    startPendingAnalysis() {
      holdResume = true;
      jobText = "New description";
      mutation();
      timers.shift()();
    },
    async finishPendingAnalysis() { holdResume = false; releaseResume(); await settle(); },
    async setMode(mode) { await context.chrome.storage.local.set({ panelMode: mode }); await this.flush(); }
  };
}

test("legacy Naukri URLs work without career in the address", async () => {
  const page = await setup("expanded", "Java developer job description", {}, "www.naukri.com", "https://www.naukri.com/job-listings-java-developer");
  assert.equal(page.host.style.getPropertyValue("display"), "block");
  assert.equal(page.collapsed, false);
});

test("BNY meter waits for the Oracle job description and clears on return to search", async () => {
  const host = "eofe.fa.us2.oraclecloud.com";
  const site = `https://${host}/hcmUI/CandidateExperience/en/sites/CX_3001`;
  const body = textContent => ({ textContent, cloneNode: () => ({ textContent, querySelectorAll: () => [] }) });
  const about = body("About Us and other jobs with Python. ".repeat(12));
  let description = null;
  const page = await setup("meter", "", {
    resume: { text: "Java Spring Boot" }, selectedModels: ["test/one"]
  }, host, site + "/job/84743", selector => {
    if (selector === ".job-details__description-content[data-bind*='.job.description']") return description;
    if (selector === "main" || selector === ".job-details__description-content") return about;
    return null;
  });
  const score = () => page.nodes["#compact"].children[0].children[0].textContent;
  assert.equal(score(), "—");
  assert.equal(page.requests.length, 0);
  description = body("Java and Spring Boot");
  await page.navigate("");
  assert.equal(score(), "100%");
  assert.equal(page.requests[0].jobText, description.textContent);
  await page.navigate("", site + "/jobs");
  assert.equal(score(), "—");
  assert.equal(page.requests.length, 1);
});

test("switching to meter in another tab cannot add an empty circle on unsupported pages", async () => {
  const host = "eofe.fa.us2.oraclecloud.com";
  const page = await setup("auto", "", {}, host, `https://${host}/hcmUI/employee`);
  await page.setMode("meter");
  assert.equal(page.host, undefined);
});

test("automatic panel follows description availability, including SPA navigation", async () => {
  const page = await setup();
  assert.equal(page.collapsed, true);
  assert.equal(page.nodes["#toggle"].attributes["aria-expanded"], "false");
  await page.navigate("Java developer job description");
  assert.equal(page.collapsed, false);
  assert.equal(page.nodes["#toggle"].attributes["aria-expanded"], "true");
  await page.navigate("");
  assert.equal(page.collapsed, true);
});

test("idle overlays remain visible and answer recovery checks", async () => {
  const page = await setup();
  assert.equal(page.host.style.getPropertyValue("display"), "block");
  assert.equal(page.nodes["#score-page"].hidden, false);
  assert.equal(page.ping().ok, true);
  page.invalidate();
  assert.equal(page.ping(), undefined);
  assert.equal(page.host, undefined);
});

test("a disconnected script cannot remove the replacement overlay", async () => {
  const page = await setup();
  page.replaceHost();
  const replacement = page.host;
  page.invalidate();
  await page.navigate("");
  assert.equal(page.disconnected, true);
  assert.equal(page.host, replacement);
});

test("manual scoring is offered only on pages without a detected description", async () => {
  const page = await setup(undefined, "", {
    resume: { text: "Java resume" }, selectedModels: ['test/one']
  });
  const button = page.nodes["#score-page"];
  assert.equal(button.hidden, false);
  assert.equal(page.collapsed, true);
  button.click();
  assert.equal(button.hidden, true);
  await page.flush();
  assert.equal(page.collapsed, false);
  assert.equal(page.requests.length, 1);
  assert.equal(page.requests[0].jobText, "Current page text with Java and Python skills");
  await page.reply(0, { score: 75 });
  assert.equal(button.hidden, true);
  await page.navigate("");
  assert.equal(button.hidden, true);
  assert.equal(page.requests.length, 1);
  await page.navigate("", "https://www.linkedin.com/careers/jobs/second");
  assert.equal(button.hidden, false);
  assert.equal(page.collapsed, true);
  await page.navigate("Detected job description");
  assert.equal(button.hidden, true);
  assert.equal(page.requests.length, 2);
});

test("manual scoring leaves the action available if the page has no text", async () => {
  const page = await setup();
  page.setPageText("");
  page.nodes["#score-page"].click();
  await page.flush();
  assert.equal(page.nodes["#score-page"].hidden, false);
  assert.equal(page.requests.length, 0);
});

test("manual expand and collapse override detection and survive reloads", async () => {
  const page = await setup();
  page.nodes["#toggle"].click();
  await page.flush();
  assert.equal(page.storage.panelMode, "expanded");
  await page.navigate("Java developer job description");
  await page.navigate("");
  assert.equal(page.collapsed, false);
  assert.equal((await setup(page.storage.panelMode)).collapsed, false);
  page.nodes["#toggle"].click();
  await page.flush();
  await page.navigate("Another job description");
  assert.equal(page.collapsed, true);
  assert.equal((await setup(page.storage.panelMode, "Job description")).collapsed, true);
});

test("close persists through navigation and reload; settings can restore automatic mode", async () => {
  const page = await setup(undefined, "Java job description");
  page.nodes["#close"].click();
  await page.flush();
  assert.equal(page.storage.panelMode, "closed");
  assert.equal(page.host.style.getPropertyValue("display"), "none");
  await page.navigate("Another job");
  assert.equal(page.host.style.getPropertyValue("display"), "none");
  const reloaded = await setup("closed", "Job description");
  assert.equal(reloaded.host, undefined);
  await reloaded.setMode("auto");
  assert.equal(reloaded.host.style.getPropertyValue("display"), "block");
  assert.equal(reloaded.collapsed, false);
  await reloaded.navigate("");
  assert.equal(reloaded.collapsed, true);
});

test("restoring automatic mode clears manual sizing on open pages", async () => {
  const page = await setup("expanded");
  assert.equal(page.collapsed, false);
  await page.setMode("auto");
  assert.equal(page.collapsed, true);
  await page.navigate("Job description");
  assert.equal(page.collapsed, false);
});

test("toolbar expanded setting restores closed panels with or without a job description", async () => {
  for (const text of ["", "Java job description"]) {
    const page = await setup("closed", text);
    assert.equal(page.host, undefined);
    await page.setMode("expanded");
    assert.equal(page.host.style.getPropertyValue("display"), "block");
    assert.equal(page.collapsed, false);
    page.nodes["#close"].click();
    await page.flush();
    assert.equal(page.host.style.getPropertyValue("display"), "none");
    await page.setMode("expanded");
    assert.equal(page.host.style.getPropertyValue("display"), "block");
    assert.equal(page.collapsed, false);
  }
});

test("closing while analysis awaits resume storage keeps the panel hidden", async () => {
  const page = await setup();
  page.startPendingAnalysis();
  page.nodes["#close"].click();
  await page.flush();
  assert.equal(page.host.style.getPropertyValue("display"), "none");
  await page.finishPendingAnalysis();
  assert.equal(page.host.style.getPropertyValue("display"), "none");
  assert.equal(page.storage.panelMode, "closed");
});


test("selected model scores appear independently and old job responses are ignored", async () => {
  const page = await setup('auto', 'First job', {
    resume: { text: 'Java developer resume' },
    selectedModels: ['js-similarity', 'test/one', 'test/two'],
    freeModels: [{ id: 'test/one', name: 'Model One' }, { id: 'test/two', name: 'Model Two' }]
  });
  const cards = () => page.nodes['.comparison-scores'].children;
  assert.equal(page.requests.length, 2);
  assert.equal(cards().length, 2);
  assert.equal(cards()[0].children[0].textContent, '…');
  assert.equal(cards()[0].children[0].style.getPropertyValue('--score'), '0%');
  await page.reply(0, { score: 34 });
  assert.equal(cards()[0].children[0].textContent, '34%');
  assert.equal(cards()[0].children[0].style.getPropertyValue('--score'), '34%');
  assert.equal(cards()[1].children[0].textContent, '…');
  await page.navigate('Second job');
  assert.equal(page.requests.length, 4);
  await page.reply(1, { score: 99 });
  assert.equal(cards()[1].children[0].textContent, '…');
  await page.reply(2, { score: 45 });
  await page.reply(3, { error: 'Rate limit reached' });
  assert.equal(cards()[0].children[0].textContent, '45%');
  assert.equal(cards()[0].children[0].style.getPropertyValue('--score'), '45%');
  assert.equal(cards()[1].children[0].textContent, '—');
  assert.equal(cards()[1].children[0].style.getPropertyValue('--score'), '0%');
  assert.equal(cards()[1].children[2].textContent, 'Rate limit reached');
  assert.equal(cards()[1].children[3].textContent, 'Retry');
  await page.setValues({ selectedModels: ['test/one'] });
  assert.equal(cards().length, 1);
  assert.equal(cards()[0].children[1].textContent, 'Model One');
});

test("AI scoring waits for both a resume and a description", async () => {
  for (const [description, resume] of [['Job', undefined], ['', { text: 'Resume' }]]) {
    const page = await setup('auto', description, { resume, selectedModels: ['test/one'] });
    assert.equal(page.requests.length, 0);
    assert.equal(page.nodes['.comparison-scores'].children[0].children[0].textContent, '—');
  }
});

test("resizing follows the dragged corner and preserves the opposite edges across tabs", async () => {
  const page = await setup("expanded", "Job description");
  const panel = page.nodes[".panel"];
  const handle = page.nodes[".resize-handle"];
  const pointer = (x, y) => ({ target: handle, isPrimary: true, button: 0, pointerId: 5, clientX: x, clientY: y, preventDefault() {} });
  const initialRight = page.host.getBoundingClientRect().right;
  const initialLeft = initialRight - panel.getBoundingClientRect().width;
  panel.pointerdown(pointer(900, 600));
  panel.pointermove(pointer(908, 560));
  assert.equal(panel.getBoundingClientRect().width, 310);
  assert.equal(panel.getBoundingClientRect().height, 580);
  assert.equal(page.host.getBoundingClientRect().right - panel.getBoundingClientRect().width, initialLeft);
  assert.equal(page.host.getBoundingClientRect().top, 72);
  panel.pointerup(pointer(908, 560));
  await page.flush();
  assert.equal(page.storage.panelLayout.width, 310);
  assert.equal(page.storage.panelLayout.height, 580);
  const otherTab = await setup("expanded", "Job description", { panelLayout: page.storage.panelLayout });
  await otherTab.flush();
  assert.equal(otherTab.nodes[".panel"].getBoundingClientRect().width, 310);
  assert.equal(otherTab.host.getBoundingClientRect().right - otherTab.nodes[".panel"].getBoundingClientRect().width, initialLeft);
  assert.doesNotMatch(page.host.shadowRoot.innerHTML, /transition:\s*width/);
});

test("dragged position persists and is shared by newly opened tabs", async () => {
  const page = await setup("expanded");
  const panel = page.nodes[".panel"];
  const title = page.nodes[".title"];
  const pointer = (target, x, y) => ({ target, isPrimary: true, button: 0, pointerId: 4, clientX: x, clientY: y, preventDefault() {} });
  panel.pointerdown(pointer(title, 800, 90));
  panel.pointermove(pointer(title, 650, 180));
  panel.pointerup(pointer(title, 650, 180));
  await page.flush();
  const savedLayout = page.storage.panelLayout;
  assert.equal(savedLayout.right, 166);
  assert.equal(savedLayout.top, 162);
  const otherTab = await setup("expanded", "Job description", { panelLayout: savedLayout });
  assert.equal(otherTab.host.style.getPropertyValue("right"), "166px");
  assert.equal(otherTab.host.style.getPropertyValue("top"), "162px");
});

test("background updates do not reset an active drag or resize", async () => {
  for (const selector of [".title", ".resize-handle"]) {
    const original = { right: 100, top: 100, width: 302, height: 500 };
    const page = await setup("expanded", "Job description", { panelLayout: original });
    const panel = page.nodes[".panel"];
    const target = page.nodes[selector];
    const pointer = (x, y) => ({ target, isPrimary: true, button: 0, pointerId: 9, clientX: x, clientY: y, preventDefault() {} });
    panel.pointerdown(pointer(800, 400));
    panel.pointermove(pointer(750, 450));
    const right = page.host.style.getPropertyValue("right");
    const top = page.host.style.getPropertyValue("top");
    const width = panel.style.getPropertyValue("width");
    const height = panel.style.getPropertyValue("height");
    await page.navigate("Updated job description");
    await page.setValues({ panelLayout: original });
    assert.equal(page.host.style.getPropertyValue("right"), right);
    assert.equal(page.host.style.getPropertyValue("top"), top);
    assert.equal(panel.style.getPropertyValue("width"), width);
    assert.equal(panel.style.getPropertyValue("height"), height);
    panel.pointerup(pointer(750, 450));
    await page.navigate("Another job description");
    assert.equal(page.host.style.getPropertyValue("right"), right);
    assert.equal(page.host.style.getPropertyValue("top"), top);
    assert.equal(panel.style.getPropertyValue("width"), width);
    assert.equal(panel.style.getPropertyValue("height"), height);
  }
});

test("moving the collapsed panel saves its position without losing expanded dimensions", async () => {
  const page = await setup("collapsed", "", { panelLayout: { right: 100, top: 100, width: 400, height: 450 } });
  const panel = page.nodes[".panel"];
  const target = page.nodes[".header"];
  const pointer = (x, y) => ({ target, isPrimary: true, button: 0, pointerId: 8, clientX: x, clientY: y, preventDefault() {} });
  panel.pointerdown(pointer(800, 100));
  panel.pointermove(pointer(700, 150));
  panel.pointerup(pointer(700, 150));
  await page.navigate("Updated job description");
  assert.equal(page.storage.panelLayout.right, 200);
  assert.equal(page.storage.panelLayout.top, 150);
  assert.equal(page.storage.panelLayout.width, 400);
  assert.equal(page.storage.panelLayout.height, 450);
  assert.equal(page.host.style.getPropertyValue("right"), "200px");
  assert.equal(page.host.style.getPropertyValue("top"), "150px");
});

test("expanded panel drags from its title and ignores content and toggle presses", async () => {
  const page = await setup("expanded");
  const panel = page.nodes[".panel"];
  const pointer = (target, x, y) => ({ target, isPrimary: true, button: 0, pointerId: 1, clientX: x, clientY: y, preventDefault() {} });
  for (const target of [page.nodes[".summary"], page.nodes["#toggle"]]) {
    panel.pointerdown(pointer(target, 800, 90));
    panel.pointermove(pointer(target, 700, 140));
    assert.equal(page.host.style.getPropertyValue("top"), "");
  }
  const title = page.nodes[".title"];
  panel.pointerdown(pointer(title, 800, 90));
  panel.pointermove(pointer(title, 700, 140));
  assert.equal(page.host.style.getPropertyValue("right"), "116px");
  assert.equal(page.host.style.getPropertyValue("top"), "122px");
  assert.equal(page.host.style.getPropertyValue("bottom"), "auto");
  panel.pointerup(pointer(title, 700, 140));
  assert.equal(title.capturedPointer, undefined);
  assert.equal(panel.classList.contains("dragging"), false);
});

test("collapsed plus and its surrounding area drag without expanding and stay on screen", async () => {
  for (const selector of ["#toggle", ".header", ".panel"]) {
    const page = await setup("collapsed");
    const panel = page.nodes[".panel"];
    const target = page.nodes[selector];
    const pointer = (x, y) => ({ target, isPrimary: true, button: 0, pointerId: 2, clientX: x, clientY: y, preventDefault() {} });
    panel.pointerdown(pointer(960, 90));
    panel.pointermove(pointer(962, 91));
    assert.equal(page.host.style.getPropertyValue("top"), "");
    panel.pointermove(pointer(-200, 1000));
    assert.equal(page.host.style.getPropertyValue("right"), "942px");
    assert.equal(page.host.style.getPropertyValue("top"), "742px");
    panel.pointerup(pointer(-200, 1000));
    let prevented = false;
    let stopped = false;
    panel.click({ detail: 1, preventDefault() { prevented = true; }, stopImmediatePropagation() { stopped = true; } });
    assert.equal(prevented, true);
    assert.equal(stopped, true);
    assert.equal(page.collapsed, true);
    // The next stationary click still expands normally.
    panel.pointerdown(pointer(20, 760));
    panel.pointerup(pointer(20, 760));
    panel.click({ detail: 1, preventDefault() { assert.fail("Click should work"); } });
    page.nodes["#toggle"].click();
    await page.flush();
    assert.equal(page.collapsed, false);
    panel.transitionend();
    assert.equal(page.host.style.getPropertyValue("right"), "690px");
  }
});

test("pointer cancellation releases dragging and collapsed padding remains clickable", async () => {
  const page = await setup("collapsed");
  const panel = page.nodes[".panel"];
  const target = page.nodes[".header"];
  const event = { target, isPrimary: true, button: 0, pointerId: 3, clientX: 960, clientY: 90 };
  panel.pointerdown(event);
  panel.pointercancel(event);
  assert.equal(target.capturedPointer, undefined);
  panel.pointermove({ ...event, clientX: 100, preventDefault() {} });
  assert.equal(page.host.style.getPropertyValue("top"), "");
  target.click({ target });
  await page.flush();
  assert.equal(page.collapsed, false);
});

test("extension reload stops old observers and removes the panel on navigation", async () => {
  for (const throwingRuntime of [false, true]) {
    const page = await setup('auto', 'First job');
    page.invalidate({ throwingRuntime });
    await page.navigate('Second job');
    assert.equal(page.disconnected, true);
    assert.equal(page.host, undefined);
    await page.navigate('Third job');
    assert.equal(page.host, undefined);
  }
});

test("stale panel controls handle missing contexts and API failures without rejection", async () => {
  for (const selector of ['#toggle', '#close', '#score-page', '.settings']) {
    for (const keepRuntimeId of [false, true]) {
      const page = await setup('auto', selector === '#score-page' ? '' : 'Job');
      page.invalidate({ keepRuntimeId });
      page.nodes[selector].click();
      await page.flush();
      assert.equal(page.disconnected, true);
      assert.equal(page.host, undefined);
    }
  }
});

test("resume storage rejection after a reload shuts down analysis", async () => {
  const page = await setup('auto', 'First job');
  page.invalidate({ keepRuntimeId: true });
  await page.navigate('Second job');
  assert.equal(page.disconnected, true);
  assert.equal(page.host, undefined);
});

test("extension reload during resume reads cannot recreate the old panel", async () => {
  const page = await setup('auto', 'First job');
  page.startPendingAnalysis();
  page.invalidate();
  await page.finishPendingAnalysis();
  assert.equal(page.disconnected, true);
  assert.equal(page.host, undefined);
});

test("extension reload during AI requests discards stale results and removes the panel", async () => {
  for (const rejected of [false, true]) {
    const page = await setup('auto', 'Job', {
      resume: { text: 'Resume' }, selectedModels: ['test/one']
    });
    page.invalidate({ keepRuntimeId: rejected });
    if (rejected) await page.rejectReply(0, new Error('Extension context invalidated.'));
    else await page.reply(0, { score: 80 });
    assert.equal(page.disconnected, true);
    assert.equal(page.host, undefined);
  }
});

test("each resume follows job changes and meter mode shows all labeled scores without losing expanded sizing", async () => {
  const resumes = [
    { id: "a", fileName: "Java.pdf", text: "Java Spring Boot" },
    { id: "b", fileName: "Python.pdf", text: "Python Django" }
  ];
  const page = await setup("expanded", "Java Spring Boot", {
    resumes, panelLayout: { width: 590, height: 410 }, selectedModels: ["test/one"]
  });
  const scores = () => page.nodes[".columns"].children.map(card => card.querySelector(".score").textContent);
  assert.deepEqual(scores(), ["100%", "0%"]);
  assert.deepEqual(page.requests.map(request => request.resumeId), ["a", "b"]);
  await page.reply(1, { score: 17 });
  await page.reply(0, { score: 91 });
  assert.deepEqual(page.nodes[".columns"].children.map(card =>
    card.querySelector(".comparison-scores").children[0].children[0].textContent), ["91%", "17%"]);
  page.nodes["#meter-only"].click();
  await page.flush();
  const panel = page.nodes[".panel"];
  assert.equal(panel.classList.contains("meter"), true);
  assert.equal(panel.style.getPropertyValue("width"), "");
  const meters = () => page.nodes["#compact"].children.map(row => row.children.map(child => child.textContent));
  assert.deepEqual(meters(), [["100%", "Java.pdf"], ["0%", "Python.pdf"]]);
  await page.navigate("Python Django");
  assert.deepEqual(scores(), ["0%", "100%"]);
  assert.deepEqual(meters(), [["0%", "Java.pdf"], ["100%", "Python.pdf"]]);
  await page.navigate("");
  assert.deepEqual(meters(), [["—", "Java.pdf"], ["—", "Python.pdf"]]);
  await page.navigate("Python Django");
  page.nodes["#compact"].click();
  await page.flush();
  assert.equal(panel.style.getPropertyValue("width"), "590px");
  assert.equal(panel.style.getPropertyValue("height"), "410px");
  await page.setValues({ resumes: resumes.slice(0, 1) });
  assert.deepEqual(scores(), ["0%"]);
});

test("disabled resumes are excluded from local scores, meter and AI requests", async () => {
  const java = { id: "a", fileName: "Backend", text: "Java", enabled: false };
  const python = { id: "b", fileName: "Python", text: "Python" };
  const page = await setup("meter", "Java", { resumes: [java, python], selectedModels: ["test/one"] });
  assert.deepEqual(page.requests.map(request => request.resumeId), ["b"]);
  const rows = () => page.nodes["#compact"].children;
  assert.equal(rows().length, 1);
  assert.equal(rows()[0].children.length, 1);
  assert.match(rows()[0].title, /Python.*0%/);
  await page.setValues({ resumes: [java] });
  assert.equal(page.requests.length, 1);
  assert.equal(page.nodes[".filename"].textContent, "");
  assert.equal(rows()[0].children[0].textContent, "—");
  await page.setValues({ resumes: [{ ...java, enabled: true }] });
  assert.match(rows()[0].title, /Backend.*100%/);
  assert.equal(page.requests[1].resumeId, "a");
});
