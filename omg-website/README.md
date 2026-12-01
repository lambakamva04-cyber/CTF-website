# OMG – Oh! My Glam

Single-page site for OMG – Oh! My Glam (makeup and hair). The prices, the fine
print and the contact details come from OMG's price-list poster. The prices
are not tied to a year, so the site never says one.

Two hair services have been renamed since the poster was printed, at the
same prices: "Installation" is now **Basic Installation** (R400) and "Styling
Long Weave" is now **Curling Long Weave** (R450). The poster is no longer
offered as a download for that reason.

The **Bridal** section is not on the poster. Its prices come from OMG's bridal
price list: the Bridal Package (R4500), the two makeup-and-leave options
(R1800 and R2900), bridal natural hairstyles (R850), the optional trial (R750)
and bridesmaid full glam (R850 with strip lashes, R950 with cut crease). Return
transport and accommodation to the bride's location are excluded.

The site is static pages plus a small Cloudflare Worker (`src/`) with a D1
database. The Worker runs the **booking calendar**, the **reviews** and the
**admin page** at `/admin/`. The full API is in [API.md](API.md).

## How booking works

1. A client picks a service, a day and a free start time on the calendar.
   Every "Book" button on the price lists opens the calendar with that
   service already chosen.
2. They enter their **Name and Surname** and **Contact Number** and tap
   "Request this time". The request is saved as *pending* and they get a
   button that opens WhatsApp with this message ready to send:

   ```
   Name and Surname: Thandi Mokoena
   Contact Number: 082 123 4567
   Service: Full Glam (R850)
   Date and Time: Saturday 12 December 2026 at 09:00
   Ref: OMG-7K2P
   ```

3. OMG confirms it on the admin page with one tap, or declines it.

A request holds its time from the moment it is sent: the calendar shows it as
taken and nobody else can book over it, so two clients can never ask for the
same time. It stays taken until OMG confirms it (it becomes a booking) or
declines it (the time is free again at once). The check and the save are one
database step, so two clients tapping Book on the same time at the same moment
can't both get it. The limits on requests (5 an hour from one address, 300 a
day in all) keep anyone from filling the calendar with fake ones, and declining
a fake request frees its time. Once OMG links her phone's calendar (below), the times that are busy
in it are blocked too, so nobody can book a time she has already given away.
The calendar shows only busy time ranges: never names, numbers, services or
notes. If saving fails, the page still offers the WhatsApp
message, so a booking is never lost.

How the calendar behaves for the client:

- Every service row on the price lists is one tap target for its Book link,
  not just the word "Book".
- The free times come in two groups, Morning and Afternoon.
- The next month is fetched in the background while a month is shown, so the
  next-month button answers at once.
- A picked day or time answers with one short pulse, and each step (the times,
  the details form, the WhatsApp button) is uncovered from the top down as it
  appears. Both only follow a tap; visitors who ask their phone for reduced
  motion get neither.
- From the keyboard, picking a day moves on to the first free time, and
  picking a time moves on to the name field.
- The name and number are checked as soon as the client leaves each field
  (not only on Request), and the note clears the moment the field is right.
  The button can't be pressed twice while the request is on its way.
- If someone else took the time in the meantime, the page says so above the
  times ("Sorry, that time has just been booked. Please pick another.") and
  shows that time as taken.

## The admin page

Open `/admin/` and sign in with the admin password. It is made for a phone.

**Setting or resetting the password.** The password is set on the admin page
itself, with a one-time setup code:

1. Whoever runs the site makes a code: `npm run admin:setup-code` (or Claude
   puts one in the database). It is valid for 24 hours and works once.
2. On `/admin/`, tap **Have a setup code?** (it opens by itself while no
   password is set), enter the code and the new password twice.
3. That browser is signed in; every other device is signed out.

Only a PBKDF2 hash of the password is stored. Until a password is set this
way, the `ADMIN_PASSWORD` secret (if any) is used instead.

