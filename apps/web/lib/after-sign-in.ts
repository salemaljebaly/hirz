/** Only a path of our own: an address in the link must not lead somebody away after signing in. */
export function afterSignIn(next: string | null) {
  if (!next?.startsWith("/")) return "/";
  const url = new URL(next, "http://here.invalid");
  return url.host === "here.invalid" ? `${url.pathname}${url.search}` : "/";
}
/** An invitation waits here while its reader signs up. It never travels in an address the server sees. */
export const invitationKey = "hirz-invitation";
export const continueTo = (next: string | null) =>
  sessionStorage.getItem(invitationKey) ? "/invitation" : afterSignIn(next);
/** Signing in or out and changing organisation load a new page, so nothing of the one before stays in memory. */
export const startAt = (path: string) => location.assign(path);
