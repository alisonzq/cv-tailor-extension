# CV Tailor

A Chrome extension that reads the job posting on your current tab and tailors
your LaTeX resume to it, returning tailored `.tex` source you compile
yourself. Content selection follows a keyword-first, zero-fabrication
strategy — only facts from your own resume are ever used (inspired by
[ats-resume-agent](https://github.com/NullSpace-BitCradle/ats-resume-agent)'s
approach, reimplemented here as a direct Claude API call instead of a Claude
Code agent).

## How it works

```
[Chrome extension popup] --(LaTeX resume + scraped JD)--> [local backend :8787] --> Claude API
                                                                    |
                                                                    v
[extension shows/downloads .tex] <---------------------- tailored .tex source
```

1. Paste your existing resume as **LaTeX source (.tex)** into the extension popup once — it's saved in `chrome.storage.local` (your browser only). Your own formatting/macros are preserved; Claude only tailors the content.
2. On a job posting page, click **Scrape this page** to pull the job description text.
3. (Optional but recommended) Click **Find skill gaps**. This diffs the job posting against your resume and lists specific skills/requirements/qualifications it asks for that aren't clearly on your resume. For each one, you can type in whether you actually have that experience and where it came from (e.g. a project or job not on your generic CV) — or leave it blank to skip it. Nothing is invented here; it's just a prompt for facts only you know.
4. (Optional) Check **Also generate a cover letter**.
5. Click **Tailor CV**. The extension sends your resume, the job description, and any gap answers you filled in to your local backend, which asks Claude to tailor the resume (and, if checked, write a matching cover letter) and returns the tailored `.tex` for each.
6. Copy it or click **Download .tex**, then compile it yourself — paste into [Overleaf](https://www.overleaf.com/) or run `pdflatex resume.tex` locally.

Your Anthropic API key lives only in the backend's `.env` file on your machine — never in the browser. The backend has no LaTeX dependency; it never compiles anything.

## Setup

### 1. Backend

Requires Node.js 18+. No LaTeX install needed on this machine — compilation happens wherever you paste the output (Overleaf, or your own `pdflatex`).

```bash
cd backend
npm install
cp .env.example .env
# edit .env and set ANTHROPIC_API_KEY=sk-ant-...
npm start
```

You should see:

```
CV Tailor backend listening on http://localhost:8787
Model: claude-sonnet-5 | API key set: true
```

Verify with: `curl http://localhost:8787/health`

### 2. Extension

1. Open `chrome://extensions`.
2. Enable **Developer mode** (top right).
3. Click **Load unpacked** and select the `extension/` folder.
4. Pin the extension, then click its icon on any page.

The backend must be running (`npm start` in `backend/`) whenever you use the extension.

## Notes / limitations

- **Master resume must be LaTeX source**, not plain text — paste the actual `.tex` content of your existing resume. If you don't have one yet, `backend/templates/resume-template.tex` is a plain starter template (no external font packages required) you can fill in once and then use as your master resume going forward.
- **Scraping is heuristic.** `popup.js` tries known selectors for LinkedIn, Indeed, Greenhouse, and Lever, then falls back to full-page text. Always review the scraped text box before tailoring — trim out nav/footer junk if the fallback grabbed too much.
- **Gap answers are trusted as much as your resume.** Whatever you type into a gap field is treated by the prompt as real, user-confirmed fact — same trust level as your Master Resume — and can be incorporated into the tailored output. Leave a field blank if you don't actually have that skill; don't type something untrue.
- **Structure preservation**: the prompt instructs Claude to keep your preamble, packages, macros, fonts, colors, and margins untouched and only edit content — it should not redesign your resume.
- **One-page bias**: the prompt asks Claude to roughly preserve your source resume's page length rather than freely expanding it — adjust in `server.js` (`buildTailorSystemPrompt`) if you want different behavior.
- **Cover letter** uses its own fixed template (`backend/templates/cover-letter-template.tex`, same font/accent color as the resume starter template) rather than trying to match your resume's exact LaTeX preamble, since most people's resume templates aren't structured as letters. Edit that file to change its look, or adjust tone/length rules in `server.js` (`buildCoverLetterSystemPrompt`).
- Not published to the Chrome Web Store; this is a personal/local tool loaded via Developer mode.

## Project structure

```
cv-tailor-extension/
├── backend/
│   ├── server.js              # Express server: /gaps + /tailor + /cover-letter Claude calls
│   ├── package.json
│   ├── .env.example
│   └── templates/
│       ├── resume-template.tex        # optional starter template
│       └── cover-letter-template.tex  # fixed cover letter template
└── extension/
    ├── manifest.json          # Manifest V3
    ├── popup.html
    └── popup.js                # scrape / gap-check / tailor / cover letter / copy / download logic
```
