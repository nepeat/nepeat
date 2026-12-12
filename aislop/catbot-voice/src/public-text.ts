// Reject the whole field before formatting or chunking could split a credential.
export function mayContainCredential(text: string) {
  return /(?:password|passphrase|passwd|private[ _-]?key|api[ _-]?key|client[ _-]?secret|access[ _-]?token|bot[ _-]?token|refresh[ _-]?token|recovery (?:code|phrase)|one[- ]time (?:password|code))/i.test(text) ||
    /\b(?:bearer|authorization:\s*basic)\s+[\w+/=.-]{6,}|\b(?:token|secret|credential)\s*(?:is\b|[:=])/i.test(text) ||
    /\b(?:sk-[\w-]{8,}|gh[pousr]_[\w]{12,}|github_pat_[\w]{12,}|xox[baprs]-[\w-]{10,}|AKIA[A-Z0-9]{16})\b/i.test(text) ||
    /:\/\/[^\s/@]+:[^\s/@]+@|\b(?:eyJ[\w-]+|[\w-]{23,})\.[\w-]{6,}\.[\w-]{15,}\b/.test(text);
}

export function publicProjectName(title: string) {
  // Never derive a public name from a prompt, file path or mutable roster title.
  return title.length <= 64 && /^[A-Za-z]{1,18}(?:[ -][A-Za-z]{1,18}){0,5}$/.test(title) &&
    !mayContainCredential(title) ? title : '';
}
