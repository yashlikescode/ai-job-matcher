import { enabledResumes } from "./resumes.js";
import { calculateMatch } from "./shared.js";
import { isOracleCandidateSite, isSupportedJobSite } from "./job-sites.js";

const IS_NAUKRI = /(^|\.)naukri\.com$/.test(location.hostname);
const IS_LINKEDIN = /(^|\.)linkedin\.com$/.test(location.hostname);
const HOST_ID = "ai-job-match-root";
const ANALYSIS_DELAY = 900;
const isSupportedUrl = () => isSupportedJobSite(location);
let analysisTimer;
let lastText = null;
let panelMode = "auto";
let hasJobDescription = false;
let manualPageUrl = null;
let analysisVersion = 0;
let selectedModels = ['js-similarity'];
let availableModels = [];
let scoreVersion = 0;
let comparisons = [];
let contextInvalidated = false;
let overlayHost;
let interFont;
let panelLayout;
let panelInteractionActive = false;

function stopInvalidatedContext() {
  contextInvalidated = true;
  clearTimeout(analysisTimer);
  analysisTimer = null;
  observer.disconnect();
  analysisVersion++;
  scoreVersion++;
  overlayHost?.remove();
}

function hasExtensionContext() {
  if (contextInvalidated) return false;
  try {
    if (chrome.runtime?.id) return true;
  } catch {
    // Accessing runtime itself can fail after an extension reload.
  }
  stopInvalidatedContext();
  return false;
}

function applyPanelLayout(layout = panelLayout) {
  if (!layout || panelInteractionActive) return;
  const host = document.getElementById(HOST_ID);
  if (!host) return;
  const shadow = host.shadowRoot;
  if (!shadow) return;
  const panel = shadow.querySelector(".panel");
  if (!panel.classList.contains("collapsed") && panelMode !== "meter") {
    if (Number.isFinite(layout.width)) {
      panel.style.setProperty("width", `${layout.width}px`);
    }
    if (Number.isFinite(layout.height)) {
      panel.style.setProperty("height", `${layout.height}px`);
    }
  } else {
    panel.style.removeProperty("width");
    panel.style.removeProperty("height");
  }
  if (Number.isFinite(layout.right) && Number.isFinite(layout.top)) {
    const rect = host.getBoundingClientRect();
    const maxRight = Math.max(8, window.innerWidth - rect.width - 8);
    const maxTop = Math.max(8, window.innerHeight - rect.height - 8);
    host.style.setProperty("right", `${Math.max(8, Math.min(layout.right, maxRight))}px`, "important");
    host.style.setProperty("top", `${Math.max(8, Math.min(layout.top, maxTop))}px`, "important");
    host.style.setProperty("left", "auto", "important");
    host.style.setProperty("bottom", "auto", "important");
  }
}

function savePanelLayout(host, shadow) {
  if (!hasExtensionContext()) return;
  const panel = shadow.querySelector(".panel");
  const rect = host.getBoundingClientRect();
  panelLayout = {
    ...panelLayout,
    right: Math.round(window.innerWidth - rect.right),
    top: Math.round(rect.top)
  };
  if (!panel.classList.contains("collapsed") && panelMode !== "meter") {
    const panelRect = panel.getBoundingClientRect();
    panelLayout.width = Math.round(panelRect.width || rect.width);
    panelLayout.height = Math.round(panelRect.height || rect.height);
  }
  callExtension(() => chrome.storage.local.set({ panelLayout })).catch(console.error);
}

async function callExtension(operation) {
  if (!hasExtensionContext()) return;
  try {
    const result = await operation();
    if (!hasExtensionContext()) return;
    return result;
  } catch (error) {
    if (/extension context invalidated/i.test(error?.message ?? '') || !hasExtensionContext()) {
      stopInvalidatedContext();
      return;
    }
    throw error;
  }
}

function applyPanelMode() {
  const host = document.getElementById(HOST_ID);
  if (!host) return;
  // Use an inline important rule so a portal's CSS cannot reveal a closed panel.
  const display = panelMode === "closed" ? "none" : "block";
  if (host.style.getPropertyValue("display") !== display || host.style.getPropertyPriority("display") !== "important") {
    host.style.setProperty("display", display, "important");
  }
  const shadow = host.shadowRoot;
  shadow.getElementById("score-page").hidden = hasJobDescription;
  const collapsed = panelMode === "collapsed" || (panelMode === "auto" && !hasJobDescription);
  shadow.querySelector(".panel").classList.toggle("collapsed", collapsed);
  shadow.querySelector(".panel").classList.toggle("meter", panelMode === "meter");
  applyPanelLayout();
  const toggle = shadow.getElementById("toggle");
  toggle.textContent = collapsed ? "+" : "−";
  toggle.title = collapsed ? "Maximize" : "Minimize";
  toggle.setAttribute("aria-label", collapsed ? "Expand match panel" : "Collapse match panel");
  toggle.setAttribute("aria-expanded", String(!collapsed));
}