- **Requests**: pending requests, soonest first, with Call and WhatsApp
  buttons. **Confirm** blocks the time on the calendar; **Decline** removes
  the request. If a time clashes with something already booked, the page says
  so and offers "Confirm anyway". Above them, **Ask for a review** lists the
  website bookings from the last 7 days whose appointment is over and whose
  client hasn't been asked yet. One tap opens WhatsApp with a message asking
  for a Google review, with the link `ohmyglam.online/review`; the page then
  marks that client as asked. Ask every client, whatever their visit was like:
  Google doesn't allow asking only happy clients.
- **Calendar**: everything booked in a month. Add a booking taken by phone, or
  time off (tick "Whole day" for a day off), and delete entries. Deleting a
  booking also deletes that client's details. Upcoming bookings have a
  **Remind on WhatsApp** button: it opens WhatsApp with a reminder already
  written to the client (name, service, day and time), asking them to confirm.
  Send it the day before to cut no-shows. Once the appointment is over, the
  same booking has **Ask for a review** instead, and says when the client was
  asked. At the top, **Link your phone's
  calendar** connects it to OMG's own calendar, both ways (below). Times busy
  in her calendar show in the month as "Busy · From your own calendar".
- **Reviews**: reviews left on the website before it sent new ones to Google
  (see Google Business Profile below). **Approve** puts one on the site. Approve
  genuine reviews, critical ones included; delete only spam or abuse. Google
  reviews are read and answered in the Google Business Profile app.
- **Website**: change the site itself, no developer needed. Changes show
  within a few seconds.
  - **Services**: every service on the price lists, by card (Makeup, Hair,
    Bridal package, Bride, Bridesmaid): name, price, how long it takes (the
    booking calendar blocks exactly that long), a small note, the makeup glam
    level, and what the bridal package includes. Add, reorder, hide (untick
    "Shown on the website": off the page and not bookable) or delete.
  - **Photos**: the gallery and the before-and-afters. **Add photos** picks
    from the phone; each is shrunk on the phone to a sharp website size before
    it is sent. Tap a photo to describe it (read out to people who can't see
    it, and used by Google), move it, or delete it.
  - **Contact & text**: the WhatsApp/phone number (every WhatsApp and Call
    link on the site follows it), Instagram, the Facebook page, the welcome
    line, the home-calls note and the bridal note.

Sign-in lasts 14 days on a device. Log out on shared devices.

### Phone alerts

The card at the top of **Requests** turns on an alert for every new booking
request, on the device it is opened on (new reviews now go to Google, which
sends its own notices). Tap **Turn on alerts**,
allow notifications, then **Send a test**.

- **iPhone**: Apple only allows alerts for home-screen apps. Open `/admin/` in
  Safari, tap Share > **Add to Home Screen**, open **OMG Admin** from the home
  screen, sign in and turn alerts on there.
- **Android, computers**: works straight from Chrome, Edge, Firefox or Safari.

Turn alerts on on every device OMG uses (up to 10). The alert says who, what
and when ("New booking request: Thandi · Full Glam · Sat 12 Dec at 09:00");
tapping it opens the admin page. Nothing about the client travels through
Google's or Apple's push service: the push is empty, and the phone fetches the
details from the site with OMG's sign-in.

### Your phone's calendar

On the **Calendar** tab, open **Link your phone's calendar**. It works both
ways, and each half can be used alone:

- **Website bookings in your calendar.** Confirmed bookings and time off
  appear in her calendar next to her other appointments, with the client's
  name, service, number and ref. Each device shows only the buttons that work
  on it:
  - **iPhone:** **Add to iPhone Calendar**, then **Subscribe**.
  - **Mac:** **Add to Apple Calendar** or **Add to Google Calendar**.
  - **Windows or another computer:** **Add to Google Calendar**, or **Copy
    link** for Outlook (Add calendar > Subscribe from web).
  - **Android phone:** Android can't subscribe to a calendar link itself, so
    it offers **Copy link** and **Share link**. Open the admin on the iPhone
    to add it there, or add the link to Google Calendar on a computer.

  The link is private: anyone who has it can see the bookings, so **Make a
  new link** if it is ever shared by mistake (the old one stops working at
  once).
