// What the sign-in page asks the account server to show first: its register screen when the person
// pressed "Create account" (OIDC `prompt=create`, which MAS 1.26 answers with /register and then
// continues the same authorization), else nothing — its sign-in screen.
// Only the literal `true` counts: anything else in the request body is a plain sign-in.
export function signInPrompt(body: unknown): "create" | null {
  return body !== null && typeof body === "object" && (body as { create?: unknown }).create === true ? "create" : null;
}