function savePanelMode(mode) {
  if (!hasExtensionContext()) return;
  panelMode = mode;
  applyPanelMode();
  callExtension(() => chrome.storage.local.set({ panelMode: mode })).catch(console.error);
}

function getNaukriDescription() {
  // Naukri appends build-specific hashes to its CSS classes.
  const header = document.getElementById("job_header");
  if (!header) return "";

  const sections = document.querySelectorAll('section[class*="styles_job-desc-container__"]');
  for (const section of sections) {
    if (!(header.compareDocumentPosition(section) & Node.DOCUMENT_POSITION_FOLLOWING)) continue;
    if (!section.getClientRects().length) continue;
    const body = section.querySelector('[class*="styles_JDC__dang-inner-html__"]');
    // Require the description body, but read the whole job section: candidate
    // requirements and Key Skills are siblings of this body on Naukri.
    if (!body?.getClientRects().length) return "";
    const clone = section.cloneNode(true);
    clone.querySelectorAll('button, [role="button"], script, style, svg, [hidden], [aria-hidden="true"]').forEach(node => node.remove());
    // Inline skill chips can have no whitespace between them in textContent.
    for (const node of clone.querySelectorAll("br, p, li, div, h2, h3, h4, a, span")) {
      node.before(" ");
      node.after(" ");
    }
    // Stay inside this section so recommended jobs cannot affect the score.
    return clone.textContent.replace(/\.+(?=\s|$)/g, "").replace(/\s+/g, " ").trim().slice(0, 40_000);
  }
  return "";
}

function getLinkedInDescription() {
  const visible = node => node?.getClientRects().length &&
    !node.closest('[hidden], [aria-hidden="true"]') && getComputedStyle(node).visibility === "visible";

  // The heading wrapper and text wrapper are siblings. Other expandable boxes
  // on the page can contain company information or suggested jobs.
  for (const heading of document.querySelectorAll("h2")) {
    if (!/^about\s+the\s+job$/i.test(heading.textContent.trim()) || !visible(heading)) continue;
    const wrapper = heading.parentElement.nextElementSibling;
    const box = wrapper?.querySelector('[data-testid="expandable-text-box"]');
    if (visible(box)) return linkedInText(box);
  }

  // Older LinkedIn layouts use a dedicated description container.
  const legacy = document.querySelectorAll(
    ".jobs-description__text, .jobs-description__content, .description__text .show-more-less-html__markup"
  );
  const body = Array.from(legacy).find(visible);
  return body ? linkedInText(body) : "";
}

function linkedInText(body) {
  const clone = body.cloneNode(true);
  clone.querySelectorAll('button, [role="button"], [data-testid="expandable-text-button"], script, style, svg, [hidden], [aria-hidden="true"]').forEach(node => node.remove());
  // Detached textContent includes the full collapsed description but loses block breaks.
  for (const block of clone.querySelectorAll("br, p, li, div, h2, h3, h4")) {
    block.before(" ");
    block.after(" ");
  }
  return clone.textContent.replace(/\.+(?=\s|$)/g, "").replace(/\s+/g, " ").trim().slice(0, 40_000);
}

function getJobText() {
  if (IS_LINKEDIN) return getLinkedInDescription();
  if (IS_NAUKRI) return getNaukriDescription();
  if (isOracleCandidateSite(location)) {
    // Oracle renders the employer and team sections before or alongside the job.
    // Wait for the job binding instead of scoring the whole page while it loads.
    if (!/\/job\/[^/]+\/?$/i.test(location.pathname)) return "";
    return descriptionText(document.querySelector(".job-details__description-content[data-bind*='.job.description']"));
  }

  const selectors = [
    "[data-testid='job-description']",
    "#jobDescriptionText",
    ".jobs-description__text",
    "#job-description",
    ".job-description",
    ".job-description-text",
    ".description__text",
    ".jobs-description__content",
    "[data-job-description]",
    // SAP SuccessFactors (including Deloitte South Asia).
    "[data-careersite-propertyid='description']",
    ".jobdescription",
    // HCLTech exposes only schema.org microdata. Ignore unrelated descriptions.
    "[itemtype$='/JobPosting'] [itemprop~='description']",
    "article",
    "main"
  ];

  const element = selectors
    .map((selector) => document.querySelector(selector))
    .find((candidate) => candidate && candidate.textContent.trim().length > 250);

  return descriptionText(element);
}

function descriptionText(element) {
  if (!element) return "";
  const clone = element.cloneNode(true);
  clone.querySelectorAll("script, style, noscript, svg, form, button").forEach((node) => node.remove());
  return textWithBlockBreaks(clone);
}

