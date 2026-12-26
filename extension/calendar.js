// Loaded only by the extension service worker.
async function calendarToken(interactive) {
  try {
    const result = await chrome.identity.getAuthToken({ interactive });
    return typeof result === "string" ? result : result?.token;
  } catch {
    return null;
  }
}

async function calendarRequest(operation, args = {}) {
  const invalid = { ok: false, error: "Invalid Calendar operation." };
  const success = value => ({ ok: true, value });
  const expired = { ok: false, kind: "token-expired", error: "Reconnect Google Calendar." };
  if (!["connect", "status", "disconnect", "list", "events", "create", "update"].includes(operation)) return invalid;
  const token = await calendarToken(operation === "connect");
  if (operation === "status") return success(Boolean(token));
  if (operation === "disconnect") {
    if (token) {
      await chrome.identity.removeCachedAuthToken({ token });
      const revoked = await fetch("https://oauth2.googleapis.com/revoke", {
        method: "POST", body: new URLSearchParams({ token }), redirect: "error",
      });
      if (!revoked.ok) return { ok: false, error: "Unable to revoke Google access." };
    }
    return success(true);
  }
  if (!token) return operation === "connect"
    ? { ok: false, kind: "consent-declined", error: "Google authorization did not complete." }
    : expired;

  const root = "https://www.googleapis.com/calendar/v3/";
  const headers = { Authorization: "Bearer " + token };
  const init = { headers, redirect: "error" };
  const validId = id => typeof id === "string" && id.length > 0 && id.length <= 1024 && !/^\.+$/.test(id);
  let url;
  if (operation === "connect") {
    url = "https://www.googleapis.com/oauth2/v2/userinfo?fields=email,name";
  } else if (operation === "list") {
    url = root + "users/me/calendarList?fields=items(id,summary,primary,selected)";
  } else {
    if (!validId(args.calendarId)) return invalid;
    url = root + "calendars/" + encodeURIComponent(args.calendarId) + "/events";
    if (operation === "events") {
      const { timeMin, timeMax } = args;
      if (!(Date.parse(timeMin) < Date.parse(timeMax))) return invalid;
      url += "?" + new URLSearchParams({
        timeMin, timeMax, singleEvents: "true", orderBy: "startTime", maxResults: "50",
        fields: "items(id,summary,start,end,location)",
      });
    } else {
      const body = {};
      const input = args.body;
      if (typeof input?.summary === "string") body.summary = input.summary;
      for (const key of ["start", "end"]) {
        const dateTime = input?.[key]?.dateTime;
        if (typeof dateTime === "string" && Number.isFinite(Date.parse(dateTime))) body[key] = { dateTime };
      }
      if (!Object.keys(body).length) return invalid;
      if (operation === "update") {
        if (!validId(args.eventId)) return invalid;
        url += "/" + encodeURIComponent(args.eventId);
        init.method = "PATCH";
      } else {
        if (!body.start || !body.end) return invalid;
        init.method = "POST";
        body.description = "Synced from Zhuoton — a deep-focus block for this task.";
      }
      url += "?fields=id";
      headers["Content-Type"] = "application/json";
      init.body = JSON.stringify(body);
    }
  }
  try {
    const response = await fetch(url, init);
    if (response.status === 401) {
      await chrome.identity.removeCachedAuthToken({ token });
      return expired;
    }
    if (response.status === 403) return { ok: false, kind: "forbidden", error: "Check Calendar permissions and reconnect Google." };
    if (!response.ok) throw new Error();
    const data = await response.json();
    if (operation === "connect") return success({ email: data.email, name: data.name });
    if (operation === "list" || operation === "events") return success(data.items ?? []);
    return success({ id: data.id });
  } catch {
    return { ok: false, kind: "network", error: "Google Calendar request failed." };
  }
}
