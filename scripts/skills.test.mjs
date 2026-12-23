import assert from "node:assert/strict";
import test from "node:test";
import { SKILLS, SKILL_GROUPS } from "../src/skills.js";
import { calculateMatch, extractKeywords, tokenize } from "../src/shared.js";
import { description, candidateProfile, keySkills } from "./fixtures/naukri-job.mjs";

const keywords = (text) => extractKeywords(text).map((item) => item.keyword).sort();

test("excludes ordinary job prose while keeping the requested skills", () => {
  assert.deepEqual(keywords("Develop strong skill and principles. Java, Golang, HLD, LLD."),
    ["golang", "hld", "java", "lld"]);
  assert.deepEqual(keywords("We develop solutions, seek experience and skills, and follow principles."), []);
});

test("matches abbreviations and full names in either direction", () => {
  const short = "HLD, LLD, JS, TS, ML, AI, AWS, GCP, NodeJS, Postgres, Golang";
  const long = "High-Level Design, Low Level Design, JavaScript, TypeScript, Machine Learning, Artificial Intelligence, Amazon Web Services, Google Cloud Platform, Node.js, PostgreSQL, Go";
  for (const [resume, job] of [[short, long], [long, short]]) {
    const result = calculateMatch(resume, job);
    assert.equal(result.score, 100);
    assert.equal(result.matched.length, 11);
    assert.deepEqual(result.missing, []);
  }
});

test("preserves technical punctuation, word boundaries, and complete phrases", () => {
  assert.deepEqual(keywords("C++, C#, .NET, Node.js, CI/CD, Kubernetes, nursing"),
    [".net", "c#", "c++", "ci/cd", "kubernetes", "node.js", "nursing"]);
  assert.deepEqual(keywords("JavaScript, NoSQL, careless, principles, developed"), ["javascript"]);
  assert.deepEqual(keywords("Spring Boot, high–level design, patient care, critical care nursing"),
    ["critical care nursing", "hld", "patient care", "spring boot"]);
  assert.deepEqual(keywords("go to a room or take vitamin c. C, R, Go"), ["c", "golang", "r"]);
});

test("counts aliases together and prefers the longest skill phrase", () => {
  assert.deepEqual(extractKeywords("HLD high-level design HIGH LEVEL DESIGN"),
    [{ keyword: "hld", label: "HLD", frequency: 3 }]);
  assert.deepEqual(keywords("Spring Boot; Microsoft Excel; Google Cloud Platform"),
    ["gcp", "microsoft excel", "spring boot"]);
});

test("recognizes .NET framework aliases and spacing in job descriptions", () => {
  assert.deepEqual(keywords("**. NET Framework/Core, C#, and ASP. NET**"),
    [".net framework", "asp.net", "c#"]);
  assert.deepEqual(keywords(".net; .netframework; .netframekwork; .NET Core; ASP.NET Core"),
    [".net", ".net core", ".net framework", "asp.net core"]);
  assert.equal(calculateMatch(".netframework C# ASP.NET", ". NET Framework/Core, C#, and ASP. NET").score, 100);
  assert.equal(calculateMatch(".netframekwork", ".NET Framework").score, 100);
  assert.equal(calculateMatch(".NET Core ASP.NET Core", ". NET Core ASP. NET Core").score, 100);
  assert.deepEqual(keywords("net framework and internet networking"), []);
});

test("recognizes skills across all catalog categories", () => {
  const examples = [
    "Java", "Hypothesis testing", "Stakeholder management", "Bank reconciliation",
    "SEO", "Talent acquisition", "Typography", "TIG welding", "Quantity surveying",
    "Phlebotomy", "Classroom management", "Contract drafting", "Inventory management", "Crop rotation"
  ];
  assert.equal(examples.length, Object.keys(SKILL_GROUPS).length);
  for (const example of examples) assert.equal(extractKeywords(example).length, 1, example);
});

test("catalog entries recognize themselves and aliases do not conflict", () => {
  const aliases = new Map();
  for (const skill of SKILLS) {
    assert.deepEqual(keywords(skill.label), [skill.label.toLowerCase()], skill.label);
    for (const alias of [skill.label, ...skill.aliases]) {
      const key = tokenize(alias).join(" ");
      assert.ok(!aliases.has(key) || aliases.get(key) === skill.label, `Conflicting alias: ${alias}`);
      aliases.set(key, skill.label);
      assert.deepEqual(keywords(alias), [skill.label.toLowerCase()], alias);
    }
  }
});

test("compares skills beyond the previous top-N limits", () => {
  const text = SKILLS.slice(0, 160).map((skill) => skill.label).join("; ");
  const result = calculateMatch(text, text);
  assert.ok(result.jobKeywordCount > 120);
  assert.equal(result.score, 100);
  assert.equal(result.missing.length, 0);
});

test("reports missing skills, handles empty inputs, and ignores generic prose in scores", () => {
  const result = calculateMatch("Java and HLD", "Java, HLD, LLD");
  assert.deepEqual(result.missing.map((item) => item.keyword), ["lld"]);
  assert.ok(result.score > 0 && result.score < 100);
  assert.deepEqual(calculateMatch("Java HLD", "develop skill principles Java HLD"),
    calculateMatch("Java HLD", "Java HLD"));
  assert.equal(calculateMatch(null, undefined).score, 0);
  assert.equal(calculateMatch("unrecognized prose", "Java").missing.length, 1);
  assert.equal(calculateMatch("Java", "No known skill required").jobKeywordCount, 0);
});

test("recognizes the Java hospitality job's migration requirements and key skills", () => {
  assert.deepEqual(keywords(description), [
    "csv", "data migration", "error handling", "field mapping", "java", "json",
    "opera cloud", "opera pms", "oracle hospitality integration platform", "xml"
  ]);
  for (const skill of keySkills) {
    assert.equal(extractKeywords(skill).length, 1, skill);
  }
  const job = [description, candidateProfile, ...keySkills].join("\n");
  const result = calculateMatch("Java", job);
  assert.equal(result.jobKeywordCount, 31);
  assert.deepEqual(result.matched.map(item => item.keyword), ["java"]);
  for (const skill of ["spring boot", "data migration", "opera pms", "kubernetes", "oracle cloud infrastructure"]) {
    assert.ok(result.missing.some(item => item.keyword === skill), skill);
  }
  assert.ok(result.score < 100);
  assert.equal(calculateMatch(job, job).score, 100);
});

test("hospitality aliases match in either direction without conflating Oracle products", () => {
  for (const [short, long] of [
    ["PMS", "Hotel/Property Management Systems"],
    ["OPERA V5", "Oracle Hospitality OPERA 5"],
    ["OPERA Cloud", "Oracle Hospitality OPERA Cloud"],
    ["OHIP", "Oracle Hospitality Integration Platform"],
    ["OCI", "Oracle Cloud Infrastructure"],
    ["OOP", "Object Oriented Development"]
  ]) {
    assert.equal(calculateMatch(short, long).score, 100, short);
    assert.equal(calculateMatch(long, short).score, 100, long);
  }
  const result = calculateMatch("Oracle Database OCI", "OPERA V5; OPERA Cloud; OHIP");
  assert.equal(result.matched.length, 0);
  assert.equal(result.missing.length, 3);
  assert.deepEqual(keywords("Validate skills, check errors, and reconcile results."), []);
});