function getPageText() {
  if (!document.body) return "";
  const clone = document.body.cloneNode(true);
  clone.querySelectorAll(`#${HOST_ID}, script, style, noscript, svg, form, button, [hidden], [aria-hidden="true"]`)
    .forEach(node => node.remove());
  return textWithBlockBreaks(clone);
}

function textWithBlockBreaks(clone) {
  // textContent otherwise joins requirements across <br> and block boundaries.
  for (const node of clone.querySelectorAll("br, p, li, div, section, article, h1, h2, h3, h4")) {
    node.before(" ");
    node.after(" ");
  }
  return clone.textContent.replace(/\s+/g, " ").trim().slice(0, 40_000);
}

function scorePage() {
  if (!hasExtensionContext() || hasJobDescription) return;
  manualPageUrl = location.href;
  lastText = null;
  analyze().catch(console.error);
}

function enablePanelDragging(host, shadow) {
  const panel = shadow.querySelector(".panel");
  const title = shadow.querySelector(".title");
  const toggle = shadow.getElementById("toggle");
  let drag;
  let resizing;
  let suppressClick = false;
  let positioned = false;

  function place(right, top) {
    const { width, height } = host.getBoundingClientRect();
    const maxRight = Math.max(8, window.innerWidth - width - 8);
    const maxTop = Math.max(8, window.innerHeight - height - 8);
    host.style.setProperty("right", `${Math.max(8, Math.min(right, maxRight))}px`, "important");
    host.style.setProperty("top", `${Math.max(8, Math.min(top, maxTop))}px`, "important");
    host.style.setProperty("left", "auto", "important");
    host.style.setProperty("bottom", "auto", "important");
    positioned = true;
  }

  panel.addEventListener("pointerdown", event => {
    if (!event.isPrimary || event.button !== 0 || drag || resizing) return;
    suppressClick = false;
    if (event.target === shadow.querySelector(".resize-handle") && !panel.classList.contains("collapsed")) {
      const rect = panel.getBoundingClientRect();
      const hostRect = host.getBoundingClientRect();
      resizing = { id: event.pointerId, x: event.clientX, y: event.clientY,
        width: rect.width, height: rect.height, left: hostRect.right - rect.width, top: hostRect.top,
        target: event.target };
      panelInteractionActive = true;
      event.target.setPointerCapture(event.pointerId);
      event.preventDefault();
      return;
    }
    if (event.target === shadow.getElementById("score-page")) return;
    if (panelMode !== "meter" && !panel.classList.contains("collapsed") && !title.contains(event.target)) return;
    const rect = host.getBoundingClientRect();
    drag = {
      id: event.pointerId, x: event.clientX, y: event.clientY,
      right: window.innerWidth - rect.right, top: rect.top,
      target: event.target, moved: false
    };
    panelInteractionActive = true;
    // Capture on the original target so a stationary press still clicks the plus.
    event.target.setPointerCapture(event.pointerId);
  });

  panel.addEventListener("pointermove", event => {
    if (resizing && resizing.id === event.pointerId) {
      const minWidth = panel.classList.contains("multiple") ? Math.min(482, window.innerWidth - 32) : 240;
      const maxWidth = Math.max(minWidth, Math.min(window.innerWidth - 32, window.innerWidth - resizing.left - 8));
      const maxHeight = Math.max(180, Math.min(window.innerHeight - 32, window.innerHeight - resizing.top - 8));
      const width = Math.max(minWidth, Math.min(maxWidth, resizing.width + event.clientX - resizing.x));
      const height = Math.max(180, Math.min(maxHeight, resizing.height + event.clientY - resizing.y));
      panel.style.setProperty("width", `${width}px`);
      panel.style.setProperty("height", `${height}px`);
      place(window.innerWidth - resizing.left - width, resizing.top);
      event.preventDefault();
      return;
    }
    if (!drag || drag.id !== event.pointerId) return;
    const dx = event.clientX - drag.x;
    const dy = event.clientY - drag.y;
    if (!drag.moved && Math.hypot(dx, dy) < 4) return;
    drag.moved = true;
    suppressClick = true;
    panel.classList.toggle("dragging", true);
    event.preventDefault();
    place(drag.right - dx, drag.top + dy);
  });

  function finishDrag(event) {
    if (resizing) {
      if (resizing.id !== event.pointerId) return;
      const { target, id } = resizing;
      resizing = null;
      panelInteractionActive = false;
      if (target.hasPointerCapture(id)) target.releasePointerCapture(id);
      savePanelLayout(host, shadow);
      return;
    }
    if (!drag) return;
    if (drag.id !== event.pointerId) return;
    const { target, id, moved } = drag;
    drag = null;
    panelInteractionActive = false;
    panel.classList.remove("dragging");
    if (target.hasPointerCapture(id)) target.releasePointerCapture(id);
    if (moved) savePanelLayout(host, shadow);
    else applyPanelLayout();
  }
  panel.addEventListener("pointerup", finishDrag);
  panel.addEventListener("pointercancel", finishDrag);
  panel.addEventListener("lostpointercapture", finishDrag);
  panel.addEventListener("click", event => {
    if (!suppressClick || event.detail === 0) return;
    suppressClick = false;
    event.preventDefault();
    event.stopImmediatePropagation();
  }, true);
  // The padding around the plus is part of the collapsed control too.
  shadow.querySelector(".header").addEventListener("click", event => {
    if (panel.classList.contains("collapsed") && event.target !== toggle && event.target !== shadow.getElementById("close") && event.target !== shadow.getElementById("score-page")) toggle.click();
  });

  function keepInViewport() {
    if (!positioned || drag || resizing || panelMode === "closed") return;
    const rect = host.getBoundingClientRect();
    place(window.innerWidth - rect.right, rect.top);
    savePanelLayout(host, shadow);
  }
  window.addEventListener("resize", keepInViewport);
  panel.addEventListener("transitionend", keepInViewport);
}

