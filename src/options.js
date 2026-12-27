import * as pdfjs from "pdfjs-dist";
import mammoth from "mammoth/mammoth.browser.js";
import { editResume, savedResumes } from "./resumes.js";
import { extractKeywords, calculateMatch } from "./shared.js";

pdfjs.GlobalWorkerOptions.workerSrc = chrome.runtime.getURL("dist/vendor/pdf.worker.mjs");

const MAX_FILE_SIZE = 10 * 1024 * 1024;
const fileInput = document.querySelector("#resume-file");
const dropZone = document.querySelector("#drop-zone");
const feedback = document.querySelector("#feedback");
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

const library = document.querySelector("#library");
const cards = document.querySelector("#resumes");
const preview = document.querySelector("#job-preview");
let resumes = [];

const renameDialog = document.querySelector("#rename-dialog");
const nameInput = document.querySelector("#resume-name");
const renameError = renameDialog.querySelector(".feedback");
renameDialog.querySelector("button").addEventListener("click", () => renameDialog.close());
renameDialog.querySelector("form").addEventListener("submit", async event => {
  event.preventDefault();
  const id = renameDialog.dataset.id;
  const fileName = nameInput.value.trim();
  try {
    await updateLibrary(items => editResume(items, id, { fileName }));
    renameDialog.close();
    setFeedback("Resume renamed to " + fileName + ".");
  } catch (error) {
    renameError.textContent = error.message;
  }
});

async function readUpload(file) {
  if (file.size > MAX_FILE_SIZE) throw new Error("File exceeds 10 MB.");
  const text = cleanText(await parseResume(file));
  if (text.length < 80) throw new Error("Could not find enough text.");
  return { sourceName: file.name, text, uploadedAt: Date.now() };
}

function addControls(card, resume) {
  card.innerHTML = `
    <header>
      <strong></strong>
      <label class="use-resume"><input type="checkbox"> Enabled</label>
    </header>
    <div class="actions">
      <button class="secondary-button rename" type="button">Rename</button>
      <button class="secondary-button replace" type="button">Replace</button>
      <input type="file" hidden>
      <button class="remove-button" type="button">Remove</button>
    </div>`;
  const { id, fileName } = resume;
  card.querySelector("strong").textContent = fileName;
  for (const button of card.querySelectorAll("button")) {
    button.setAttribute("aria-label", button.textContent + " " + fileName);
  }
  const checkbox = card.querySelector('[type="checkbox"]');
  checkbox.checked = resume.enabled !== false;
  checkbox.setAttribute("aria-label", "Enable " + fileName + " for comparisons");
  checkbox.addEventListener("change", async () => {
    const enabled = checkbox.checked;
    checkbox.disabled = true;
    try {
      await updateLibrary(items => editResume(items, id, { enabled }));
      setFeedback(fileName + (enabled ? " enabled." : " excluded from comparisons."));
    } catch (error) {
      checkbox.checked = !enabled;
      setFeedback(error.message, true);
    } finally {
      checkbox.disabled = false;
    }
  });
  card.querySelector(".rename").addEventListener("click", () => {
    renameDialog.dataset.id = id;
    nameInput.value = fileName;
    renameError.textContent = "";
    renameDialog.showModal();
    nameInput.select();
  });
  const picker = card.querySelector('[type="file"]');
  picker.accept = fileInput.accept;
  const replace = card.querySelector(".replace");
  replace.addEventListener("click", () => picker.click());
  picker.addEventListener("change", async () => {
    const file = picker.files[0];
    if (!file) return;
    replace.disabled = true;
    setFeedback("Reading " + file.name + "…");
    try {
      const upload = await readUpload(file);
      await updateLibrary(items => editResume(items, id, upload));
      setFeedback(fileName + " updated from " + file.name + ".");
    } catch (error) {
      setFeedback(error.message, true);
    } finally {
      picker.value = "";
      replace.disabled = false;
    }
  });
  card.querySelector(".remove-button").addEventListener("click", async () => {
    try {
      await updateLibrary(items => items.filter(item => item.id !== id));
      setFeedback(fileName + " removed.");
    } catch (error) {
      setFeedback(error.message, true);
    }
  });
}

function renderLibrary() {
  library.hidden = !resumes.length;
  cards.replaceChildren();
  const job = preview.value.trim();
  const labels = items => items.map(item => item.label).join(", ") || "None";
  for (const resume of resumes) {
    const card = document.createElement("article");
    card.className = "resume-card";
    addControls(card, resume);
    function line(text, className = "") {
      const p = document.createElement("p");
      p.className = className;
      p.textContent = text;
      card.append(p);
    }
    cards.append(card);
    if (resume.sourceName && resume.sourceName !== resume.fileName) {
      line("File · " + resume.sourceName);
    }
    if (resume.enabled === false) {
      line("Excluded from comparisons.");
      continue;
    }
    const skills = extractKeywords(resume.text);
    line(`${skills.length} skills · uploaded ${new Date(resume.uploadedAt).toLocaleDateString()}`);
    if (!job) {
      line(labels(skills));
    } else {
      const match = calculateMatch(resume.text, job);
      if (match.jobKeywordCount) {
        line(`${match.score}% · ${match.matched.length} of ${match.jobKeywordCount} skills`, "match");
        line("Matched · " + labels(match.matched), "found");
        line("Missing · " + labels(match.missing), "missing");
      } else {
        line("No recognized job skills.");
      }
    }
  }
}

async function readLibrary() {
  return savedResumes(await chrome.storage.local.get(["resume", "resumes"]));
}

async function refreshLibrary() {
  resumes = await readLibrary();
  renderLibrary();
}

// Serialize edits from multiple settings tabs.
function updateLibrary(edit) {
  return navigator.locks.request("resume-library", async () => {
    const items = edit(await readLibrary());
    await chrome.storage.local.set({ resumes: items });
    await chrome.storage.local.remove("resume");
  });
}

async function processFiles(files) {
  if (!files.length || fileInput.disabled) return;
  fileInput.disabled = true;
  setFeedback("Reading resumes…");
  dropZone.setAttribute("aria-busy", "true");
  const additions = [];
  const errors = [];
  try {
    for (const file of files) {
      try {
        additions.push({ id: crypto.randomUUID(), enabled: true, fileName: file.name, ...await readUpload(file) });
      } catch (error) {
        errors.push(file.name + " — " + error.message);
      }
    }
    if (additions.length) {
      await updateLibrary(items => {
        const names = new Set(items.map(item => item.fileName));
        for (const item of additions) {
          const original = item.fileName;
          let suffix = 2;
          while (names.has(item.fileName)) {
            item.fileName = `${original} (${suffix++})`;
          }
          names.add(item.fileName);
        }
        return [...items, ...additions];
      });
    }
    setFeedback([`Saved ${additions.length} of ${files.length} resumes.`, ...errors].join(" "), !!errors.length);
  } catch (error) {
    setFeedback(error.message, true);
  } finally {
    dropZone.removeAttribute("aria-busy");
    fileInput.value = "";
    fileInput.disabled = false;
  }
}

preview.addEventListener("input", renderLibrary);
fileInput.addEventListener("change", () => processFiles([...fileInput.files]));
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && (changes.resumes || changes.resume)) refreshLibrary();
});
refreshLibrary();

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
  processFiles([...event.dataTransfer.files]);
});

document.querySelector("#open-job-sites").addEventListener("click", () => {
  chrome.tabs.create({ url: "https://www.linkedin.com/jobs/" });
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
