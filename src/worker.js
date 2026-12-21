/**
 * Clemens Home Solutions landing pages (Cloudflare Workers + static assets)
 *
 * - Serves the landers in /public (e.g. /fb-gutters/, /ppc-gutters/).
 * - "/" (public/index.html) is the clemensgutters.com home page: same offer, office number.
 * - POST /api/lead receives the form, checks it, and emails the lead to the
 *   verified inbox(es) in LEAD_TO. If email isn't set up yet, it answers 503 so
 *   the page shows the homeowner a "please call us" message instead of
 *   silently losing the lead.
 */
import { EmailMessage } from "cloudflare:email";
import { zipInfo } from "./zipdata.js";

// How each page is named in lead emails. Only the Facebook ad page says FB.
const PAGES = {
  "home-gutters": { label: "Clemens-Gutters", path: "/", lpSender: "ClemensGutters.com Lander", lpSource: "Internet", lpSubsource: "Facebook - Gutters", lpSrsVar: "LP_SRS_HOME" },
  "fb-gutters": { label: "FB-Gutters", path: "/fb-gutters/", lpSender: "Facebook Gutter Leads", lpSource: "Internet", lpSubsource: "Facebook - Gutters", lpSrsVar: "LP_SRS_FB" },
};

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    if (url.pathname === "/api/zip") {
      const zip = (url.searchParams.get("zip") || "").replace(/\D/g, "").slice(0, 5);
      if (zip.length !== 5) return json({ ok: false, error: "bad_zip" }, 400);
      const z = zipInfo(zip);
      return json({ ok: true, zip, in_area: z.inArea, city: z.city, state: z.state });
    }

    if (url.pathname === "/api/lead") {
      if (request.method !== "POST") return json({ ok: false, error: "method_not_allowed" }, 405);
      return handleLead(request, env, url, ctx);
    }

    return env.ASSETS.fetch(request);
  },
};

async function handleLead(request, env, url, ctx) {
  let lead;
  try {
    lead = await request.json();
  } catch {
    return json({ ok: false, error: "bad_json" }, 400);
  }

  // Basic checks (the page validates too; this guards against junk posts)
  const name = clean(lead.full_name, 120);
  const phone = (lead.phone || "").replace(/\D/g, "");
  const email = clean(lead.email, 200);
  const zip = (lead.zip || "").replace(/\D/g, "").slice(0, 5);
  if (!name || phone.length < 10 || zip.length !== 5) {
    return json({ ok: false, error: "missing_fields" }, 422);
  }
  if (lead.company_website) {
    // honeypot field: bots fill it, people never see it
    return json({ ok: true });
  }

  const recipients = (env.LEAD_TO || "").split(",").map((s) => s.trim()).filter(Boolean);
  if (!env.LEADS_EMAIL || !env.LEAD_FROM || recipients.length === 0) {
    console.error("Lead email is not configured yet", { route: lead.landing_route, zip });
    return json({ ok: false, error: "email_not_configured" }, 503);
  }

  const route = clean(lead.landing_route, 40) || "unknown";
  const z = zipInfo(zip);
  const place = z.city ? `${z.city}, ${z.state}${z.county ? ` (${z.county} County)` : ""}` : "City/state not found for this ZIP";
  const areaLine = z.inArea ? "IN SERVICE AREA" : "OUT OF SERVICE AREA";
  const page = PAGES[route] || { label: "Clemens-Gutters", path: "/" };
  const submittedAt = new Date().toLocaleString("en-US", { timeZone: "America/Indiana/Indianapolis" });
  // Answer the homeowner right away; LeadPerfection and the emails finish in the background.
  const deliver = async () => {
    // Send the lead to LeadPerfection (skipped until the login and source IDs are set in Cloudflare)
    const lp = await postToLeadPerfection(env, { lead, name, phone, email, zip, z, route, page });

    const lines = [
      `New ${page.label} lead${z.inArea ? "" : "  ***OUT OF SERVICE AREA***"}`,
      "",
      `Name:   ${name}`,
      `Mobile: ${formatPhone(phone)}`,
      `Email:  ${email || "(not given)"}`,
      `ZIP:    ${zip}, ${place}`,
      `Area:   ${areaLine}`,
      "",
      `Submitted: ${submittedAt} (Eastern)`,
      `Page: ${url.origin}${page.path}`,
      "",
      "Source / campaign",
      `  utm_source:   ${clean(lead.utm_source, 100)}`,
      `  utm_medium:   ${clean(lead.utm_medium, 100)}`,
      `  utm_campaign: ${clean(lead.utm_campaign, 200)}`,
      `  utm_content:  ${clean(lead.utm_content, 200)}`,
      `  utm_term:     ${clean(lead.utm_term, 200)}`,
      `  fbclid:       ${clean(lead.fbclid, 300) ? "yes" : "no"}`,
      `  gclid:        ${clean(lead.gclid, 300) ? "yes" : "no"}`,
      "",
      "LeadPerfection",
      `  Source:      ${page.lpSource || "(not set yet)"}`,
      `  Subsource:   ${page.lpSubsource || "(not set yet)"}`,
      `  Sender:      ${page.lpSender}`,
      `  Product:     Gtr (Gutters)`,
      "",
      `LeadPerfection: ${lp.status}`,
      "",
      `Submission ID: ${clean(lead.submission_id, 80)}`,
      "",
      "Consent shown at submission:",
      clean(lead.consent_text, 1000),
    ];
    const subject = `${z.inArea ? "" : "[OUT OF AREA] "}New ${page.label} lead: ${name}, ${z.city ? `${z.city}, ${z.state} ` : ""}${zip}`;
    const domain = env.LEAD_FROM.split("@")[1] || "localhost";

    // Send to each inbox on its own. The lead counts as delivered if at least one
    // inbox gets it; any inbox that fails (e.g. not verified yet) is logged.
    let delivered = 0;
    for (const to of recipients) {
      const raw = [
        `From: Clemens Leads <${env.LEAD_FROM}>`,
        `To: ${to}`,
        email ? `Reply-To: ${email}` : null,
        `Subject: ${headerSafe(subject)}`,
        `Message-ID: <${crypto.randomUUID()}@${domain}>`,
        `Date: ${new Date().toUTCString()}`,
        "MIME-Version: 1.0",
        "Content-Type: text/plain; charset=utf-8",
        "Content-Transfer-Encoding: 8bit",
        "",
        lines.join("\r\n"),
      ].filter((l) => l !== null).join("\r\n");
      try {
        await env.LEADS_EMAIL.send(new EmailMessage(env.LEAD_FROM, to, raw));
        delivered++;
      } catch (err) {
        console.error("Lead email failed for one inbox", { to, error: String(err) });
      }
    }
    if (delivered === 0) {
      console.error("Lead email failed for every inbox", { route, zip });
      return;
    }
  };
  const job = deliver().catch((err) => console.error("Lead delivery error", String(err)));
  if (ctx && ctx.waitUntil) ctx.waitUntil(job); else await job;

  return json({ ok: true, id: clean(lead.submission_id, 80), in_area: z.inArea, city: z.city, state: z.state });
}