function createOverlay() {
  if (document.getElementById(HOST_ID)) return document.getElementById(HOST_ID).shadowRoot;

  if (document.fonts && !interFont) {
    interFont = new FontFace("JobMatcherInter", `url("${chrome.runtime.getURL("assets/fonts/inter-latin.woff2")}")`,
      { weight: "100 900", display: "swap" });
    document.fonts.add(interFont);
  }
  const host = document.createElement("div");
  overlayHost = host;
  host.id = HOST_ID;
  document.documentElement.append(host);

  const shadow = host.attachShadow({ mode: "open" });
  shadow.innerHTML = `
    <style>
      :host {
        all: initial;
        display: block;
        position: fixed;
        top: 72px;
        right: 16px;
        z-index: 2147483647;
        font-family: JobMatcherInter, Inter, ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      }

      .panel {
        box-sizing: border-box;
        width: 302px;
        height: min(620px, calc(100vh - 88px));
        min-width: 240px;
        min-height: 180px;
        max-width: calc(100vw - 32px);
        max-height: calc(100vh - 32px);
        display: flex;
        flex-direction: column;
        overflow: hidden;
        position: relative;
        border: 1px solid rgba(29, 49, 82, 0.14);
        border-radius: 18px;
        background: rgba(255, 255, 255, 0.96);
        color: #000000;
        box-shadow: 0 18px 55px rgba(29, 49, 82, 0.22);
        backdrop-filter: blur(16px);
      }

      .panel.collapsed {
        min-width: 0;
        width: 84px;
        height: 48px;
        min-height: 48px;
        max-height: 48px;
      }

      .resize-handle {
        position: absolute;
        right: 0;
        bottom: 0;
        width: 20px;
        height: 20px;
        cursor: nwse-resize;
        touch-action: none;
        background: linear-gradient(135deg, transparent 55%, #a7b2c2 56%, #a7b2c2 61%, transparent 62%, transparent 72%, #a7b2c2 73%, #a7b2c2 78%, transparent 79%);
      }
      .collapsed .resize-handle { display: none; }

      .panel.collapsed:has(.score-page:not([hidden])) {
        width: 210px;
        max-width: calc(100vw - 32px);
      }

      .score-page {
        width: auto;
        flex-basis: 100%;
        order: 3;
        margin-bottom: 10px;
        padding: 0 10px;
        font-size: 12px;
        font-weight: 700;
        white-space: nowrap;
      }

      .score-page[hidden] { display: none; }

      .collapsed .score-page {
        flex-basis: auto;
        order: 0;
        margin-bottom: 0;
      }

      .header {
        flex: none;
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: space-between;
        min-height: 48px;
        padding: 0 10px 0 15px;
        border-bottom: 1px solid #e3eaf5;
      }

      .title {
        display: flex;
        align-items: center;
        gap: 8px;
        white-space: nowrap;
        font-size: 13px;
        font-weight: 800;
        letter-spacing: -0.01em;
        cursor: grab;
        user-select: none;
        touch-action: none;
      }

      .brand-logo {
        width: 24px;
        height: 24px;
        flex: none;
        border-radius: 5px;
        pointer-events: none;
      }

      button {
        display: grid;
        place-items: center;
        width: 30px;
        height: 30px;
        border: 0;
        border-radius: 9px;
        background: #eef4fe;
        color: #000000;
        cursor: pointer;
        font: inherit;
        font-size: 18px;
      }

      .controls { display: flex; gap: 4px; margin-left: auto; }
      .controls button { width: 28px; height: 28px; padding: 0; }
      .controls button:hover { background: #dce8ff; }
      .controls .close { color: #be324b; background: #fff0f1; }
      .controls .close:hover { background: #ffdde2; }
      .close svg { width: 11px; height: 11px; pointer-events: none; }
      .panel.multiple:not(.collapsed):not(.meter) {
        width: 574px;
        min-width: min(482px, calc(100vw - 32px));
      }
      .columns {
        display: grid;
        grid-auto-flow: column;
        grid-auto-columns: minmax(210px, 1fr);
        gap: 24px;
      }
      .columns article { min-width: 0; position: relative; }
      .columns article + article::before {
        content: "";
        position: absolute;
        inset: 0 auto 0 -12px;
        border-left: 1px solid #e3eaf5;
      }
      .filename {
        font-size: 14px;
        font-weight: 750;
        margin: 0 0 12px;
        overflow-wrap: anywhere;
      }
      .filename:empty { display: none; }
      .panel.meter {
        width: 82px;
        height: 82px;
        min-width: 0;
        min-height: 0;
        border: none;
        border-radius: 50%;
        touch-action: none;
      }
      .panel:not(.meter) #compact, .meter > :not(#compact), .collapsed #meter-only { display: none; }
      .panel.meter.multiple {
        width: max-content;
        height: auto;
        max-height: calc(100vh - 88px);
        border-radius: 16px;
      }
      #compact { overflow-y: auto; overscroll-behavior: contain; }
      #compact button {
        display: flex;
        width: 100%;
        height: auto;
        padding: 0;
        background: transparent;
        color: #152944;
        cursor: grab;
        text-align: left;
      }
      #compact button:focus-visible { outline-offset: -3px; }
      #compact button > * { pointer-events: none; }
      .multiple #compact button { gap: 9px; padding: 7px 12px 7px 8px; }
      .multiple #compact button:hover { background: #eef4fe; }
      .multiple #compact button + button { border-top: 1px solid #e3eaf5; }
      .multiple #compact .score-ring { flex: none; width: 52px; height: 52px; }
      .multiple #compact .score-ring::after { inset: 5px; }
      .multiple #compact .score { font-size: 15px; }
      .meter-name {
        font-size: 12px;
        font-weight: 650;
        line-height: 1.4;
        max-width: 132px;
        overflow-wrap: anywhere;
        display: -webkit-box;
        -webkit-box-orient: vertical;
        -webkit-line-clamp: 2;
        overflow: hidden;
      }

      button:focus-visible {
        outline: 2px solid #4287f5;
        outline-offset: 2px;
      }

      .content {
        padding: 16px;
        flex: 1;
        min-height: 0;
        overflow-y: auto;
        overscroll-behavior: contain;
        box-sizing: border-box;
      }

      .score-row {
        display: grid;
        grid-template-columns: minmax(82px, 82px) minmax(0, 1fr);
        gap: 15px;
        align-items: center;
      }

      .score-ring {
        display: grid;
        place-items: center;
        width: 82px;
        height: 82px;
        border-radius: 50%;
        background: conic-gradient(#4287f5 var(--score), #dce6f7 0);
        position: relative;
      }

      .score-ring::after {
        content: "";
        position: absolute;
        inset: 7px;
        border-radius: inherit;
        background: #fff;
      }

      .score {
        z-index: 1;
        font-size: 24px;
        font-weight: 850;
        letter-spacing: -0.06em;
      }

      .score-label {
        margin: 0 0 4px;
        color: #000000;
        font-size: 11px;
        font-weight: 700;
        text-transform: uppercase;
        letter-spacing: 0.08em;
      }

      .summary {
        margin: 0;
        font-size: 13px;
        line-height: 1.45;
      }

      .comparison-scores {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(72px, 1fr));
        gap: 12px 8px;
        margin-top: 16px;
      }
      .comparison-scores:empty { display: none; }
      .model-score { text-align: center; min-width: 0; }
      .model-ring {
        display: grid; place-items: center; width: 64px; height: 64px;
        margin: 0 auto 6px; border-radius: 50%;
        background:
          radial-gradient(closest-side, #fff calc(100% - 3px), transparent calc(100% - 3px)),
          conic-gradient(#4287f5 var(--score, 0%), #cddffc 0);
        font-size: 17px; font-weight: 800; color: #4287f5;
      }
      .model-name { font-size: 10px; font-weight: 700; overflow-wrap: anywhere; }
      .model-status { margin-top: 4px; font-size: 10px; line-height: 1.4; color: #000000; overflow-wrap: anywhere; }
      .retry { width: auto; height: auto; margin: 5px auto 0; padding: 4px 8px; font-size: 10px; }
      .divider {
        height: 1px;
        margin: 15px 0;
        background: #e5ebf5;
      }

      .section-title {
        margin: 0 0 8px;
        color: #000000;
        font-size: 10px;
        font-weight: 800;
        letter-spacing: 0.1em;
        text-transform: uppercase;
      }

      .chips {
        display: flex;
        flex-wrap: wrap;
        gap: 6px;
        min-height: 24px;
      }

      .chip {
        padding: 5px 8px;
        border-radius: 999px;
        background: #e7f4ef;
        color: #095f58;
        font-size: 11px;
        font-weight: 700;
      }

      .chip.missing {
        background: #fdf0ef;
        color: #a33a31;
      }

      .empty {
        color: #000000;
        font-size: 11px;
      }

      .chips:not(.expanded) .chip:nth-child(n+9),
      .more[hidden] {
        display: none;
      }

      .more {
        width: auto;
        height: 26px;
        margin-top: 4px;
        padding: 0;
        background: transparent;
        color: #4287f5;
        font-size: 12px;
        font-weight: 700;
      }

      .more:hover { text-decoration: underline; }
      .chip { overflow-wrap: anywhere; }

      .settings {
        display: block;
        width: auto;
        margin-top: 14px;
        border: 0;
        background: transparent;
        color: #4287f5;
        font-size: 11px;
        font-weight: 800;
        cursor: pointer;
      }

      .collapsed .header {
        padding: 0 9px;
      }

      .panel.collapsed,
      .collapsed #toggle {
        cursor: grab;
        user-select: none;
        touch-action: none;
      }

      .panel.dragging,
      .panel.dragging * {
        cursor: grabbing;
      }

      .collapsed .title,
      .collapsed .content {
        display: none;
      }

      @media (max-width: 720px) {
        :host {
          top: auto;
          right: 10px;
          bottom: 10px;
        }

        .panel {
          width: min(302px, calc(100vw - 20px));
        }
      }
    </style>
    <section class="panel collapsed" aria-label="AI Job Matcher">
      <div id="compact" aria-live="polite"></div>
      <div class="header">
        <div class="title"><img class="brand-logo" src="${chrome.runtime.getURL('assets/icons/icon-32.png')}" srcset="${chrome.runtime.getURL('assets/icons/icon-64.png')} 2x" width="24" height="24" alt="">AI Job Matcher</div>
        <button id="score-page" class="score-page" type="button" hidden>Score this page</button>
        <div class="controls">
          <button id="meter-only" type="button" title="Meter only" aria-label="Meter only"><svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="8" cy="8" r="6" opacity=".2"/><path d="M8 2a6 6 0 1 1-6 6"/></svg></button>
          <button id="toggle" type="button" aria-label="Expand match panel" aria-expanded="false" title="Expand">+</button>
          <button id="close" class="close" type="button" aria-label="Close match panel" title="Close panel. Click AI Job Matcher in the browser toolbar to reopen."><svg viewBox="0 0 10 10" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><path d="M2 2L8 8M8 2L2 8" /></svg></button>
        </div>
      </div>
      <div class="content">
        <div class="columns"></div>
        <template id="comparison">
          <article>
            <h3 class="filename"></h3>
            <div class="score-row">
              <div class="score-ring" style="--score: 0%">
                <span class="score">0%</span>
              </div>
              <div>
                <p class="score-label">Keyword match</p>
                <p class="summary">Upload or enable a resume in settings.</p>
              </div>
            </div>
            <div class="comparison-scores" aria-label="Selected match scores" aria-live="polite"></div>
            <div class="divider"></div>
            <p class="section-title">Matched skills</p>
            <div id="matched" class="chips matched"><span class="empty">No data yet</span></div>
            <button class="more" type="button" aria-controls="matched" aria-expanded="false" hidden>Show more</button>
            <div class="divider"></div>
            <p class="section-title">Missing skills</p>
            <div id="missing" class="chips missing"><span class="empty">No data yet</span></div>
            <button class="more" type="button" aria-controls="missing" aria-expanded="false" hidden>Show more</button>
          </article>
        </template>
        <button class="settings" type="button">Manage resumes</button>
      </div>
      <div class="resize-handle" aria-hidden="true"></div>
    </section>
  `;

  enablePanelDragging(host, shadow);
  applyPanelLayout();

  shadow.getElementById("meter-only").addEventListener("click", () => savePanelMode("meter"));
  shadow.getElementById("compact").addEventListener("click", () => savePanelMode("expanded"));
  shadow.getElementById("toggle").addEventListener("click", () => {
    const collapsed = shadow.querySelector(".panel").classList.contains("collapsed");
    savePanelMode(collapsed ? "expanded" : "collapsed");
  });
  shadow.getElementById("close").addEventListener("click", () => savePanelMode("closed"));
  shadow.getElementById("score-page").addEventListener("click", scorePage);
  applyPanelMode();

  shadow.querySelector(".settings").addEventListener("click", () => {
    callExtension(() => chrome.runtime.sendMessage({ type: "OPEN_OPTIONS" })).catch(console.error);
  });

  return shadow;
}

