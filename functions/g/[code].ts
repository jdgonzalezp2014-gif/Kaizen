/**
 * The short guest link texted to Vrbo guests (owner, 2026-11-29): /g/<code> → the stay's full portal link on the same
 * host. A code we did not make goes to the portal's front page, which says nothing about any stay.
 */
import type { Env } from '../_lib/db.ts';
import { fromShort, signGuest } from '../_lib/guest-link.ts';

export const onRequestGet: PagesFunction<Env> = async ({ request, env, params }) => {
  const url = new URL(request.url);
  const id = await fromShort(env.ENCRYPTION_KEY, String(params.code ?? '')).catch(() => null);
  const to = id ? `/guest/${id}.${await signGuest(env.ENCRYPTION_KEY, id)}` : '/';
  return Response.redirect(`${url.origin}${to}`, 302);
};
