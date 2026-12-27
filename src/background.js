import { enabledResumes } from "./resumes.js";
import { fetchFreeModels, fetchMatchScore } from "./openrouter.js";

chrome.action.onClicked.addListener(async () => {
  await chrome.storage.local.set({ panelMode: "expanded" });
  await chrome.runtime.openOptionsPage();
});

async function restoreOpenPanels() {
  const { matches, js } = chrome.runtime.getManifest().content_scripts[0];
  const tabs = await chrome.tabs.query({ url: matches });
  const configuredHosts = [
    "linkedin.com", "indeed.com", "glassdoor.com", "naukri.com", "monster.com",
    "ziprecruiter.com", "wellfound.com", "workday.com", "myworkdayjobs.com",
    "greenhouse.io", "lever.co", "smartrecruiters.com"
  ];
  await Promise.allSettled(tabs.filter(tab =>
    Number.isInteger(tab.id) &&
    (!tab.url || /career/i.test(tab.url) || configuredHosts.some(host => {
      try {
        const hostname = new URL(tab.url).hostname;
        return hostname === host || hostname.endsWith(`.${host}`);
      } catch {
        return false;
      }
    }))
  ).map(async tab => {
    try {
      const response = await chrome.tabs.sendMessage(tab.id, { type: "PING_CONTENT" });
      if (response?.ok) return;
    } catch {
      // Reloading the extension disconnects content scripts in existing tabs.
    }
    await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: js });
  }));
}

chrome.runtime.onInstalled.addListener(async (details) => {
  await restoreOpenPanels();
  if (details.reason === "install") {
    await chrome.runtime.openOptionsPage();
  }
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type === "OPEN_OPTIONS") {
    chrome.runtime.openOptionsPage();
    sendResponse({ ok: true });
  }
});

let catalog;
let catalogAt = 0;
let catalogRequest;
const scores = new Map();
async function getCatalog(refresh = false) {
  if (!refresh && catalog && Date.now() - catalogAt < 300_000) return catalog;
  if (!catalogRequest) catalogRequest = fetchFreeModels().then(async models => {
    catalog = models;
    catalogAt = Date.now();
    await chrome.storage.local.set({ freeModels: models });
    return models;
  }).finally(() => { catalogRequest = null; });
  return catalogRequest;
}

async function handleModelMessage(message, sender) {
  if (sender.id !== chrome.runtime.id) throw new Error("Invalid extension sender.");
  if (message.type === "FETCH_FREE_MODELS") return { models: await getCatalog(true) };
  const saved = await chrome.storage.local.get([
    "selectedModels", "openRouterApiKey", "resume", "resumes"
  ]);
  const { selectedModels = ["js-similarity"], openRouterApiKey } = saved;
  const resume = enabledResumes(saved).find(item => item.id === (message.resumeId ?? "legacy"));
  if (!selectedModels.includes(message.model)) throw new Error("This model is not selected in settings.");
  if (!openRouterApiKey) throw new Error("Add your OpenRouter API key in settings.");
  if (!resume?.text) throw new Error("Upload or enable this resume in settings.");
  if (typeof message.jobText !== "string" || !message.jobText.trim() || message.jobText.length > 40_000) {
    throw new Error("No valid job description available.");
  }
  const models = await getCatalog();
  if (!models.some(model => model.id === message.model)) throw new Error("Model is no longer free or available. Refresh models in settings.");
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify([
    message.model, resume.text, message.jobText, openRouterApiKey
  ])));
  // The user can disable or replace the resume while the model catalog loads.
  const latest = await chrome.storage.local.get(["resume", "resumes"]);
  if (!enabledResumes(latest).some(item => item.id === resume.id && item.text === resume.text)) {
    throw new Error("Resume changed or disabled.");
  }
  const key = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
  if (!scores.has(key)) {
    if (scores.size >= 50) scores.delete(scores.keys().next().value);
    const promise = fetchMatchScore(openRouterApiKey, message.model, resume.text, message.jobText);
    scores.set(key, promise);
    promise.catch(() => { scores.delete(key); });
  }
  return { score: await scores.get(key) };
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!["FETCH_FREE_MODELS", "SCORE_MODEL"].includes(message?.type)) return;
  handleModelMessage(message, sender).then(sendResponse).catch(error => {
    sendResponse({ error: error.name === "TimeoutError" ? "OpenRouter timed out. Try again later." : error.message });
  });
  return true;
});