function renderKeywords(list, items, placeholder) {
  const button = list.nextElementSibling;
  button.hidden = items.length <= 8;
  if (button.hidden) {
    list.classList.remove("expanded");
    button.setAttribute("aria-expanded", "false");
    button.textContent = "Show more";
  }
  list.replaceChildren();
  if (!items.length) {
    const empty = document.createElement("span");
    empty.className = "empty";
    empty.textContent = placeholder;
    list.append(empty);
    return;
  }
  for (const { keyword, label } of items) {
    const chip = document.createElement("span");
    chip.className = "chip " + list.id.split("-")[0];
    chip.textContent = label ?? keyword;
    list.append(chip);
  }
}

function renderMatch(card, match, hasResume) {
  const scoreRing = card.querySelector(".score-ring");
  const score = card.querySelector(".score");
  const summary = card.querySelector(".summary");
  const matched = card.querySelector(".matched");
  const missing = card.querySelector(".missing");

  scoreRing.style.setProperty("--score", `${match.score}%`);
  score.textContent = `${match.score}%`;

  if (!hasResume || !hasJobDescription) {
    score.textContent = "—";
    summary.textContent = hasResume ? "Waiting for a job description." : "Upload or enable a resume in settings.";
    renderKeywords(matched, [], "No data yet");
    renderKeywords(missing, [], "No data yet");
    return;
  }

  if (!match.jobKeywordCount) {
    score.textContent = "—";
    summary.textContent = "No recognized skills found in this job description.";
    renderKeywords(matched, [], "No recognized skills");
    renderKeywords(missing, [], "No recognized skills");
    return;
  }

  const label = match.score >= 75 ? "Strong alignment" : match.score >= 50 ? "Good foundation" : "Room to improve";
  summary.textContent = `${label} · ${match.matched.length} of ${match.jobKeywordCount} job skills found.`;
  renderKeywords(matched, match.matched, "No direct matches found");
  renderKeywords(missing, match.missing, "No major gaps found");
}

