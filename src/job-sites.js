const configuredHosts = [
  "linkedin.com", "indeed.com", "glassdoor.com", "naukri.com", "monster.com",
  "ziprecruiter.com", "wellfound.com", "workday.com", "myworkdayjobs.com",
  "greenhouse.io", "lever.co", "smartrecruiters.com", "jobsearch.alstom.com"
];

export function isOracleCandidateSite({ hostname, pathname }) {
  return /(^|\.)oraclecloud\.com$/i.test(hostname) && /^\/hcmUI\/CandidateExperience\//i.test(pathname);
}

export function isSupportedJobSite(url) {
  return /career/i.test(url.href) || isOracleCandidateSite(url) || configuredHosts.some(host =>
    url.hostname === host || url.hostname.endsWith("." + host)
  );
}
