import * as pdfjs from "pdfjs-dist";
import mammoth from "mammoth/mammoth.browser.js";
import { extractKeywords } from "./shared.js";

pdfjs.GlobalWorkerOptions.workerSrc = chrome.runtime.getURL("dist/vendor/pdf.worker.mjs");

const MAX_FILE_SIZE = 10 * 1024 * 1024;
const fileInput = document.querySelector("#resume-file");
const dropZone = document.querySelector("#drop-zone");
const statusRow = document.querySelector("#status-row");
const fileName = document.querySelector("#file-name");
const fileMeta = document.querySelector("#file-meta");
const feedback = document.querySelector("#feedback");
const removeButton = document.querySelector("#remove-resume");

function setFeedback(message, isError = false) {
  feedback.textContent = message;
  feedback.classList.toggle("is-error", isError);
}

function cleanText(text) {
  return String(text ?? "")
    .replace(/\u0000/g, "")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
    .slice(0, 120_000);
}

async function parsePdf(file) {
  const document = await pdfjs.getDocument({
    data: await file.arrayBuffer(),
    isEvalSupported: false
  }).promise;
  const pages = [];

  for (let pageNumber = 1; pageNumber <= document.numPages; pageNumber += 1) {
    const page = await document.getPage(pageNumber);
    const content = await page.getTextContent();
    pages.push(content.items.map((item) => item.str).join(" "));
  }

  return pages.join("\n");
}

async function parseDocx(file) {
  const result = await mammoth.extractRawText({
    arrayBuffer: await file.arrayBuffer()
  });
  return result.value;
}

async function parseResume(file) {
  const extension = file.name.split(".").pop()?.toLowerCase();
  if (extension === "pdf") return parsePdf(file);
  if (extension === "docx") return parseDocx(file);
  if (extension === "txt") return file.text();
  throw new Error("Choose a TXT, PDF, or DOCX resume.");
}

function renderSavedResume(resume) {
  if (!resume) {
    statusRow.hidden = true;
    return;
  }

  fileName.textContent = resume.fileName;
  fileMeta.textContent = `${extractKeywords(resume.text).length} skills · uploaded ${new Date(resume.uploadedAt).toLocaleDateString()}`;
  statusRow.hidden = false;
}

async function processFile(file) {
  if (!file) return;
  if (file.size > MAX_FILE_SIZE) {
    setFeedback("That file is larger than 10 MB.", true);
    return;
  }

  setFeedback("Reading resume…");
  dropZone.setAttribute("aria-busy", "true");

  try {
    const text = cleanText(await parseResume(file));
    const keywords = extractKeywords(text);

    if (text.length < 80) {
      throw new Error("Could not find enough text in that resume.");
    }

    const resume = {
      fileName: file.name,
      text,
      keywordCount: keywords.length,
      uploadedAt: Date.now()
    };

    await chrome.storage.local.set({ resume });
    renderSavedResume(resume);
    setFeedback(keywords.length
      ? "Resume saved. Open a supported job page to see your match."
      : "Resume saved, but no skills in the current catalog were recognized.");
  } catch (error) {
    setFeedback(error instanceof Error ? error.message : "Could not read that resume.", true);
  } finally {
    dropZone.removeAttribute("aria-busy");
    fileInput.value = "";
  }
}

fileInput.addEventListener("change", () => processFile(fileInput.files?.[0]));

for (const eventName of ["dragenter", "dragover"]) {
  dropZone.addEventListener(eventName, (event) => {
    event.preventDefault();
    dropZone.classList.add("is-dragging");
  });
}

for (const eventName of ["dragleave", "drop"]) {
  dropZone.addEventListener(eventName, (event) => {
    event.preventDefault();
    dropZone.classList.remove("is-dragging");
  });
}

dropZone.addEventListener("drop", (event) => {
  event.preventDefault();
  processFile(event.dataTransfer?.files?.[0]);
});

removeButton.addEventListener("click", async () => {
  await chrome.storage.local.remove("resume");
  renderSavedResume(null);
  setFeedback("Resume removed.");
});

document.querySelector("#open-job-sites").addEventListener("click", () => {
  chrome.tabs.create({ url: "https://www.linkedin.com/jobs/" });
});

chrome.storage.local.get("resume").then(({ resume }) => {
  renderSavedResume(resume);
});