- **Your other appointments on the website.** Paste her own calendar's private
  link and tap **Link my calendar**. On iPhone: Calendar > Calendars > ⓘ next
  to her calendar > **Public Calendar** on > **Share Link** > Copy. (Google:
  Settings > the calendar > *Secret address in iCal format*.) From then on
  every busy time in that calendar is blocked on the website: on the public
  calendar, in the booking checks, and as a clash warning when she confirms a
  request or adds a booking. Events marked Free don't block anything.

The site reads her calendar every 15 minutes. Only the times are kept, never
what the appointments are. If a read fails, the last busy times stay in force
and the card says what went wrong. Only iCloud, Google Calendar and Outlook
links are accepted.

## Go live (one time)

Needs Node.js 22 and a free Cloudflare account. From this folder:

```bash
npm install
npm run setup
```

`npm run setup` (or `npm run setup:omg` from the repo root) does the whole
first launch and is safe to run again:

1. signs in to Cloudflare (opens the browser the first time);
2. creates the `omg-oh-my-glam` database and writes its id into
   `wrangler.toml`. **Commit that change**, so later deploys use it;
3. creates the tables;
4. deploys the site (to its Custom Domain; see below);
5. asks for the admin password (at least 12 characters, hidden as you type).
   This is the only login, so keep it somewhere safe;
6. checks that the live site answers, and prints its address and the admin
   page's.

The site lives at **https://ohmyglam.online**, a Custom Domain attached in
the Cloudflare dashboard (Workers & Pages > omg-oh-my-glam > Domains). The code
follows whichever domain serves it, so nothing in it names the domain.
`workers_dev = false` and `preview_urls = false` in `wrangler.toml` keep the
account's `workers.dev` address (which carries the CTF name) switched off, and
`www.ohmyglam.online` and `http://` forward to `https://ohmyglam.online` in one
redirect. The calendar feed is the one exception to the https redirect: an
iPhone turns the `webcal://` link into `http://`, and a calendar app that
doesn't follow the redirect would stop showing bookings.

Two dashboard settings go with that:

- **Leave "Always Use HTTPS" off** (ohmyglam.online > SSL/TLS > Edge
  Certificates). The Worker already sends http:// to https://; Cloudflare's
  switch would do it before the Worker runs, the calendar feed included.
- **Attach `www.ohmyglam.online` as a second Custom Domain** (Workers & Pages >
  omg-oh-my-glam > Settings > Domains & Routes), so www addresses reach the
  Worker and forward to the bare domain instead of not answering.

## The pages

The site has two views, and a **Simple view / Full menu view** switch at the
foot of every page's header moves between them.

- **Simple** (the default, at `/`): the whole site on one page, as it first
  launched: prices, bridal prices, the gallery, reviews and the booking
  calendar. Its links scroll down the page.
- **Full menu** (`/menu`): every option is a page of its own. `/menu`
  introduces OMG and Asanda Tiwani and has a card for each page.

| Address | View | What it has | Google |
| --- | --- | --- | --- |
| `/` | Simple | Everything on one page, starting with About OMG (what it is, who owns it) | Indexed: the main page, for searches like "Asanda Tiwani" and "bridal hair and makeup artist in …" |
| `/menu` | Full menu | About OMG, and a card for every page | Hidden |
| `/makeup` | Full menu | The makeup prices | Indexed: "makeup artist in …" |
| `/hair` | Full menu | The hair prices | Indexed: "hair installation in …" |
| `/bridal` | Full menu | The bridal prices | Indexed: "bridal hair and makeup packages in …" |
| `/gallery` | Full menu | Photos and before & after | Hidden |
| `/reviews` | Full menu | Reviews, and the buttons to review OMG on Google | Hidden |
| `/review` | Short link | Sends the visitor straight to OMG's Google review form (a 302, so it can change) | Not a page |
| `/book` | Full menu | The booking calendar (also the short link for an Instagram bio) | Hidden |