async function postToLeadPerfection(env, args) {
  // Preferred: hand the lead to the Clemens Zapier Zap, which logs in to LeadPerfection
  // (LeadPerfection's API only accepts logins from approved sources like Zapier).
  // Direct posting is the default. Set LP_USE_ZAPIER = "yes" to route through the Zapier Catch Hook instead.
  if (env.LP_ZAP_HOOK && String(env.LP_USE_ZAPIER || "").toLowerCase() === "yes") return postViaZapier(env, args);
  return postDirect(env, args);
}

async function postViaZapier(env, { lead, name, phone, email, zip, z, route, page }) {
  const srs = env[page.lpSrsVar];
  if (!srs) return { ok: false, status: `not sent yet: ${page.lpSrsVar} (source ID) not set` };
  const parts = name.split(/\s+/);
  const payload = {
    firstname: ascii(parts.shift() || name),
    lastname: ascii(parts.join(" ") || "-"),
    phone1: phone.slice(-10),
    email,
    city: ascii(z.city), state: z.state, zip,
    in_service_area: z.inArea ? "yes" : "no",
    productid: "Gtr",
    proddescr: "Gutters",
    srs_id: String(srs),
    sender: page.lpSender,
    LogNumber: clean(lead.submission_id, 60),
    page: page.path,
    notes: ascii([
      `${page.lpSender}.`,
      z.inArea ? "In service area." : "OUT OF SERVICE AREA.",
      `Page: ${page.path}`,
      lead.utm_campaign ? `Campaign: ${clean(lead.utm_campaign, 120)}` : "",
      lead.utm_content ? `Ad: ${clean(lead.utm_content, 120)}` : "",
      "Requested a free estimate (exact price) on new gutters.",
    ].filter(Boolean).join(" ")),
  };
  // The Zap's addlead step sends a raw "a=1&b=2" string, so keep & and = out of every value.
  for (const k of Object.keys(payload)) payload[k] = String(payload[k] ?? "").replace(/&/g, " and ").replace(/=/g, "-");
  // Ready-made LeadPerfection "addlead" body, so the Zap's Data box is a single field: {{lp_data}}
  payload.lp_data = new URLSearchParams({
    firstname: payload.firstname, lastname: payload.lastname, address1: "",
    city: payload.city, state: payload.state, zip: payload.zip,
    phone1: payload.phone1, phone2type: "0", phone3type: "0", email: payload.email,
    productid: payload.productid, proddescr: payload.proddescr, LogNumber: payload.LogNumber,
    sender: payload.sender, srs_id: payload.srs_id, waiver: "0",
    notes: payload.notes, Comments: payload.notes,
  }).toString();
  try {
    const res = await fetchWithTimeout(env.LP_ZAP_HOOK, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const text = readable(await res.text()).slice(0, 200);
    console.log("Zapier hook", { route, status: res.status, body: text });
    if (!res.ok) return { ok: false, status: `FAILED to reach Zapier (HTTP ${res.status}): ${text}. Enter this lead by hand.` };
    return { ok: true, status: `handed to Zapier for LeadPerfection (source: ${page.lpSender}, srs_id ${srs}). Check Zapier's Zap history if it doesn't appear.` };
  } catch (err) {
    console.error("Zapier hook error", String(err));
    return { ok: false, status: "FAILED (no response from Zapier). Enter this lead by hand." };
  }
}

async function postDirect(env, { lead, name, phone, email, zip, z, route, page }) {
  // LeadPerfection's "Standard LP Post" (lppost .../addlead) needs no login: the client ID in the address is the credential.
  const srs = env[page.lpSrsVar];
  if (!env.LP_CLIENTID) return { ok: false, status: "not connected (LP_CLIENTID not set)" };
  if (!srs) return { ok: false, status: `not sent yet: ${page.lpSrsVar} (source ID) not set` };
  try {
    const parts = name.split(/\s+/);
    const first = parts.shift() || name;
    const last = parts.join(" ") || "-";
    const notes = ascii([
      `${page.lpSender}.`,
      z.inArea ? "In service area." : "OUT OF SERVICE AREA.",
      `Page: ${page.path}`,
      lead.utm_campaign ? `Campaign: ${clean(lead.utm_campaign, 120)}` : "",
      lead.utm_content ? `Ad: ${clean(lead.utm_content, 120)}` : "",
      "Requested a free estimate (exact price) on new gutters.",
    ].filter(Boolean).join(" "));
    const body = new URLSearchParams({
      firstname: ascii(first), lastname: ascii(last),
      address1: "", address2: "",
      city: ascii(z.city), state: z.state, zip,
      phone1: phone.slice(-10), phone2type: "0", phone3type: "0",
      email,
      productid: "Gtr", proddescr: "Gutters",
      LogNumber: clean(lead.submission_id, 60),
      sender: page.lpSender,
      srs_id: String(srs),
      waiver: "0",
      notes, Comments: notes,
    }).toString();
    const res = await fetchWithTimeout(`https://lppost.leadperfection.com/${env.LP_CLIENTID}/addlead`, {
      method: "POST",
      redirect: "manual",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json", "User-Agent": "ClemensLanders/1.0" },
      body,
    });
    const raw = await res.text();
    let j = null; try { j = JSON.parse(raw); } catch {}
    const text = (j ? `${j.status || ""} ${j.message || ""} ${j.error || ""}` : readable(raw)).trim().slice(0, 300);
    console.log("LeadPerfection addlead", { route, status: res.status, body: text });
    const added = j ? String(j.status).toUpperCase() === "OK" : /lead added/i.test(raw);
    if (!res.ok || !added) return { ok: false, status: `FAILED (HTTP ${res.status}): ${text || "no message"}. Enter this lead by hand.` };
    return { ok: true, status: `added (source: ${page.lpSender}, srs_id ${srs}). LeadPerfection says: ${ascii(j?.message || text)}` };
  } catch (err) {
    console.error("LeadPerfection error", String(err));
    return { ok: false, status: "FAILED (no response from LeadPerfection). Enter this lead by hand." };
  }
}

// Turn an HTML or JSON reply into short readable text
function readable(raw) {
  return ascii(String(raw || "").replace(/<(script|style|head)[\s\S]*?<\/\1>/gi, " ").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/&[a-z]+;/gi, " "));
}

async function fetchWithTimeout(url, opts, ms = 8000) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), ms);
  try { return await fetch(url, { ...opts, signal: ctl.signal }); } finally { clearTimeout(t); }
}

// LeadPerfection wants plain text: straighten quotes/dashes, drop other special characters
function ascii(v) {
  return String(v ?? "")
    .replace(/[\u2018\u2019\u201A\u201B\u2032]/g, "'")
    .replace(/[\u201C\u201D\u201E\u201F\u2033]/g, '"')
    .replace(/[\u2013\u2014\u2212]/g, "-")
    .replace(/\u2026/g, "...")
    .replace(/[\u00A0\u2007\u202F]/g, " ")
    .replace(/[^\x20-\x7E]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function clean(v, max) {
  return String(v ?? "").replace(/[\r\n]+/g, " ").trim().slice(0, max);
}
function headerSafe(v) {
  return v.replace(/[^\x20-\x7E]/g, "");
}
function formatPhone(d) {
  const t = d.slice(-10);
  return `(${t.slice(0, 3)}) ${t.slice(3, 6)}-${t.slice(6)}`;
}
function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });
}
