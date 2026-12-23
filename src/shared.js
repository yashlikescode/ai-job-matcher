import { SKILLS } from "./skills.js";

// Preserve skill names instead of stemming (e.g. Kubernetes, nursing, and Java).
// Hyphens, slashes, and whitespace separate phrase words; dots, +, and # can
// belong to technology names. Whole tokens prevent Java matching JavaScript.
function textTokens(text) {
  return String(text ?? "").normalize("NFKC")
    // Job descriptions sometimes insert a space in ". NET" or "ASP. NET".
    .replace(/\.\s+(?=net\b)/gi, ".")
    .match(/(?:\.[a-z][a-z0-9]*|[a-z0-9]+)(?:[.][a-z0-9]+)*(?:\+\+?|#)?/gi) ?? [];
}

export function tokenize(text) {
  return textTokens(text).map((token) => token.toLowerCase());
}

const skillTrie = { children: new Map(), matches: [] };
for (const skill of SKILLS) {
  for (const alias of new Set([skill.label, ...skill.aliases])) {
    let node = skillTrie;
    for (const token of tokenize(alias)) {
      if (!node.children.has(token)) {
        node.children.set(token, { children: new Map(), matches: [] });
      }
      node = node.children.get(token);
    }
    // Single-letter languages and Go are otherwise common prose words.
    const exactCase = ["C", "R", "Go"].includes(alias) ? alias : null;
    node.matches.push({ skill, exactCase });
  }
}

export function extractKeywords(text, limit = Infinity) {
  const tokens = textTokens(text);
  const normalized = tokens.map((token) => token.toLowerCase());
  const frequencies = new Map();

  for (let start = 0; start < tokens.length; start++) {
    let node = skillTrie;
    let bestMatch;
    for (let end = start; end < tokens.length; end++) {
      node = node.children.get(normalized[end]);
      if (!node) break;
      const entry = node.matches.find(({ exactCase }) => !exactCase || tokens[start] === exactCase);
      if (entry) bestMatch = { skill: entry.skill, end };
    }
    if (!bestMatch) continue;

    // Prefer the longest phrase: "Spring Boot" is one skill, not two.
    const { skill, end } = bestMatch;
    const keyword = skill.label.toLowerCase();
    const existing = frequencies.get(keyword);
    if (existing) existing.frequency++;
    else frequencies.set(keyword, { keyword, label: skill.label, frequency: 1 });
    start = end;
  }

  return [...frequencies.values()]
    .sort((a, b) => b.frequency - a.frequency || a.keyword.localeCompare(b.keyword))
    .slice(0, limit);
}

export function calculateMatch(resumeText, jobText) {
  // No top-N cutoff: a rarer skill must still participate in the comparison.
  const resumeKeywords = extractKeywords(resumeText);
  const jobKeywords = extractKeywords(jobText);
  const resumeSet = new Set(resumeKeywords.map((item) => item.keyword));
  const matched = [];
  const missing = [];
  let matchedWeight = 0;
  let jobWeight = 0;

  for (const jobItem of jobKeywords) {
    const weight = 1 + Math.log2(jobItem.frequency + 1);
    jobWeight += weight;
    if (resumeSet.has(jobItem.keyword)) {
      matchedWeight += weight;
      matched.push(jobItem);
    } else {
      missing.push(jobItem);
    }
  }

  const coverage = jobWeight ? matchedWeight / jobWeight : 0;
  const resumeCoverage = resumeKeywords.length && jobKeywords.length
    ? matched.length / Math.min(resumeKeywords.length, jobKeywords.length)
    : 0;
  const score = Math.round(Math.min(100, Math.max(0, coverage * 82 + resumeCoverage * 18)));

  return {
    score,
    matched,
    missing,
    resumeKeywordCount: resumeKeywords.length,
    jobKeywordCount: jobKeywords.length
  };
}