function createMeter(card, resume, showName) {
  const button = document.createElement("button");
  button.type = "button";
  button.append(card.querySelector(".score-ring").cloneNode(true));
  if (showName) {
    const label = document.createElement("span");
    label.className = "meter-name";
    label.textContent = resume.fileName;
    button.append(label);
  }
  const score = card.querySelector(".score").textContent;
  const description = resume ? resume.fileName + " · " + score : "No enabled resume";
  button.title = description + " · Click to expand";
  button.setAttribute("aria-label", button.title);
  return button;
}

function renderModelScores(comparison) {
  const { card, resume, modelResults } = comparison;
  const container = card.querySelector('.comparison-scores');
  container.replaceChildren();
  for (const id of selectedModels.filter(id => id !== 'js-similarity')) {
    const card = document.createElement('div');
    card.className = 'model-score';
    const ring = document.createElement('div');
    ring.className = 'model-ring';
    const name = document.createElement('div');
    name.className = 'model-name';
    name.textContent = availableModels.find(model => model.id === id)?.name ?? id;
    const status = document.createElement('div');
    status.className = 'model-status';
    const result = modelResults.get(id);
    const value = result?.score;
    ring.style.setProperty('--score', `${Number.isFinite(value) ? Math.max(0, Math.min(100, value)) : 0}%`);
    ring.textContent = typeof value === 'number' ? `${value}%` : result?.loading ? '…' : '—';
    status.textContent = !resume ? 'Upload or enable a resume' : !hasJobDescription ? 'Waiting for a job' : result?.error ?? (result?.loading ? 'Scoring…' : '');
    card.append(ring, name, status);
    if (result?.error && resume && hasJobDescription) {
      const retry = document.createElement('button');
      retry.className = 'retry';
      retry.textContent = 'Retry';
      retry.addEventListener('click', () => requestModelScore(comparison, id, lastText, scoreVersion));
      card.append(retry);
    }
    container.append(card);
  }
}

