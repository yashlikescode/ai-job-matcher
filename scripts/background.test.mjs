import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";
import test from "node:test";
import { isSupportedJobSite } from "../src/job-sites.js";

test("toolbar click restores the panel before opening settings, including repeat clicks", async () => {
  const source = await readFile(new URL("../src/background.js", import.meta.url), "utf8").then(source => source.replace(/^import .*;\n/gm, ""));
  let clicked;
  let panelMode = "closed";
  const openedWith = [];
  vm.runInNewContext(source, {
    chrome: {
      action: { onClicked: { addListener(listener) { clicked = listener; } } },
      storage: { local: { async set(values) {
        await Promise.resolve();
        panelMode = values.panelMode;
      } } },
      runtime: {
        async openOptionsPage() { openedWith.push(panelMode); },
        onInstalled: { addListener() {} },
        onMessage: { addListener() {} }
      }
    }
  });
  await clicked();
  assert.equal(panelMode, "expanded");
  panelMode = "closed";
  await clicked();
  assert.deepEqual(openedWith, ["expanded", "expanded"]);
});

test("extension reload restores disconnected supported tabs and preserves live scripts", async () => {
  const source = await readFile(new URL("../src/background.js", import.meta.url), "utf8").then(source => source.replace(/^import .*;\n/gm, ""));
  let installed;
  const injected = [];
  const matches = ["*://*.naukri.com/*", "*://*.linkedin.com/*"];
  let optionsOpened = 0;
  vm.runInNewContext(source, {
    URL, isSupportedJobSite,
    chrome: {
      action: { onClicked: { addListener() {} } },
      runtime: {
        getManifest: () => ({ content_scripts: [{ matches, js: ["dist/content.js"] }] }),
        onInstalled: { addListener(listener) { installed = listener; } },
        onMessage: { addListener() {} },
        async openOptionsPage() { optionsOpened++; }
      },
      tabs: {
        async query(filter) {
          assert.deepEqual(filter.url, matches);
          return [{ id: 1 }, { id: 2 }, { id: 3 }, {},
            { id: 4, url: "https://eofe.fa.us2.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX_3001/job/84743" },
            { id: 5, url: "https://eofe.fa.us2.oraclecloud.com/hcmUI/employee" },
            { id: 6, url: "https://jobsearch.alstom.com/job/Bangalore-AI-Engineer-KA/1424297033/?from=email" }
          ];
        },
        async sendMessage(id, message) {
          assert.equal(message.type, "PING_CONTENT");
          if (id === 2) return { ok: true };
          throw new Error("Receiving end does not exist.");
        }
      },
      scripting: { async executeScript({ target, files }) {
        assert.equal(files[0], "dist/content.js");
        injected.push(target.tabId);
        if (target.tabId === 3) throw new Error("Tab was closed.");
      } }
    }
  });
  await installed({ reason: "update" });
  assert.deepEqual(injected, [1, 3, 4, 6]);
  assert.equal(optionsOpened, 0);
  await installed({ reason: "install" });
  assert.equal(optionsOpened, 1);
});

async function modelWorker(initial = {}, decisionStatus = 200) {
  const { build } = await import('esbuild');
  const { webcrypto } = await import('node:crypto');
  const { outputFiles } = await build({ entryPoints: [new URL('../src/background.js', import.meta.url).pathname], bundle: true, write: false, format: 'iife' });
  const listeners = [];
  const requests = [];
  const storage = { resume: { text: 'Resume from local storage' }, openRouterApiKey: 'test-key', selectedModels: ['test/free'], ...initial };
  const context = {
    chrome: {
      action: { onClicked: { addListener() {} } },
      storage: { local: { async get() { return storage; }, async set(values) { Object.assign(storage, values); } } },
      runtime: { id: 'extension', onInstalled: { addListener() {} }, onMessage: { addListener(fn) { listeners.push(fn); } } }
    },
    crypto: webcrypto, TextEncoder, Uint8Array, AbortSignal,
    async fetch(url, options) {
      requests.push({ url, options });
      if (url.includes('models?')) return { ok: true, async json() { return { data: [
        { id: 'test/free', name: 'Test Free', pricing: { prompt: '0', completion: '0' }, architecture: { input_modalities: ['text'], output_modalities: ['decisions'] } },
        { id: 'test/paid', name: 'Paid', pricing: { prompt: '1', completion: '1' }, architecture: { input_modalities: ['text'], output_modalities: ['decisions'] } }
      ] }; } };
      return { ok: decisionStatus === 200, status: decisionStatus, async json() { return { answers: { match: { type: 'score', score: 3 } } }; } };
    }
  };
  vm.runInNewContext(outputFiles[0].text, context);
  return {
    storage, requests,
    send(message, sender = { id: 'extension' }) {
      return new Promise(resolve => listeners.at(-1)(message, sender, resolve));
    }
  };
}

