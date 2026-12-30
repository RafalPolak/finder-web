# FinderWeb

FinderWeb is a pair of browser extensions, one for Chrome and one for Firefox, that check
whether the titles in your list appear on the page you are looking at. The list can be a
Google Sheet (every tab is read) or lines you paste in.

It was built for a personal movie collection tracked in a Google Sheet, checked against
movie listing, torrent and streaming pages. Nothing in it is movie-specific beyond the
assumption that a line looks like `Title (Year) anything else`.

**Everything runs in your browser.** There is no server. The only network request the
extension makes is a read-only download of your Google Sheet. Your list and settings stay in
the browser's extension storage.

## Contents

- [What changed since 1.1.1](#what-changed-since-111)
- [What changed in 1.1.1](#what-changed-in-111)
- [What changed in 1.1](#what-changed-in-11)
- [Install in Chrome](#install-in-chrome)
- [Install in Firefox](#install-in-firefox)
- [Browser support](#browser-support)
- [First-run permission](#first-run-permission)
- [Your list: Google Sheet or pasted lines](#your-list-google-sheet-or-pasted-lines)
- [How each line is read](#how-each-line-is-read)
- [Using the panel](#using-the-panel)
- [How matching works](#how-matching-works)
- [The exact match pattern](#the-exact-match-pattern)
- [Caching and reloading](#caching-and-reloading)
- [Settings reference](#settings-reference)
- [Privacy and permissions](#privacy-and-permissions)
- [Security](#security)
- [Logs and troubleshooting](#logs-and-troubleshooting)
- [Development](#development)
- [Keeping it up to date](#keeping-it-up-to-date)
- [Known limitations](#known-limitations)
- [License](#license)

## What changed in 1.2.0

Fix lost lists and missed titles, add execution log

Fixes from a full review of the code, each with a regression test:

- A background sheet refresh could overwrite a list loaded in the meantime, or bring back one that had been cleared.
- A slow scan of the previous tab could replace the current tab's results.
- Titles were missed beyond the first 300 characters of a text block, in deeply indented rows and in pre, blockquote and body text.
- Text hidden with CSS could count as a match, and words were cut in half at the block limit.
- The outline stayed on the page after clicking a result twice.
- Two settings saved at once could lose one, and storage failures were silent.
- Sheet links with /u/N/ were rejected, and "Publish to web" links gave a misleading error.
- Very long cells could freeze the panel for seconds; lines are now limited to 1,000 characters.

Logging: new shared/lib/log.js writes the main steps to the browser
console with counts, timings and error causes. FinderWeb's own messages
leave out titles, sheet links and page addresses.

Also:

- Comments throughout the code and tests; unused code removed.
- README: log and troubleshooting, changes since 1.1.1, more known limitations, corrected claims.
- engines.node now matches what jsdom 31 requires.
- A test fails if a secret or a real sheet link enters the repository.

**Titles that were missed on a page are now found:**

- Titles far into a long paragraph or a list written with line breaks. Only the first 300
  characters of a text block were read.
- Titles in rows whose HTML is deeply indented, where the indentation used up those 300
  characters.
- Text directly in the page body, in preformatted text (such as a plain `.txt` file) and in quotes.

**Other fixes:**

- A sheet refresh running in the background no longer overwrites a list you load meanwhile, or
  brings back one you clear.
- Switching tabs quickly no longer shows the results of the previous tab.
- Text hidden by the page's CSS no longer causes matches.
- Clicking a result twice no longer leaves the orange outline on the page.
- Two settings changed at the same moment are both saved, and a setting or list that cannot be
  saved is reported.
- Sheet links copied while signed in to several Google accounts (`/spreadsheets/u/1/d/…`) work,
  and "Publish to web" links get an explanation instead of an HTTP error.
- An extremely long cell no longer freezes the panel.

**New:** the panel writes an [execution log](#logs-and-troubleshooting) to the browser's developer
console.

## What changed in 1.1.1

A security and maintenance release; matching is unchanged.

- **One permission fewer.** The extension no longer asks for `tabs`, which Chrome describes
  as "Read your browsing history" at install time. Nothing needed it.
- **Code injected into pages always runs in the extension's isolated world**, out of reach of
  the page's own scripts. That was already the browsers' default; it is now stated explicitly.
- **The sheet download never sends your cookies, never comes from the HTTP cache** (Reload
  always gets fresh data), and refuses files over 50 MB.
- **The vendored SheetJS library is pinned** by version and SHA-256 checksum in `package.json`,
  checked by a test, and its Apache 2.0 license now ships with it.
- **Release zips:** `.\build.ps1 -Package` creates them in `dist\`.
- Test tools updated (jsdom 30.1.3, MDN browser-compat-data 8.1.7); `npm audit` finds no
  vulnerabilities. Mozilla's add-on linter reports no errors, warnings or notices.

## What changed in 1.1

- **Only the English title is matched.** In `The Guardian (2006) Patrol 720p` the title is
  `The Guardian`. The translated title (`Patrol`) is shown next to a result for reference but
  never matched, so `PAW Patrol: The Dino Movie (2026)` no longer counts as a match.
- **You decide what an exact match is.** Settings has an *Exact match pattern*. The default,
  `{title} ({year})`, means the title directly followed by its year.
- **Fuzzy matching works on real pages.** It looks for the closest run of words in the page
  text instead of comparing the title with a whole text block, which almost never matched.
- **Scanning works in Chrome.** Version 1.0 asked the page for its text in a way Chrome does
  not support, so in Chrome every scan came back empty.
- **Last five browser versions supported:** Chrome 151+ and Firefox 153+.
- Smaller fixes: Firefox's permission prompt, spreadsheets with the year in its own column,
  private sheets returning a sign-in page, minified pages gluing words together ("Guardian2006"),
  titles with brackets such as `[REC]`, and result snippets that now show and highlight the
  matched text.

A list cached by 1.0 is converted automatically the first time the panel opens.

## Install in Chrome

1. Open `chrome://extensions`.
2. Turn on **Developer mode** (top right).
3. Click **Load unpacked** and choose the `chrome` folder of this repository.
4. Optionally pin the FinderWeb icon to the toolbar.
5. Click the icon. The panel opens on the right side of the window.

After updating the files, click the reload icon on the FinderWeb card in `chrome://extensions`.

## Install in Firefox

Release versions of Firefox only keep signed extensions installed permanently.

**Temporary install (any Firefox; removed when Firefox restarts):**

1. Open `about:debugging#/runtime/this-firefox`.
2. Click **Load Temporary Add-on…** and choose `firefox/manifest.json`.
3. Click the FinderWeb toolbar icon to open the sidebar.

**Permanent install (Firefox Developer Edition or Nightly):**

1. In `about:config`, set `xpinstall.signatures.required` to `false`.
2. Create the zip with `.\build.ps1 -Package` and install `dist\finderweb-firefox-<version>.zip`
   from `about:addons` → gear icon → **Install Add-on From File…**.

For release Firefox, the same zip can be submitted to [addons.mozilla.org](https://addons.mozilla.org/developers/)
for signing; it passes Mozilla's linter without errors or warnings.

## Browser support

FinderWeb supports at least the last five major versions of each browser, plus the current
Firefox ESR. Checked on 2026-12-18:

| Browser | Current stable | Supported |
|---|---|---|
| Chrome | 160 | 151 and newer (`minimum_chrome_version` in the manifest) |
| Firefox | 162 | 153 and newer, which includes the current ESR, 153 (`strict_min_version`) |

The test suite checks every extension API and manifest key the code uses against
[MDN's browser compatibility data](https://github.com/mdn/browser-compat-data) at those
minimum versions, plus the JavaScript features the matcher depends on. The policy lives in
`browserSupport` in `package.json`; a test fails when the manifests disagree with it or when
it covers fewer than five versions.

## First-run permission

FinderWeb asks for access to websites when you first need it, not at install time, in both
browsers. The first time you click **Scan now**, **Load from Sheet** or **Reload**, the browser
asks you to allow access. Approve it once; it is remembered. While access is missing, the panel
shows a **Grant access to websites** button.

## Your list: Google Sheet or pasted lines

**Google Sheet**

1. In Google Sheets choose **Share** → **General access** → **Anyone with the link**, role
   **Viewer**. FinderWeb only reads the sheet.
2. Copy the sheet's address from the address bar. Any of these forms works:
   ```
   https://docs.google.com/spreadsheets/d/1AbCDefGhiXyz/edit#gid=0
   https://docs.google.com/spreadsheets/d/1AbCDefGhiXyz/edit?usp=sharing
   https://docs.google.com/spreadsheets/d/1AbCDefGhiXyz/
   ```
3. In the panel open **Settings**, paste it into **Sheet link** and click **Load from Sheet**.

Links with an account number (`/spreadsheets/u/1/d/…`) work too. A **Publish to web** link
(`/spreadsheets/d/e/…`) does not: copy the address of the sheet itself.

Every tab is read. The header shows how many titles came from each tab. Each row is one
title; empty rows are skipped. Cells of a row are joined with spaces, and the first cell after
the title that holds only a year becomes `(year)`, so a sheet with columns
`The Guardian | 2006 | Patrol` reads as `The Guardian (2006) Patrol`. The title has to be the
first column.

If the sheet is not shared, Google returns a sign-in page instead of the file. FinderWeb
detects that and tells you to share the sheet.

**Pasted lines**

In **Settings → Manual list**, paste one title per line in the same format and click
**Load list**. It is cached like a sheet, but cannot be downloaded again.

```
The Guardian (2006) Patrol 720p
100 Rifles (1969) 100 karabinów 480p PL
American History X (1998) Więzień nienawiści PL
American Pie (1999) PL (do usuniecia)
```

## How each line is read

A line is read as `<English title> (<year>) <anything else>`:

| Line | Title used for matching | Year | Shown for reference |
|---|---|---|---|
| `The Guardian (2006) Patrol 720p` | The Guardian | 2006 | Patrol |
| `American Pie 8 Reunion (2012) 480p PL (do usuniecia)` | American Pie 8 Reunion | 2012 | |
| `The Guardian [2006] Patrol` | The Guardian | 2006 | Patrol |
| `Guardian, The (2006)` | The Guardian | 2006 | |
| `(2006) The Guardian` | The Guardian | 2006 | |
| `(500) Days of Summer (2009)` | (500) Days of Summer | 2009 | |
| `Some Title 1080p PL (do usuniecia)` | Some Title | none | |

- The first year in `( )` or `[ ]` is the year. Only years 1900–2099 count.
- Everything after the year is display-only: translated title, quality tags, notes.
- Without a year, the whole line is the title.
- Tags and trailing notes in brackets are removed from the title, with or without a year. Tags
  are `480p`, `576p`, `720p`, `1080p`, `1080i`, `2160p`, `4K`, `PL`, `ENG`, `napisy`, `lektor`,
  `dubbing`, `dubbed`, `subbed`, `multi`, `CD1` and `CD2`.
- Only the first 1,000 characters of a line are read.

## Using the panel

- **Scan now** reads the visible text of the current tab and matches it.
- **Auto-scan** scans again when you switch tabs or a page finishes loading in this window.
- Results are grouped into **Exact**, **Partial** and **Fuzzy**. Each shows the title and year
  from your list, a score, the sheet tab, the translated title, a note such as
  `page says 2007`, and the page text around the match with the match highlighted. Hover a
  result to see the full line from your list.
- Click a result, or press Enter or Space on it, to scroll the page to that text and flash an
  outline around it.
- The line under the scan button says which page and how many text blocks were scanned, and
  when a page was too long to read completely.
- Changing the pattern or the fuzzy similarity re-matches the last scan immediately.

## How matching works

Page text and titles are compared in a normalized form: lower case, accents folded (`Więzień`
= `wiezien`), apostrophes removed (`Ocean's` = `oceans`), `&` read as `and`, and all other
punctuation treated as a space. So `The Guardian (2006)`, `the.guardian.2006.1080p` and
`THE GUARDIAN - 2006` all look alike.

Each title from your list is reported at most once, from its best place on the page: the
strongest tier, then the highest score, then the smallest text block.

| Tier | Score | When |
|---|---|---|
| **Exact** | 100% | The page text matches your [exact match pattern](#the-exact-match-pattern). By default: the title directly followed by its year. |
| **Partial** | 85% (80% when the year is one off) | The full title is on the page and its year is within eight words, just not in the pattern's form. Only when the pattern uses `{year}`. |
| **Fuzzy** | the similarity, 70–99% | A run of words is nearly the title (typos, joined or split words like `AfterEarth` or `Spider-Man`), with the year next to it. |

Rules that keep wrong matches out:

- **A title followed directly by a different year is a different film.** `The Guardian (2018)`
  never matches `The Guardian (2006)`. A year one off is accepted with a note, because sources
  often disagree by a year.
- **Very short titles** (4 letters or fewer, or only short words, e.g. `Up`, `Heat`, `Cars`)
  only match as title followed by year. Short titles without a year in your list are never
  matched.
- **Single-word titles never match as Partial**, and titles shorter than 8 letters are never
  matched as Fuzzy.
- **Fuzzy needs the year as close as the pattern says**: directly next to the title with the
  default pattern, within eight words with a `*` pattern. Otherwise fragments of longer titles
  would count (`Dead Man` inside `Dead Man's Island (1996)`).
- **Every number in a title must be on the page for a fuzzy match**, so `American Pie 2` is
  never found in `American Pie`.
- **The more specific title wins.** If `American Pie` only appears inside a match of
  `American Pie 2`, only `American Pie 2` is reported. When both appear separately, both are.
- **Fuzzy only reports text that differs.** Text identical to a title is left to the exact and
  partial rules.

## The exact match pattern

Settings → **Exact match pattern** decides what counts as an exact match.

| Write | Meaning |
|---|---|
| `{title}` | The English title from your list (required, once) |
| `{year}` | Its year (optional, once). Without `{year}` years are ignored everywhere. |
| `*` | Up to 8 words of anything |
| other words | Must appear too. Punctuation and capital letters are ignored. |

Examples:

| Pattern | Counts as exact | Does not |
|---|---|---|
| `{title} ({year})` (default) | `The Guardian (2006)`, `The.Guardian.2006.1080p`, `Patrol / The Guardian [2006]` | `The Guardian - Patrol (2006)` (that is Partial) |
| `{title} * {year}` | `The Guardian - Patrol - drama (2006)` | the year more than 8 words away |
| `{title}` | `Watch The Guardian online` (any year) | |
| `{year} - {title}` | `2006 - The Guardian` | `The Guardian (2006)` |
| `{title} {year} 1080p` | `The.Guardian.2006.1080p` | `The.Guardian.2006.720p` |

The field shows an example built from your own list, or explains what is wrong with the
pattern. An invalid pattern is never saved. The three buttons under the field fill in the
common patterns. Use `{title}` for sites that do not show years.

## Caching and reloading

- The last list you loaded is stored by the browser and used immediately when the panel opens.
- A Google Sheet list older than the cache time (24 hours by default) is downloaded again in
  the background when the panel opens.
- **Reload** downloads the sheet now. A pasted list cannot be downloaded again.
- If a download fails, the cached list stays in use and a note says why.
- The newest change wins: loading or clearing a list while a download is still running drops
  that download.
- **Clear cached list** in Settings removes the stored list.

## Settings reference

| Setting | Meaning | Default |
|---|---|---|
| Sheet link | The Google Sheet to download | none |
| Manual list | Pasted titles, one per line | none |
| Exact match pattern | What counts as an exact match | `{title} ({year})` |
| Fuzzy similarity | How close a fuzzy match must be, 0.70–0.98 | 0.80 |
| Download the sheet again after | Hours before a sheet list is refreshed, 1–720 | 24 |
| Auto-scan | Scan on tab switch and page load | on |

## Privacy and permissions

| Permission | Why |
|---|---|
| Website access (asked at first use) | Read the text of the page you scan, and download your Google Sheet |
| `storage` | Keep your list and settings in the browser |
| `scripting` | Run the text reader in the current tab when you scan |
| `sidePanel` (Chrome only) | Show the panel next to the page |

- Nothing is sent anywhere; matching happens on your device. The only request is the download
  of your sheet from `docs.google.com`, without your cookies. Google redirects it to a one-time
  address on `googleusercontent.com`, where the file itself comes from.
- No analytics, telemetry or other services. The Firefox manifest declares that no data is
  collected.
- Pages are only read when you scan, or when auto-scan is on and the panel is open. Nothing
  runs on pages in the background.
- The [log](#logs-and-troubleshooting) stays in the browser's developer console. It is not stored
  or sent.

## Security

- **No code from outside the extension.** All scripts ship with it, the panel has no inline
  scripts, and the strict default Manifest V3 content security policy applies (no `eval`).
  A test checks that neither our code nor the vendored library evaluates strings as code.
- **Page text is only ever displayed as text.** The panel never builds HTML from strings;
  a test rejects `innerHTML` and similar in our code.
- **Isolated from pages.** The text reader runs in the extension's isolated world, there are
  no always-on content scripts, pages cannot load extension files, and websites cannot send
  messages to the extension.
- **Least privilege.** Website access is optional and requested at runtime; the extension asks
  for no other sensitive permission.
- **No secrets.** The extension needs no password, key or account, and the repository contains
  none; a test searches every file for keys, tokens, passwords and links to real sheets.
- **The sheet link is treated as private**, because anyone who has it can read the sheet. It is
  only used for the download from Google and never written to the log.
- **SheetJS.** The bundled `xlsx.mini.min.js` is version 0.20.3 from the official SheetJS
  CDN, byte for byte (SHA-256 recorded in `package.json` and checked by a test). Known SheetJS
  vulnerabilities were fixed in 0.19.3 (CVE-2023-30533, prototype pollution) and 0.20.2
  (CVE-2024-22363, ReDoS). Vulnerability scanners that read npm data may still list 0.20.3
  as affected: the npm package `xlsx` is no longer maintained, so the npm records carry no fixed
  version. That warning does not apply to this file.

## Logs and troubleshooting

The panel writes a line for every important step to the browser's developer console:

```
[FinderWeb] panel: Panel starting version=1.1.1
[FinderWeb] panel: Settings and list loaded titles=2140 source=sheet autoScan=true fuzzy=0.8 cacheHours=24
[FinderWeb] panel: Scan started scan=1 trigger=start-up
[FinderWeb] panel: Page read scan=1 tab=7 elements=1830 blocks=412 ms=21
[FinderWeb] panel: List prepared for matching titles=2140 unmatchable=3 pattern="{title} ({year})" ms=19
[FinderWeb] panel: Page matched blocks=412 exact=5 partial=1 fuzzy=0 ms=64
```

To see it:

- **Chrome:** right-click inside the panel → **Inspect** → **Console**.
- **Firefox:** open `about:debugging#/runtime/this-firefox`, click **Inspect** next to FinderWeb,
  then **Console**.

The console only shows what happened while it was open, or since the panel was opened. Failures of
the toolbar button are logged by the background script: in Chrome under `chrome://extensions` →
FinderWeb → **service worker**, in Firefox in the same console as the panel.

| Level | Used for |
|---|---|
| Debug (Chrome: *Verbose*, hidden by default) | Permission checks, scans dropped for a newer one, matches shown on the page |
| Info | Start-up, scans, downloads, lists and settings stored, with counts and durations |
| Warning | Something was refused or left out: no access, a page the browser protects, a page too long to read completely |
| Error | An operation failed, with the original error |

The log leaves out your titles, the sheet link (only the first four characters of the
spreadsheet ID are shown) and the address and title of the page. Error texts come from the
browser and are logged as they are, so read a log before you share it.

| Problem | Look for |
|---|---|
| A title is not found | `unmatchable` counts titles that can never match: very short ones without a year, and titles without Latin letters or digits. `blocks` shows whether the page text was read at all. |
| "Can't read this page" | The warning just before it has the browser's own reason |
| The sheet does not load | `Google answered` shows the HTTP status and file type; `text/html` means a sign-in page, so the sheet is not shared |
| Slow scans | `ms` of `Page read` and of `Page matched` tell which half takes the time |

## Development

```
finderWeb/
├── shared/                  # code shared by both browsers (edit here)
│   ├── lib/
│   │   ├── compat.js        # picks the chrome or browser API
│   │   ├── log.js           # the execution log, and what must stay out of it
│   │   ├── normalize.js     # text normalization, with a map back to the original text
│   │   ├── parse.js         # list line -> {title, year, altTitle}
│   │   ├── pattern.js       # the exact match pattern
│   │   ├── match.js         # the three-tier matcher
│   │   ├── sheets.js        # Google Sheet download and .xlsx reading
│   │   └── store.js         # cached list and settings
│   ├── panel/               # the panel page (html, css, js)
│   ├── content.js           # injected into the page to read text and highlight
│   ├── icons/
│   └── vendor/              # SheetJS 0.20.3 (mini build) and its license
├── chrome/                  # loadable Chrome extension: manifest, background + copy of shared/
├── firefox/                 # loadable Firefox extension: manifest, background + copy of shared/
├── tests/                   # Node tests; tests/testpage/movies.html for trying it by hand
├── dist/                    # release zips (created by build.ps1 -Package, not kept in git)
├── build.ps1                # copies shared/ into chrome/ and firefox/, optionally zips them
└── package.json             # test tooling, browser support policy, vendored-file checksum
```

`chrome/` and `firefox/` are complete extensions you can load directly. After editing anything
in `shared/`, copy it into both:

```powershell
.\build.ps1
```

A test fails when a copy is out of date, so a forgotten build does not go unnoticed. To also
create `dist\finderweb-chrome-<version>.zip` and `dist\finderweb-firefox-<version>.zip` for
installing or submitting to the stores:

```powershell
.\build.ps1 -Package
```

Logging goes through `createLogger` in `log.js`: one line per step, with counts and IDs as
details, never titles, links or page addresses. The code injected into pages does not log, because
its output would end up in the page's console; it returns numbers that the panel logs.

Tests need Node 22.22.2, 24.15, 26 or newer (use the current LTS release); jsdom, which simulates
the browser page, requires it. Install the test tools once, then run the tests:

```bash
npm install
```

```bash
npm test
```

```bash
npm run coverage
```

`npm run coverage` fails below 95% of lines, 95% of functions or 90% of branches. Currently:
100% of lines, 100% of functions and 97.9% of branches, 241 tests.

What the tests cover:

| File | Covers |
|---|---|
| `normalize`, `parse`, `pattern`, `match` | Text handling, line reading, patterns, every matching rule, including the `PAW Patrol` case |
| `store`, `sheets`, `compat` | Storage and upgrade of 1.0 lists, sheet download with real `.xlsx` files, API selection |
| `log` | Format and levels of the execution log |
| `content` | Text extraction and highlighting in a simulated page (jsdom) |
| `panel` | Every panel flow in jsdom with a fake extension API, including overlapping scans and downloads, and what the log says and leaves out |
| `page-load` | `panel.html` from `shared/`, `chrome/` and `firefox/` loaded like a browser does |
| `background` | Toolbar button behaviour in both browsers |
| `extension` | Manifests, permissions, browser support against MDN data, security rules, no secrets in the repository, the SheetJS checksum, built copies up to date |
| `testpage` | `tests/testpage/movies.html` gives exactly the results each of its rows describes |

Other checks:

| Command | What it does |
|---|---|
| `npm run audit` | Known vulnerabilities in the test tools, and npm registry signatures |
| `npm run lint:firefox` | Mozilla's add-on linter on `firefox/` (addons-linter, downloaded on first use) |
| `npm run build` / `npm run package` | `build.ps1`, without and with release zips |

Performance, measured on 10,000 real movie titles from Wikipedia: matching a 2,000-block page
takes about 0.65 s, a typical 3,000-title list against a 500-block page under 0.1 s.

### Trying it by hand

1. Load the extension as described above.
2. Open `tests/testpage/movies.html` in the browser.
3. In Settings, paste the list from the top of that page and click **Load list**.
4. Click **Scan now** and compare the results with what the page says to expect.

Chrome cannot read local files from extensions by default. In `chrome://extensions` →
FinderWeb → **Details**, turn on **Allow access to file URLs** first.

## Keeping it up to date

The extension itself has one third-party file, SheetJS. Everything installed by `npm install`
is test tooling and never ships in the extension.

**Test tools.** Check for updates and vulnerabilities, update, re-test:

```bash
npm outdated
```

```bash
npm install --save-dev jsdom@latest @mdn/browser-compat-data@latest
```

```bash
npm run audit
```

```bash
npm test
```

The Firefox linter is pinned in the `lint:firefox` script in `package.json`. To update it,
look up the newest version and change the version number there:

```bash
npm view addons-linter version
```

It is called directly rather than through `web-ext lint`, which runs the same linter: web-ext
also installs Android tooling whose `node-forge` dependency has a high-severity advisory with
no fixed version.

**SheetJS.** New versions are published on the official CDN, not on npm
(see [cdn.sheetjs.com](https://cdn.sheetjs.com/) and the
[SheetJS advisories](https://docs.sheetjs.com/docs/miscellany/security/)). To update:

1. Download `https://cdn.sheetjs.com/xlsx-<version>/package/dist/xlsx.mini.min.js` and
   `https://cdn.sheetjs.com/xlsx-<version>/package/LICENSE` into `shared/vendor/` (the license as
   `xlsx.LICENSE.txt`).
2. Update `vendored.sheetjs` in `package.json`: `version`, `source` and `sha256`. Until then the
   checksum test fails, so a file cannot change unnoticed.
3. Run `.\build.ps1`, `npm test` and `npm run lint:firefox`.

**Browsers.** Look up the current stable versions (Chrome:
[chromiumdash.appspot.com](https://chromiumdash.appspot.com/releases), Firefox:
[product-details](https://product-details.mozilla.org/1.0/firefox_versions.json)) and update
`browserSupport` in `package.json`. Raise the minimum only when needed; the test then requires
`minimum_chrome_version` and `strict_min_version` in the manifests to match, and the
MDN compatibility check runs against the new minimum.

**Node.** The tests run on Node, which never ships in the extension. Keep it on the current
LTS release so it has the latest security fixes.

## Known limitations

- By default an exact match needs the year next to the title. On sites without years, use the
  pattern `{title}`.
- Translated titles are not matched in 1.1, only the English title before the year.
- Reordered titles (`Fallout - Mission: Impossible`) and titles with extra words in between
  are not found.
- Catalogue-style titles on a page (`Matrix, The (1999)`) are not recognised. In your list
  they are fine.
- Fuzzy matching can confuse films whose titles differ by a letter and share a year
  (`Bad Girls` and `Bar Girls`, both 1994). They are shown as Fuzzy, with the page text.
- Text inside frames or shadow DOM (used by some web components) and text that a page loads
  after the scan is not seen. Scan again once the page has finished loading.
- At most 5,000 text blocks of a page are read. The panel says so when a page has more.
- Only Latin letters and digits are compared, so titles in other scripts (Cyrillic, Greek,
  Japanese) are not matched.
- In a sheet, a year column before the title column is not recognised.
- Tag words are removed from titles as well: `Multi-Facial (1995)` is matched as `Facial`.
- Anyone with the sheet link can read the sheet. If that is a problem, paste the list instead.

## License

FinderWeb is released under the [MIT License](LICENSE). The bundled SheetJS library is licensed
under the Apache License 2.0 (`vendor/xlsx.LICENSE.txt`).