async function requestModelScore(comparison, id, jobText, version) {
  if (!hasExtensionContext()) return;
  const { modelResults, resume } = comparison;
  modelResults.set(id, { loading: true });
  renderModelScores(comparison);
  let result;
  try {
    result = await callExtension(() => chrome.runtime.sendMessage({ type: 'SCORE_MODEL', model: id, resumeId: resume.id, jobText }));
    if (contextInvalidated) return;
    if (!result || (!result.error && typeof result.score !== 'number')) throw new Error('No score received. Try again.');
  } catch (error) {
    result = { error: error.message };
  }
  if (version !== scoreVersion || panelMode === 'closed') return;
  modelResults.set(id, result);
  renderModelScores(comparison);
}

async function analyze() {
  if (!hasExtensionContext() || panelMode === "closed") return;
  if (!isSupportedUrl()) {
    document.getElementById(HOST_ID)?.remove();
    return;
  }

  if (manualPageUrl !== location.href) manualPageUrl = null;
  const jobText = getJobText() || (manualPageUrl !== null ? getPageText() : "");
  hasJobDescription = Boolean(jobText);
  applyPanelMode();
  const version = ++analysisVersion;
  if (jobText === lastText && document.getElementById(HOST_ID)) return;

  const saved = await callExtension(() => chrome.storage.local.get(["resume", "resumes"]));
  if (!saved) return;
  if (version !== analysisVersion || panelMode === "closed") return;
  lastText = jobText;
  const currentScoreVersion = ++scoreVersion;
  const resumes = enabledResumes(saved);
  const shadow = createOverlay();
  const columns = shadow.querySelector(".columns");
  columns.replaceChildren();
  shadow.querySelector(".panel").classList.toggle("multiple", resumes.length > 1);
  const compact = shadow.getElementById("compact");
  compact.replaceChildren();
  comparisons = (resumes.length ? resumes : [null]).map((resume, index) => {
    const card = shadow.getElementById("comparison").content.firstElementChild.cloneNode(true);
    card.querySelector(".filename").textContent = resume?.fileName ?? "";
    for (const kind of ["matched", "missing"]) {
      const list = card.querySelector("." + kind);
      list.id = kind + "-" + index;
      const button = list.nextElementSibling;
      button.setAttribute("aria-controls", list.id);
      button.addEventListener("click", () => {
        const expanded = list.classList.toggle("expanded");
        button.setAttribute("aria-expanded", String(expanded));
        button.textContent = expanded ? "Show less" : "Show more";
      });
    }
    const match = calculateMatch(resume?.text ?? "", jobText);
    renderMatch(card, match, Boolean(resume));
    columns.append(card);
    compact.append(createMeter(card, resume, resumes.length > 1));
    return { resume, card, modelResults: new Map() };
  });
  applyPanelLayout();
  for (const comparison of comparisons) {
    renderModelScores(comparison);
    if (!comparison.resume || !jobText) continue;
    for (const id of selectedModels.filter(id => id !== 'js-similarity')) {
      requestModelScore(comparison, id, jobText, currentScoreVersion);
    }
  }
}

