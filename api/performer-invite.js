import crypto from "node:crypto";
import { validateAdminRequest } from "./_admin-auth.js";
import { getSupabaseConfig } from "./_supabase.js";
import { checkInvite, inviteExpiry, supabaseFetch } from "../lib/performer-invites.js";

const SETUP_MESSAGE = "Performer invite tables are not set up yet. Run supabase/migrations/20261119_performer_invites.sql in the Supabase SQL editor, then reload the API schema.";

const respond = (res, status, payload) => {
  res.status(status).setHeader("Content-Type", "application/json");
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Robots-Tag", "noindex, nofollow");
  res.end(JSON.stringify(payload));
};

const tablesMissing = (status, detail) => {
  const text = String(detail || "");
  return status === 404 || /PGRST205|42P01|does not exist|schema cache/i.test(text);
};

const permissionDenied = (status, detail) => {
  const text = String(detail || "");
  return status === 401 || status === 403 || /row-level security|permission denied|JWT/i.test(text);
};

const failForStorage = (res, result) => {
  if (tablesMissing(result.status, result.detail)) {
    return respond(res, 503, { error: SETUP_MESSAGE });
  }
  if (permissionDenied(result.status, result.detail)) {
    return respond(res, 503, { error: "Performer invites need the Supabase service role key. Row level security blocks the public key." });
  }
  return respond(res, 500, { error: "Could not reach invite storage." });
};

const summarize = (rows) => (Array.isArray(rows) ? rows : []).map((row) => {
  const { performer_invite_events: events, ...invite } = row;
  const firstOpened = events?.find((event) => event.id === row.id)?.opened_at;
  return { ...invite, expires_at: firstOpened ? new Date(inviteExpiry(firstOpened)).toISOString() : null };
});

const openInvite = async (res, token) => {
  const cfg = getSupabaseConfig();
  if (cfg.error) return respond(res, 503, { available: false, error: cfg.error });

  const result = await checkInvite(cfg, token, { activate: true });
  if (result.error) return failForStorage(res, result.error);
  return respond(res, 200, result);
};

const listInvites = async (res) => {
  const cfg = getSupabaseConfig();
  if (cfg.error) return respond(res, 503, { error: cfg.error });
  const result = await supabaseFetch(
    cfg,
    "performer_invites?select=id,token,label,notes,blocked,created_at,performer_invite_events(id,opened_at)&performer_invite_events.order=opened_at.desc&performer_invite_events.limit=1&order=created_at.desc"
  );
  if (!result.ok) return failForStorage(res, result);
  return respond(res, 200, { ok: true, invites: summarize(result.data) });
};

const createInvite = async (res, body) => {
  const label = String(body.label || "").trim().slice(0, 120);
  const notes = String(body.notes || "").trim().slice(0, 2000);
  if (!label) return respond(res, 400, { error: "A name or label is required." });
  const cfg = getSupabaseConfig();
  if (cfg.error) return respond(res, 503, { error: cfg.error });
  const token = crypto.randomBytes(24).toString("base64url");
  const result = await supabaseFetch(cfg, "performer_invites", {
    method: "POST",
    body: { token, label, notes }
  });
  if (!result.ok) return failForStorage(res, result);
  const created = Array.isArray(result.data) ? result.data[0] : null;
  return respond(res, 200, {
    ok: true,
    invite: created ? { ...created, expires_at: null } : { token, label, notes, blocked: false, expires_at: null }
  });
};

const setBlocked = async (res, body) => {
  const id = String(body.id || "");
  if (!/^[0-9a-f-]{36}$/i.test(id)) return respond(res, 400, { error: "Invalid invite." });
  const cfg = getSupabaseConfig();
  if (cfg.error) return respond(res, 503, { error: cfg.error });
  const result = await supabaseFetch(cfg, `performer_invites?id=eq.${encodeURIComponent(id)}`, {
    method: "PATCH",
    body: { blocked: body.blocked === true, updated_at: new Date().toISOString() }
  });
  if (!result.ok) return failForStorage(res, result);
  return respond(res, 200, { ok: true });
};

export default async function handler(req, res) {
  try {
    if (req.method === "OPTIONS") {
      res.setHeader("Allow", "GET, POST, OPTIONS");
      return res.status(204).end();
    }

    if (req.method === "GET") {
      const auth = validateAdminRequest(req);
      if (!auth.ok) return respond(res, auth.status, { error: auth.error });
      return listInvites(res);
    }

    if (req.method !== "POST") {
      res.setHeader("Allow", "GET, POST, OPTIONS");
      return respond(res, 405, { error: "Method not allowed" });
    }

    const body = req.body || {};
    if (body.action) {
      const auth = validateAdminRequest(req);
      if (!auth.ok) return respond(res, auth.status, { error: auth.error });
      if (body.action === "create") return createInvite(res, body);
      if (body.action === "set-blocked") return setBlocked(res, body);
      return respond(res, 400, { error: "Unknown action." });
    }

    return await openInvite(res, body.invite || body.token);
  } catch (error) {
    return respond(res, 500, { error: "Unexpected server error" });
  }
}
