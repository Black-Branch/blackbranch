// Start the connect flow for a platform (the same POST Linked accounts' "Link …" makes): the site
// asks for the authorization URL and the browser goes there. For a link made by signing in, this
// is the posting step — the platform's consent screen asks for the chat permissions.
import { postJsonOrThrow } from "./http.ts";

export async function startPlatformConnect(platform: string): Promise<void> {
  const { authorizationUrl } = await postJsonOrThrow<{ authorizationUrl: string }>(`/api/auth/link/${platform}/initiate`);
  window.location.href = authorizationUrl;
}
