# Clemens Home Solutions landing pages

Paid-ad landing pages (starting with FB Gutters), hosted on Cloudflare and updated through this repo.
Every change pushed to `main` goes live automatically in about a minute.

## Pages

| Path | Page | Ads |
|---|---|---|
| `/fb-gutters/` | Gutters, Facebook version (tracking number 765-358-7027) | Facebook / Instagram |
| `/` | clemensgutters.com home page: same offer, main office number (765-741-8214), not credited to Facebook | Trucks, signs, word of mouth |

## Editing the page

`public/index.html` is a copy of `public/fb-gutters/index.html`. Edit the FB page, then copy it over the home page so they stay identical (the page picks its phone number and tracking from its address).

## Service area

`data/service-zips.txt` lists every ZIP code Clemens serves (257 ZIPs, Indiana and Ohio).
When a homeowner types a ZIP outside that list, the form tells them we don't currently service
that area (they can still send the request). Lead emails show the ZIP's city, state and county,
and say IN or OUT OF SERVICE AREA; out-of-area emails start with [OUT OF AREA].
Out-of-area submissions are sent to Meta as `OutOfAreaLead`, not `Lead`, so ads optimize for real leads.

To change the area, edit `data/service-zips.txt` and ask Claude to rebuild `src/zipdata.js`.

## LeadPerfection

Each lead is also posted to LeadPerfection: log in at `u6tya.leadperfection.com/api/token`, then post to `lppost.leadperfection.com/U6tya/addlead` (product `Gtr`). The login lives only in Cloudflare Secrets: `LP_USERNAME`, `LP_PASSWORD`, `LP_APPKEY`.
Sender and source: **Facebook Gutter Leads** (/fb-gutters/) or **ClemensGutters.com Lander** (home page).
Source IDs are `LP_SRS_FB` and `LP_SRS_HOME` in `wrangler.toml`; until they are set, leads are emailed only.
Every lead email has a `LeadPerfection:` line saying whether it was sent; if it says FAILED, enter the lead by hand.

## How leads work

1. The homeowner submits the form.
2. `src/worker.js` checks it and emails it to the inbox(es) in `LEAD_TO` (`wrangler.toml`).
3. The page shows the thank-you message and sends a "Lead" event to Meta (if the Pixel ID is set).

If email isn't set up yet, the form tells the homeowner to call instead, so no lead is silently lost.

## Still to set before launch

- [x] `LEAD_TO` (estimate@ and david.evans@clemenshomesolutions.com), `LEAD_FROM` (leads@clemensgutters.com) and the `send_email` block
- [ ] Email Routing enabled on the sending domain, and each lead inbox verified
- [x] Meta Pixel ID (1021476425375690) set in `window.CLEMENS_PIXEL_ID` near the top of the page
- [x] Custom domain: clemensgutters.com (and www) via `routes` in wrangler.toml
- [ ] GreenSky approval of the "$2 a day" offer and financing disclosure
- [ ] Remove `noindex` only if the pages should appear in search (not needed for ads)

## Folder layout

- `public/` – the pages and photos visitors load
- `src/worker.js` – the form handler
- `wrangler.toml` – Cloudflare settings
