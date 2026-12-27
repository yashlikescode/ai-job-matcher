import assert from "node:assert/strict";
import test from "node:test";
import { editResume, enabledResumes, savedResumes } from "../src/resumes.js";

test("rename and replace retain identity and disabled state for a legacy resume", () => {
  const original = { resume: { fileName: "java.txt", text: "Java" } };
  let resumes = savedResumes(original);
  resumes = editResume(resumes, "legacy", { fileName: "  Backend  " });
  assert.equal(resumes[0].sourceName, "java.txt");
  resumes = editResume(resumes, "legacy", { enabled: false });
  resumes = editResume(resumes, "legacy", { sourceName: "python.txt", text: "Python", uploadedAt: 5 });
  assert.deepEqual(enabledResumes({ resumes }), []);
  resumes = editResume(resumes, "legacy", { enabled: true });
  assert.deepEqual(enabledResumes({ resumes }), [{
    id: "legacy", fileName: "Backend", sourceName: "python.txt", text: "Python", uploadedAt: 5, enabled: true
  }]);
});

test("edits reject empty or duplicate names and stale replacements", () => {
  const items = [{ id: "a", fileName: "Java" }, { id: "b", fileName: "Python" }];
  assert.throws(() => editResume(items, "a", { fileName: " " }));
  assert.throws(() => editResume(items, "a", { fileName: "Python" }));
  assert.throws(() => editResume(items, "old", { text: "Other" }));
  assert.equal(editResume(items, "b", { enabled: false })[0], items[0]);
});
