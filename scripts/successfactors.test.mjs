import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";
import { calculateMatch } from "../src/shared.js";
import { isOracleCandidateSite, isSupportedJobSite } from "../src/job-sites.js";

const source = (await readFile(new URL("../src/content.js", import.meta.url), "utf8"))
  .replace(/^import .*;\n/gm, "")
  .split("function createOverlay()")[0];

// Deloitte South Asia posting 62545844 has no <article> or <main>.
const description = `Team Lead | Full Stack - Node + React | Mumbai
  Your Work Profile
  Strong proficiency in developing React applications, JavaScript, including DOM manipulation.
  Experience with popular React.JS workflows (such as Flux or Redux) and RESTful APIs.
  Key skills required
  Familiarity with code versioning tool Git.`;

function element(textContent) {
  return { textContent, cloneNode: () => ({ textContent, querySelectorAll: () => [] }) };
}

function jobPage(url, elements) {
  const context = vm.createContext({
    isOracleCandidateSite, isSupportedJobSite,
    location: new URL(url),
    document: { querySelector: key => elements.get(key) }
  });
  vm.runInContext(source, context);
  assert.equal(vm.runInContext("isSupportedUrl()", context), true);
  return context;
}

test("Alstom AI Engineer opens from email and direct links and excludes job segments and similar jobs", () => {
  const url = "https://jobsearch.alstom.com/job/Bangalore-AI-Engineer-KA/1424297033/";
  const posting = [
    "AI Engineer in Bangalore. Your future role includes designing and implementing AI/ML models.",
    "All about you. Excellent knowledge of Python programming and experience with pandas,",
    "scikit-learn, Keras, NumPy, TensorFlow and PyTorch. Experience with Microsoft Azure cloud platform."
  ].join(" ");
  const elements = new Map([
    [".jobdescription", element(posting)],
    ["main", element(posting + " Job Segment: Cloud. Find similar jobs: Java developer")]
  ]);
  for (const query of ["", "?from=email&refid=123&utm_source=J2WEmail&source=2&eid=example&locale=en_GB"]) {
    const page = jobPage(url + query, elements);
    assert.equal(page.getJobText(), posting);
  }
  assert.equal(isSupportedJobSite(new URL("https://www.alstom.com/")), false);
});

for (const selector of ["[data-careersite-propertyid='description']", ".jobdescription"]) {
  test(`SuccessFactors reads only the posting from ${selector}`, () => {
    const elements = new Map([[selector, element(description)]]);
    const context = jobPage("https://southasiacareers.deloitte.com/job/Mumbai/62545844/", elements);
    const expected = description.replace(/\s+/g, " ");
    assert.equal(context.getJobText(), expected);

    // A broader page wrapper must not pull related jobs into the score.
    elements.set("main", element(description + " Find similar jobs: Python developer"));
    assert.equal(context.getJobText(), expected);
  });
}

test("HCLTech reads the JobPosting description and separates skills across line breaks", () => {
  const lines = [
    "Job Summary", "JD:", "Must Have:", "Programming skills: Java/Core Java, Springboot, Node JS",
    "Cloud & Deployment: CI/CD using Github actions and AWS (S3, CloudFront)",
    "Deployment: Docker (atleast basic experience)", "Testing : Unit, integration",
    "Good to Have:", "Backend : GraphQL", "Deployment: Kubernetes.",
    "Testing : automated UI tests using Playwright", "Gen AI / ML capabilities"
  ];
  // A <br> contributes no whitespace to textContent.
  const body = element(lines.join(""));
  body.cloneNode = () => {
    const breaks = lines.slice(1).map(() => ({
      text: "",
      before(value) { this.text += value; },
      after(value) { this.text += value; }
    }));
    return {
      querySelectorAll: selector => selector.includes("br") ? breaks : [],
      get textContent() { return lines.map((line, i) => line + (breaks[i]?.text ?? "")).join(""); }
    };
  };
  const elements = new Map([["[itemtype$='/JobPosting'] [itemprop~='description']", body]]);
  const context = jobPage("https://careers.hcltech.com/job/Technical-Specialist/201960-en_US", elements);
  const text = context.getJobText();
  assert.equal(text, lines.join(" "));
  assert.equal(calculateMatch("Node.js GraphQL Playwright Spring Boot Amazon CloudFront", text).matched.length, 5);
});