const panelModeSelect = document.querySelector("#panel-mode");
panelModeSelect.addEventListener("change", () => {
  chrome.storage.local.set({ panelMode: panelModeSelect.value });
});
chrome.storage.local.get("panelMode").then(({ panelMode }) => {
  panelModeSelect.value = panelMode ?? "auto";
});
chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName === "local" && changes.panelMode) {
    panelModeSelect.value = changes.panelMode.newValue ?? "auto";
  }
});

const modelOptions = document.querySelector('#model-options');
const modelFeedback = document.querySelector('#model-feedback');
const refreshModelsButton = document.querySelector('#refresh-models');
const keyInput = document.querySelector('#openrouter-key');
const keyFeedback = document.querySelector('#key-feedback');
const recommendedModelIds = [
  'perplexity/pplx-decider-v1.3:free',
  'antdigital/lingdt-decision-fast-1.0:free'
];
let selectedModels = ['js-similarity'];
let availableModels = [];

function renderModels() {
  modelOptions.replaceChildren();
  const models = [
    ...recommendedModelIds.map(id => availableModels.find(model => model.id === id) ?? { id, name: id }),
    { id: 'js-similarity', name: 'JS similarity' },
    ...availableModels.filter(model => !recommendedModelIds.includes(model.id))
  ];
  for (const id of selectedModels) {
    if (!models.some(model => model.id === id)) models.push({ id, name: `${id} (unavailable)` });
  }
  for (const model of models) {
    const label = document.createElement('label');
    label.className = 'model-option';
    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.value = model.id;
    checkbox.checked = selectedModels.includes(model.id);
    const text = document.createElement('span');
    const name = document.createElement('strong');
    name.textContent = model.name;
    if (model.id === 'js-similarity' || recommendedModelIds.includes(model.id)) {
      const badge = document.createElement('mark');
      badge.className = 'model-recommended';
      badge.textContent = '(recommended)';
      name.append(' ', badge);
    }
    const detail = document.createElement('small');
    detail.textContent = model.id === 'js-similarity' ? 'Keyword match · local · no API key required' : model.id;
    text.append(name, detail);
    label.append(checkbox, text);
    modelOptions.append(label);
    checkbox.addEventListener('change', async () => {
      const chosen = [...modelOptions.querySelectorAll('input:checked')].map(input => input.value);
      if (!chosen.length) {
        checkbox.checked = true;
        modelFeedback.textContent = 'Keep at least one score selected.';
        return;
      }
      selectedModels = chosen;
      await chrome.storage.local.set({ selectedModels });
      modelFeedback.textContent = 'Selection saved. Open job pages update automatically.';
    });
  }
}

async function refreshModels() {
  refreshModelsButton.disabled = true;
  modelFeedback.textContent = 'Fetching free decision models from OpenRouter…';
  try {
    const result = await chrome.runtime.sendMessage({ type: 'FETCH_FREE_MODELS' });
    if (result?.error || !Array.isArray(result?.models)) throw new Error(result?.error ?? 'Could not load free models.');
    availableModels = result.models;
    renderModels();
    modelFeedback.textContent = availableModels.length ? `${availableModels.length} free decision models available. Selections save automatically.` : 'No free decision models are currently available. JS similarity is available locally.';
  } catch (error) {
    modelFeedback.textContent = `Could not refresh OpenRouter models. ${error.message} Saved models remain listed; try Refresh again.`;
  } finally {
    refreshModelsButton.disabled = false;
  }
}
refreshModelsButton.addEventListener('click', refreshModels);
document.querySelector('#api-key-form').addEventListener('submit', async event => {
  event.preventDefault();
  const openRouterApiKey = keyInput.value.trim();
  if (!openRouterApiKey) { keyFeedback.textContent = 'Enter a key, or use Remove key.'; return; }
  await chrome.storage.local.set({ openRouterApiKey });
  keyInput.value = '';
  keyInput.placeholder = 'Key saved — enter a new key to replace';
  keyFeedback.textContent = 'API key saved.';
});
document.querySelector('#remove-key').addEventListener('click', async () => {
  await chrome.storage.local.remove('openRouterApiKey');
  keyInput.value = '';
  keyInput.placeholder = 'Paste your OpenRouter key';
  keyFeedback.textContent = 'API key removed. Local matching remains available.';
});
chrome.storage.local.get(['selectedModels', 'freeModels', 'openRouterApiKey']).then(saved => {
  selectedModels = saved.selectedModels?.length ? saved.selectedModels : ['js-similarity'];
  availableModels = saved.freeModels ?? [];
  if (saved.openRouterApiKey) keyInput.placeholder = 'Key saved — enter a new key to replace';
  renderModels();
  refreshModels();
});
