export const TOKEN_PATTERN = /^[A-Za-z0-9_-]{20,128}$/;
const INVITE_TTL_MS = 60 * 60 * 1000;

export const supabaseFetch = async (cfg, path, options = {}) => {
  const response = await fetch(`${cfg.supabaseUrl}/rest/v1/${path}`, {
    method: options.method || "GET",
    headers: {
      apikey: cfg.supabaseKey,
      Authorization: `Bearer ${cfg.supabaseKey}`,
      "Content-Type": "application/json",
      Accept: "application/json",
      Prefer: options.prefer || "return=representation",
      "Content-Profile": "public",
      "Accept-Profile": "public"
    },
    body: options.body ? JSON.stringify(options.body) : undefined
  });
  const detail = await response.text();
  let data = null;
  if (detail) {
    try {
      data = JSON.parse(detail);
    } catch {
      data = null;
    }
  }
  return { ok: response.ok, status: response.status, detail, data };
};

export const inviteExpiry = (firstOpened) => Date.parse(firstOpened) + INVITE_TTL_MS;

export const checkInvite = async (cfg, token, { activate = false } = {}) => {
  if (typeof token !== "string" || !TOKEN_PATTERN.test(token)) return { available: false };

  const result = await supabaseFetch(
    cfg,
    `performer_invites?select=id,blocked,performer_invite_events(id,opened_at)&token=eq.${encodeURIComponent(token)}&performer_invite_events.order=opened_at.desc&performer_invite_events.limit=1&limit=1`
  );
  if (!result.ok) return { error: result };
  const invite = result.data?.[0];
  if (!invite || invite.blocked) return { available: false };

  const firstOpened = invite.performer_invite_events?.find((event) => event.id === invite.id)?.opened_at;
  if (firstOpened) {
    const remainingMs = inviteExpiry(firstOpened) - Date.now();
    return remainingMs > 0 ? { available: true, remainingMs } : { available: false };
  }
  if (!activate) return { available: false };

  // Reusing the invite ID as the event ID makes concurrent first opens share one timestamp.
  const opened = await supabaseFetch(cfg, "performer_invite_events?on_conflict=id", {
    method: "POST",
    prefer: "resolution=ignore-duplicates,return=minimal",
    body: { id: invite.id, invite_id: invite.id, token }
  });
  if (!opened.ok) return { error: opened };
  return checkInvite(cfg, token);
};
