# AI Job Matcher

<img src="ai-job-matcher-logo.png" alt="AI Job Matcher logo" width="96" height="96">

A Manifest V3 Chrome extension that compares saved resumes with the job description on supported job portals.

## Features

- Upload multiple TXT, PDF, or DOCX resumes together or one at a time. Remove individual files or paste a job description in settings for a local preview. Existing single resumes carry over automatically.
- Use **Rename** to change the display name. **Replace** updates the file and keeps the name and checkbox state. Failed uploads leave the previous resume intact.
- Clear **Enabled** to exclude a resume from the preview, overlay, meter and future AI requests. Existing and newly uploaded resumes start enabled.
- Store resume text locally in the browser. Optional AI scoring sends resume text and job descriptions to OpenRouter and its providers.
- Analyze job descriptions on common job portals.
- Compare scores and matched and missing skills side by side for each enabled resume. Scroll horizontally for additional resumes.
- Automatically minimize when no job description is detected and expand when one appears.
- Activate on every HTTP(S) page whose full URL contains `career`, regardless of the website or domain.
- Continue activating on configured legacy job portals such as LinkedIn, Indeed, Glassdoor, Naukri, and Workday even when their URLs do not contain `career`.
- Remember the overlay position and expanded size across tabs and reloads.
- Resize the expanded overlay horizontally or vertically; panel content adapts to smaller sizes.
- Use **Score this page** when no job description is detected to score the current page's text. The button hides while that page is scored and returns on other pages without a detected description.
- Restore overlays in already-open supported tabs when the extension reloads or updates, including homepages without a job description.
- Remember minimize, maximize and **Meter only** choices across pages and reloads. Meter mode shows a single circle for one enabled resume. With multiple enabled resumes, it stacks the circles with each resume name on the right. Drag to move the widget or click any meter to expand.
- Close the panel with the × button. Click **AI Job Matcher** in Chrome’s Extensions menu or pinned toolbar icon to open settings and show the expanded panel again on supported job sites. Restore automatic sizing in settings under **Match panel**.
- Update automatically when the job description, resume, or model selection changes.
- Choose one or more scores in settings: **JS similarity** and free decision models fetched live from OpenRouter, including available Perplexity Decider variants.
- Keep the large keyword match percentage and matched/missing skills unchanged; compare selected scores in smaller circles below it.

Matching uses a local catalog of over 1,900 skills, tools, methods, and certifications across 14 categories: software; data and research; business and projects; finance and accounting; marketing and sales; HR and administration; design and media; engineering and manufacturing; construction and environment; healthcare and life sciences; education and social services; legal and compliance; logistics, retail and hospitality; and agriculture and other trades.

Only recognized skills contribute to the score. Generic words such as `develop`, `skill`, and `principles` are excluded. Multiword skills stay together, and aliases match in both directions (for example, HLD / High Level Design, LLD / Low Level Design, and Go / Golang). Skill names are not stemmed. C, R, and Go require that capitalization to reduce matches against ordinary prose; other entries are case insensitive. All recognized skills participate in scoring, without a top-N cutoff.

On Naukri, matching reads the active job's description section, including candidate requirements and the separate Key Skills list. Adjacent skill chips are separated before matching, and content outside that section, such as recommended jobs, is excluded. The software catalog includes data migration, CSV/XML/JSON, field mapping, error handling, messaging systems, release management, and Oracle Cloud Infrastructure. Hospitality entries include property management systems (PMS), OPERA 5 (OPERA V5 / Opera PMS), OPERA Cloud, and Oracle Hospitality Integration Platform (OHIP) as distinct skills.

The catalog is broad but finite and currently uses English skill names. Unlisted skills are ignored, and mentions are not interpreted for context (for example, whether a requirement is optional or negated). Extend `src/skills.js` by adding a skill to its category using `Preferred name = alias = another alias`; keep distinct skills separate with `|`. Resume text stays in the browser when only JS similarity is selected.

## Optional OpenRouter scores

Reload the unpacked extension after building, then open its settings. Upload a resume, add an [OpenRouter API key](https://openrouter.ai/keys), and select the models to show under **Models to display**. Changes save automatically. **Refresh free models** fetches the current catalog; only text decision models with zero input, output, and request prices are listed. Model names and IDs come from OpenRouter rather than a fixed list. JS similarity is selected by default and requires no key.

For each selected AI model, the service worker sends each enabled resume separately with the detected job description to the [Decisions API](https://openrouter.ai/docs/guides/features/decisions), using a five-level qualification alignment rubric. The model's expected score on the 0–4 scale is converted to 0–100%. These are independent AI assessments, not hiring probabilities or averages of the keyword match. AI scores can work even when the local skill catalog recognizes no keywords. JS similarity appears only in the large keyword score; the small comparison circles show selected AI models. The large keyword score and skill lists always retain their local calculation.

Your key is stored locally and used only by the extension service worker. Selecting AI models enables sending your resume and job text while browsing supported job pages. Free providers may have their own data policies and rate limits. Removing the key or selecting only JS similarity stops future AI scoring. Requests already submitted may finish. No paid model fallback is configured; the catalog is rechecked at least every five minutes and requests set zero maximum prices. A model that cannot serve the scoring rubric displays an error rather than an invented score. Loading, quota, key, timeout, and provider errors appear independently with a Retry button. Recent scores are cached in worker memory for up to 50 unique model/resume/job/key combinations; rejected requests can be retried. Cached scores reset when the service worker restarts.

## Development

```bash
npm install
npm run build
npm run check
npm test
```

Load the project as an unpacked extension in `chrome://extensions` with Developer mode enabled. Use **Load unpacked** and select this project folder.

## Branding and Chrome Web Store icon

`ai-job-matcher-logo.png` is the original logo. Sized PNGs in `assets/icons/` supply the settings favicon and header, job match panel, Chrome toolbar and Extensions menu, and `chrome://extensions` management page. Reload the extension in `chrome://extensions` after building, then refresh open settings and job tabs to see updates. Pin **AI Job Matcher** from Chrome's Extensions menu to show its logo on the toolbar.

The manifest includes the 128×128 store and installation icon at `assets/icons/icon-128.png`, following [Chrome's extension icon requirements](https://developer.chrome.com/docs/extensions/reference/manifest/icons). Use that file if the Chrome Web Store dashboard requests a listing icon. To update a published listing, increment the manifest version above the currently published version, build, and upload an extension ZIP containing `manifest.json`, `assets/`, `dist/`, and `src/` at its root. Exclude `.env`, `node_modules/`, and development metadata. Store changes take effect after submitting the release through the developer dashboard and completing Chrome's review; editing local files does not update a live listing.

The settings page and overlay use the bundled Inter Latin variable font from @fontsource-variable/inter 6.0.1. See the [SIL Open Font License](assets/fonts/Inter-LICENSE.txt).