"Hidden" pages answer `X-Robots-Tag: noindex, follow`: they repeat what the
one-page site shows, and two copies of the same content would compete in
Google. The sitemap lists the four indexed pages.

Every page is made from `public/index.html`: an element marked
`data-only="…"` appears only on the pages it names (`PAGES` and `pageShell()`
in `src/content.js`), so the header, footer, styles and sections are written
once. On a page without the booking calendar, every Book button opens `/book`
with its service already chosen (`/book?service=soft-glam`, `pageLinks()`).
Gallery, Reviews and Book have a short header, so their own content is on the
first screen. On phones the links sit behind the **Menu** button next to
Book now (`public/js/nav.js` closes it after a choice).

## Google and AI assistants

The site gives search engines and AI assistants everything they read:

| Address | What it is |
| --- | --- |
| `/sitemap.xml` | The four pages Google should index: `/`, `/makeup`, `/hair` and `/bridal` (the full menu's other pages repeat the one-page site and are kept out) |
| `/robots.txt` | Everything public may be crawled (AI assistants included); `/api/` is off limits except the reviews the page shows |
| `/llms.txt` | The price list and how to book, in plain text for AI assistants, built from the same content as the page |
| Each page | Its own canonical address, a title and description written from the Website tab's prices, one H1, and schema.org data: the business, and Asanda Tiwani as a Person (with her Instagram and Facebook links), so Google can tie the name to the site |

**Asanda's title: "Bridal Hair & Makeup Artist".** It's in Google's title, the
H1, the description and the schema.org `jobTitle` (`TITLES`, `HERO` and
`jsonLd()` in `src/content.js`). The business itself is described the same way
everywhere: "OMG – Oh! My Glam is a makeup business, owned and run by makeup
artist Asanda Tiwani" (the About OMG section in both views, the footer, the
schema.org description and `/llms.txt`; `aboutBio()` and `aboutText()`). "Makeup
artist" and "hair stylist" on their own are the most crowded words in beauty,
so the site can't stand out with them. Few artists do both the hair and the
makeup, which is what a bride wants from one booking (the Bridal Package is the
weave installation, the hairstyle and the makeup). One wedding with three
bridesmaids is worth about nine Soft Glam appointments. With a short area the
title still holds "Makeup Artist in {area}" word for word, and her name stays in
it, so a search for "Asanda Tiwani" finds the site. Use the same words on her
Instagram and Facebook bios and her Google Business Profile: Google and AI
assistants trust a title they see everywhere. The bridal page is titled
"Bridal Hair & Makeup Packages", so the two pages don't compete for the same
search.

**Her Facebook link** goes in Website tab > Contact & text > Facebook page link.
It must be the exact address of her profile or page (on Facebook: the profile,
then ⋯ > Copy link), not a search. Once saved, it shows beside Instagram in the
footer, in the schema.org `sameAs` of Asanda and the business, and in
`/llms.txt`.