function scheduleAnalysis() {
  if (contextInvalidated || analysisTimer) return;
  if (!isSupportedUrl()) {
    document.getElementById(HOST_ID)?.remove();
    return;
  }
  analysisTimer = setTimeout(() => {
    analysisTimer = null;
    analyze().catch(console.error);
  }, ANALYSIS_DELAY);
}

chrome.storage.onChanged.addListener((changes, areaName) => {
  // A mode change in another tab must not create an uninitialized meter here.
  if (areaName !== "local" || !isSupportedUrl() || !hasExtensionContext()) return;
  if (changes.panelLayout) {
    panelLayout = changes.panelLayout.newValue ?? null;
    applyPanelLayout(panelLayout);
  }
  if (changes.panelMode) {
    panelMode = changes.panelMode.newValue ?? "auto";
    if (panelMode !== "closed") createOverlay();
    applyPanelMode();
  }
  if (changes.selectedModels) selectedModels = changes.selectedModels.newValue ?? ['js-similarity'];
  if (changes.freeModels) {
    availableModels = changes.freeModels.newValue ?? [];
    if (panelMode !== 'closed') comparisons.forEach(renderModelScores);
  }
  const visibilityChanged = changes.panelMode &&
    (changes.panelMode.oldValue === "closed" || panelMode === "closed");
  if (changes.resume || changes.resumes || visibilityChanged || changes.selectedModels || changes.openRouterApiKey) {
    scoreVersion++;
    analysisVersion++;
    lastText = null;
    if (changes.resumes) analyze().catch(console.error);
    else scheduleAnalysis();
  }
});

const observer = new MutationObserver(scheduleAnalysis);
async function initialize() {
  if (!isSupportedUrl()) return;
  const saved = await callExtension(() => chrome.storage.local.get(["panelMode", "selectedModels", "freeModels", "panelLayout"]));
  if (!saved) return;
  selectedModels = saved.selectedModels ?? ['js-similarity'];
  availableModels = saved.freeModels ?? [];
  panelMode = saved.panelMode ?? "auto";
  panelLayout = saved.panelLayout ?? null;
  // A disconnected script can leave its old overlay behind after an update.
  document.getElementById(HOST_ID)?.remove();
  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (message?.type === "PING_CONTENT" && hasExtensionContext()) sendResponse({ ok: true });
  });
  observer.observe(document.documentElement, {
    childList: true, subtree: true, characterData: true, attributes: true,
    attributeFilter: ["class", "style", "hidden", "aria-hidden"]
  });
  // Do not flash the panel on reload after a permanent close.
  if (panelMode !== "closed") createOverlay();
  await analyze();
}

initialize().catch(console.error);
