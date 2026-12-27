// Older installations stored a single resume without an ID.
export function savedResumes({ resumes, resume }) {
  return resumes ?? (resume?.text ? [{ ...resume, id: "legacy" }] : []);
}

export function enabledResumes(saved) {
  return savedResumes(saved).filter(item => item.enabled !== false);
}

export function editResume(items, id, changes) {
  const current = items.find(item => item.id === id);
  if (!current) throw new Error("This resume has been removed.");
  const updated = { ...current, sourceName: current.sourceName ?? current.fileName, ...changes };
  if (changes.fileName !== undefined) {
    updated.fileName = changes.fileName.trim();
    if (!updated.fileName) throw new Error("Enter a resume name.");
    if (items.some(item => item.id !== id && item.fileName === updated.fileName)) {
      throw new Error("Choose a different name. That name is already in use.");
    }
  }
  return items.map(item => item.id === id ? updated : item);
}