**Google Business Profile.** OMG's verified profile is `GOOGLE_PROFILE` in
`src/content.js` (https://g.page/r/CQ2oMS3SaYYwECE). It's in the business's
schema.org `sameAs` and in `/llms.txt`. New reviews go to Google, not the
website: the site's own review form is switched off, and the Reviews section
has **Review OMG on Google** (its review form, the same link + `/review`) and
**Read OMG's reviews on Google**. `ohmyglam.online/review` is a short link to
the same review form, for WhatsApp messages and the printed QR card. Ask every
client, whatever their visit was like: Google forbids asking only happy clients
for reviews, and Google reviews are what move a business up the map. Reviews
left on the website before stay on show, and the reviews API is unchanged, so
the form can come back with a change to `public/index.html` and
`public/js/reviews.js` (see git history) if Google reviews are later shown on
the site.

**The area OMG works in** (Website tab > Contact & text > Area you work in,
e.g. "Soweto, Johannesburg") goes into Google's title, the description, the H1,
the schema.org address and the AI summary. Until it is set, the site names no
place, and searches like "makeup artist in Soweto" can't find it.

**Search Console (one time).** At https://search.google.com/search-console add
a **Domain** property for `ohmyglam.online`. Google recognises Cloudflare and
offers to add its DNS record for you (otherwise copy the TXT record it shows into
Cloudflare > DNS > Records): no file to upload. Then, under
Sitemaps, submit `https://ohmyglam.online/sitemap.xml`, and use URL inspection
> Request indexing on `https://ohmyglam.online/`. Bing Webmaster Tools can import
the property from Search Console in one step; Bing feeds Copilot and ChatGPT
search.

**AI crawlers.** New Cloudflare domains allow AI crawlers. To check, in the
Cloudflare dashboard open ohmyglam.online > Security > Settings > AI Crawler and
Agent access policies: Search and Agents should say Allow (and Training too,
if OMG is happy for AI models to learn from the site).

## Deploy changes

The live site deploys itself: the `omg-oh-my-glam` Worker is connected to this
repository in Cloudflare (Workers & Pages > omg-oh-my-glam > Settings > Build,
root directory `omg-website`), so every merge to `main` goes live within a
couple of minutes. There is no separate test site, so review before merging.

**A new file in `migrations/` must reach the live database before the code
that needs it is merged.** Cloudflare's build does not run migrations. From a
computer signed in to Cloudflare:

```bash
npm run db:migrate
```

Write migrations so the old code still works with them (add tables and
columns, widen checks), then that order is always safe.

To deploy by hand instead: `npm run deploy` here, or `npm run deploy:omg` from
the repo root. It refuses to run, and says why, until the database id is in
`wrangler.toml`.

## Backups

D1 keeps a rolling history of the database (Time Travel), so it can be put
back to any minute in the last 30 days (7 on the free plan):

```bash
npx wrangler d1 time-travel info omg-oh-my-glam                                 # current restore point
npx wrangler d1 time-travel restore omg-oh-my-glam --timestamp=2026-12-01T09:00:00+02:00
npx wrangler d1 export omg-oh-my-glam --remote --output backup.sql             # a copy to keep
```

A copy made with `export` holds clients' names and numbers: keep it private
and delete it when it is no longer needed.

## Run it locally

```bash
cp .dev.vars.example .dev.vars     # then set a local ADMIN_PASSWORD
npm run db:migrate:local
npm run dev                        # http://localhost:8787
```

## How the editable content works

Services, photos, contact details and texts live in the database (migration
`0004_site_content.sql` added them, seeded with what the site showed before).
Uploaded photos are stored in the `omg-oh-my-glam-media` KV namespace (binding
`MEDIA`; R2 would need a payment card on the account) and served at
`/media/...`. The Worker writes the content into the home page as it is served
(`src/content.js`): the price lists, the bridal package, both photo albums, the
contact links, the page description, Google's listing data and the booking
calendar's list of services all come from the same rows the booking checks use.
Everything typed on the admin page is escaped, so it always shows as text.

`public/index.html` still contains the starting content, so if the database
could not be read the page would still be complete. The opening hours, the
30-minute grid of start times, the 3 hours' minimum notice and how far ahead
clients can book are rules, not content: they are in `public/js/catalog.js`.

## Security

- **SQL injection**: every query uses bound parameters; no request value is
  ever put into SQL text. Inputs are checked against fixed formats and lists
  before they reach the database.
- **Rate limits** on every API route, per visitor and site-wide (the table is
  in API.md). Visitors are identified by a salted hash of their IP; raw IPs are
  never stored.
- **Cross-site requests**: every state-changing request must come from the
  site itself (`Origin` check) and be JSON. The admin cookie is `__Host-`,
  `Secure`, `HttpOnly` and `SameSite=Strict`.
- **Script injection**: a strict Content-Security-Policy allows scripts only
  from the site's own files; names and reviews are always shown as text.
- **Admin**: constant-time password check, 5 tries per 15 minutes per address,
  and sign-in pauses for everyone after 30 wrong passwords in an hour. Session
  tokens are random and stored only as hashes.
- **Bots**: a hidden honeypot field and a minimum fill time. Bots get a reply
  that looks normal, and nothing is stored.
- **Calendar links**: the site only ever fetches calendars from iCloud,
  Google Calendar or Outlook (redirects included), so a pasted link can't make
  it reach anywhere else. The bookings feed sits behind a random 192-bit link,
  is rate limited, and can be replaced at any time.
- Bodies are capped at 8 KB. Errors never reveal internals. Every response,
  pages included, carries the security headers listed in API.md.

## Visitor stats

The admin page's **Stats** tab shows the last 7, 30 or 90 days: visits,
booking requests and the share of visits that sent one; how far visitors got
(visited, saw the booking calendar, picked a time, sent a request); visits
per day (per week over 90 days); where visits came from (Google, Instagram,
Facebook, TikTok, WhatsApp and other links with no source, other search
engines, other websites); the pages opened; and phone or computer.

The Worker counts them itself (`src/stats.js`): a page opened from outside the
site, or with no referrer, is a visit; moving between the site's own pages is
a page view. The booking calendar reports the calendar seen and the time
picked (`POST /api/stats/step`), and a saved request counts itself. Only
totals per day are stored, for 400 days: no IP address, cookie, user agent or
anything else about a visitor. Robots, link previews (WhatsApp, Facebook),
pages fetched ahead of time and OMG's own visits from a signed-in device are
left out.

To see where a shared link brings visitors, add a tag to it:
`ohmyglam.online/?utm_source=instagram` (also `facebook`, `tiktok`,
`whatsapp`, `google`). Without one, a link opened from WhatsApp counts as
"WhatsApp, saved or typed links", because WhatsApp sends no referrer.

## Personal data

A daily job (03:00 in South Africa) deletes requests nobody confirmed, client
details 30 days after the appointment, calendar entries older than 180 days,
and expired sessions and counters. The booking form tells clients their
details are deleted within 30 days after the appointment. From OMG's own
calendar the site keeps busy times only: no titles, places, notes or guests.
The form also says the number may be used to ask afterwards how the
appointment went (the admin page's **Ask for a review**). The visitor stats
hold no personal data (see Visitor stats).

## Tests

```bash
npm test              # unit tests: validation, slot maths, headers
bash e2e/run.sh       # ~420 black-box security checks against a local Worker
```

`e2e/run.sh` starts a throwaway Worker on a fresh local database, so it never
touches real data. GitHub runs both on every push.

## Still to supply

- **Link OMG's phone calendar** (Calendar tab > Link your phone's calendar),
  both ways. Until her own calendar is linked, the website can't see the
  appointments she takes by phone or WhatsApp.

- **Service durations.** The starting times are estimates. Set each service's
  real length on the Website tab, or the calendar will book clients too close
  together (or too far apart).
- **Facebook link.** The site shows no Facebook link until her page's real
  link is set on the Website tab (Contact & text). Until then there is no
  placeholder: a Facebook search is not her page.
- **Area you work in.** Website tab > Contact & text. Google and AI assistants
  only find the site for searches with a place in them once it is set (see
  Google and AI assistants above).

## Images

| File | What it is |
| --- | --- |
| `img/logo-240.webp`, `img/logo.webp`, `img/logo-840.webp` | The OMG logo at three widths (240, 560 and 840px), WebP at quality 80 (alpha 80; lower bands the glow). It is OMG's own logo artwork, cut out of its brown satin background so it sits on any of the site's backgrounds. The masters they are made from are in `brand/` (`logo-1120.webp`, `logo-560.png`), outside the website |
| `img/gallery/glam-*.webp` | The five starting looks supplied by OMG, 720px wide, each with a 360px copy for phones. Photos added on the Website tab are stored in KV instead |
| `img/before-after/ba-*.webp` | The five starting before-and-after pictures supplied by OMG, used whole. 720px wide, each with a larger `-lg` copy for sharp phone screens |
| `og.jpg`, `img/share/*.jpg` | 1200×630 link-preview images (WhatsApp, Facebook): the logo, Asanda's name and title, a line about the page and one or three gallery photos. `/makeup`, `/hair`, `/bridal` and `/gallery` have their own; the other pages use `og.jpg`. They name no prices or number, so they stay true whatever is changed on the Website tab. Made by `node brand/share/make.mjs` from `brand/share/share.html`; remake them if the logo changes or if one of the photos they use (`glam-1`, `glam-3`, `glam-5`) is taken off the site |
| `favicon.png`, `apple-touch-icon.png`, `img/icon-*.png` | The swirled "O" from the logo |
| `img/contours.svg` | The swirled background pattern, redrawn as vector. It is the largest thing on a phone's first screen, so the page preloads it |
| `fonts/*.woff2` | Montserrat, Cormorant Garamond and Great Vibes (Google Fonts, SIL Open Font License), latin characters, served from the site itself so the page waits for no other server |

The logo and icons come from the logo artwork OMG supplied (1362×768). The
top bar and footer load the smallest file; the big logo at the top of the page
picks a width to suit the screen, at most 840px (sharp on any phone, and half
the weight of a 1120px copy). To remake them from the master:

```bash
node -e "const s=require('sharp');for(const[w,n]of[[840,'logo-840'],[560,'logo'],[240,'logo-240']])s('brand/logo-1120.webp').resize({width:w}).webp({quality:80,alphaQuality:80,effort:6,smartSubsample:true}).toFile('public/img/'+n+'.webp')"
```

Photos added on the Website tab are shrunk on the phone before upload to the
size each album shows them: Photos 720px (360px copy), Before & after 1080px
(720px copy).

## The logo's sparkles

The sparkles painted into the big logo at the top of the page twinkle. It is
plain CSS, with no script and no extra files: thirteen glints sit exactly on
those sparkles and flare in turn. Nothing is added around the logo; the site
has no other sparkle icons.

Every position is measured as a share of the logo's width, so the sparkles
stay in place at any screen size. Visitors who have asked their device for
reduced motion see the logo without the animation. If the logo artwork is ever
replaced, the positions in the `glints` block of `index.html` need redoing to
match the new artwork.

## The glam: photos, before & after, videos

"the glam" is three slides. Visitors move between them with the tabs, with the
buttons at the foot of each slide, or by swiping sideways on a phone. A link
ending in `#before-after` (or `#photos`, `#videos`) opens that slide directly,
which is useful for a WhatsApp status or an Instagram bio.

With scripts switched off the three slides simply stack, each under its own
heading, so nothing is ever hidden.

**Photos.** Two columns on phones and three on wider screens, each photo at
its own shape, nothing trimmed, so any number and mix of shapes lays out well.
Add, remove, reorder and describe them on the admin page's Website tab.

**Before & after.** One picture per row on phones, two and then three across on
wider screens. Also managed on the Website tab. A slide with no photos is
hidden.

**The photo viewer** (`js/lightbox.js`). Tapping a photo opens it full size:
it grows out of its own place in the gallery, over a dimmed page. Swiping
sideways, the arrow keys or the side buttons (on computers) move between the
photos of that slide, and past the first or last photo it stretches and
springs back, as does a sideways swipe past the last slide of "the glam".
Escape, the close button, a tap beside the photo or the phone's back button
closes it, and the photo shrinks back into its place. It shows the gallery's
small copy at once and the large one as soon as it arrives, and fetches the
photos either side ahead.

**Videos.** The slide is built but commented out in `index.html` while there
are no videos, so visitors (and Google) never meet an empty slide. With the
first video, remove the comment marks around the Videos panel; its tab then
appears on its own. For each video:

1. Put the video in `public/video/` as an MP4 (H.264), with a still image of
   the same name as its cover, e.g. `soft-glam.mp4` and `soft-glam.jpg`.
   Cloudflare will not serve a file over 25 MB, so keep each video under that.
2. Add a line to the `video-grid` list in `index.html`, following the commented
   example there, with the video's real width and height.

Nothing is downloaded until a visitor presses play, and only one video plays
at a time.
