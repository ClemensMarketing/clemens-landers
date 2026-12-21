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
  "home-gutters": { label: "Clemens-Gutters", path: "/" },
  "fb-gutters": { label: "FB-Gutters", path: "/fb-gutters/" },
};

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === "/api/zip") {
      const zip = (url.searchParams.get("zip") || "").replace(/\D/g, "").slice(0, 5);
      if (zip.length !== 5) return json({ ok: false, error: "bad_zip" }, 400);
      const z = zipInfo(zip);
      return json({ ok: true, zip, in_area: z.inArea, city: z.city, state: z.state });
    }

    if (url.pathname === "/api/lead") {
      if (request.method !== "POST") return json({ ok: false, error: "method_not_allowed" }, 405);
      return handleLead(request, env, url);
    }

    return env.ASSETS.fetch(request);
  },
};

async function handleLead(request, env, url) {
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
    `  Source:      ${clean(lead.lp_source, 100)}`,
    `  Subpromoter: ${clean(lead.lp_subpromoter, 100)}`,
    `  Product:     ${clean(lead.service, 100)}`,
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
    return json({ ok: false, error: "send_failed" }, 502);
  }

  return json({ ok: true, id: clean(lead.submission_id, 80), in_area: z.inArea, city: z.city, state: z.state });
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