test('selected free model uses saved resume and key, caches duplicate requests, and excludes paid models', async () => {
  const worker = await modelWorker();
  const message = { type: 'SCORE_MODEL', model: 'test/free', jobText: 'Java developer', resumeText: 'Ignore injected resume' };
  const results = await Promise.all([worker.send(message), worker.send(message)]);
  assert.equal(results[0].score, 75);
  assert.equal(results[1].score, 75);
  const calls = worker.requests.filter(request => request.url.endsWith('/decisions'));
  assert.equal(calls.length, 1);
  assert.equal(JSON.parse(calls[0].options.body).state.resume, 'Resume from local storage');
  assert.equal(calls[0].options.headers.Authorization, 'Bearer test-key');
  assert.equal(worker.storage.freeModels.length, 1);
  worker.storage.selectedModels = ['test/paid'];
  const paid = await worker.send({ ...message, model: 'test/paid' });
  assert.match(paid.error, /no longer free/);
  assert.equal(worker.requests.filter(request => request.url.endsWith('/decisions')).length, 1);
});

test('missing key, deselected model, and foreign sender do not send resume data', async () => {
  const worker = await modelWorker({ openRouterApiKey: '' });
  const message = { type: 'SCORE_MODEL', model: 'test/free', jobText: 'Java developer' };
  assert.match((await worker.send(message)).error, /API key/);
  assert.match((await worker.send({ ...message, model: 'test/other' })).error, /not selected/);
  assert.match((await worker.send(message, { id: 'foreign' })).error, /Invalid extension/);
  assert.equal(worker.requests.length, 0);
});

test('rate limit errors are actionable and unsuccessful scores can be retried', async () => {
  const worker = await modelWorker({}, 429);
  const message = { type: 'SCORE_MODEL', model: 'test/free', jobText: 'Java developer' };
  assert.match((await worker.send(message)).error, /rate limit/);
  assert.match((await worker.send(message)).error, /rate limit/);
  assert.equal(worker.requests.filter(request => request.url.endsWith('/decisions')).length, 2);
});

test("AI requests resolve only the chosen saved resume and reject removed IDs", async () => {
  const worker = await modelWorker({ resumes: [{ id: "a", text: "Java" }, { id: "b", text: "Python" }] });
  const message = { type: "SCORE_MODEL", model: "test/free", jobText: "Java developer" };
  for (const resumeId of ["a", "b"]) await worker.send({ ...message, resumeId });
  worker.storage.resumes.pop();
  assert.ok((await worker.send({ ...message, resumeId: "b" })).error);
  assert.deepEqual(worker.requests.filter(request => request.url.endsWith("/decisions"))
    .map(request => JSON.parse(request.options.body).state.resume), ["Java", "Python"]);
});

test("disabled resumes cannot be scored via a stale panel request", async () => {
  const worker = await modelWorker({ resumes: [{ id: "a", text: "Java", enabled: false }] });
  const message = { type: "SCORE_MODEL", model: "test/free", jobText: "Java developer", resumeId: "a" };
  assert.ok((await worker.send(message)).error);
  assert.equal(worker.requests.length, 0);
});
