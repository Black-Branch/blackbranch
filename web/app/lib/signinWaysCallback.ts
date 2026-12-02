// The sign-in callback's hand-off for an "add a way to sign in" leg (signinWays.ts addCallback).
// SERVER ONLY. Returns null when this callback is not one of an add's legs: the cookie is missing,
// fails its seal, or names another state — then the ordinary sign-in goes on untouched.
import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { auth } from "@/auth";
import { authOrigin } from "@/app/lib/authOrigin";
import { openState, sealState, stateSecrets, hostCookie } from "@/app/lib/signedStateCookie";
import { addCallback, addReturnPath, isAddState, ADD_COOKIE, ADD_PURPOSE, ADD_MAX_AGE_S } from "@/app/lib/signinWays";
import { callbackDeps, type TokenHalf } from "@/app/lib/signinWaysServer";

export async function finishAddLeg(stateParam: string | null, code: string | null, error: string | null, tokens: TokenHalf): Promise<Response | null> {
  if (!stateParam) return null;
  const jar = await cookies();
  const c = hostCookie(ADD_COOKIE, ADD_MAX_AGE_S);
  const st = openState(ADD_PURPOSE, jar.get(c.name)?.value, stateSecrets(), ADD_MAX_AGE_S * 1000);
  if (!isAddState(st) || st.state !== stateParam) return null;
  // One use: the cookie goes before anything else happens (a next leg seals a new one).
  jar.set(c.name, "", { ...c.options, maxAge: 0 });
  const session = await auth().catch(() => null);
  const current = session?.user?.id ? { matrixId: session.user.id, sessionId: (session as { sessionId?: string }).sessionId ?? null } : null;
  let out;
  try {
    out = await addCallback(await callbackDeps(tokens), st, { code, error }, current);
  } catch {
    out = { redirect: addReturnPath("unavailable", st.providerId), next: null };
  }
  if (out.next) jar.set(c.name, sealState(ADD_PURPOSE, out.next, stateSecrets()), c.options);
  return NextResponse.redirect(new URL(out.redirect, out.redirect.startsWith("/") ? authOrigin() : undefined));
}
