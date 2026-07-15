// CV Tailor backend
//
// Runs locally on your machine. Receives your master resume (your own LaTeX
// source) + a job description scraped by the browser extension.
//
// Flow:
//   1. POST /gaps         — diffs the JD against your resume, returns skills/
//                            requirements the resume doesn't clearly cover, so
//                            you can confirm which ones you actually have
//                            (and where).
//   2. POST /tailor       — tailors the resume content to that job
//                            (keyword-first selection, zero fabrication: only
//                            facts from the Master Resume or your confirmed
//                            gap answers may appear), and returns the
//                            tailored .tex source as plain text.
//   3. POST /cover-letter — (optional) generates a matching cover letter from
//                            the same sources, using a fixed letter template.
// You compile the returned .tex to PDF yourself (Overleaf, or `pdflatex`
// locally) — this backend has no LaTeX dependency.

require('dotenv').config();

const express = require('express');
const cors = require('cors');
const fs = require('fs');
const path = require('path');

const app = express();
app.use(cors()); // extension origin (chrome-extension://...) needs this
app.use(express.json({ limit: '5mb' }));

const PORT = process.env.PORT || 8787;
const ANTHROPIC_MODEL = process.env.ANTHROPIC_MODEL || 'claude-sonnet-5';
const ANTHROPIC_API_KEY = process.env.ANTHROPIC_API_KEY;

const COVER_LETTER_TEMPLATE_PATH = path.join(__dirname, 'templates', 'cover-letter-template.tex');

async function anthropicMessage({ system, userMessage, maxTokens }) {
  if (!ANTHROPIC_API_KEY) {
    throw new Error('ANTHROPIC_API_KEY is not set. Copy .env.example to .env and add your key.');
  }
  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-api-key': ANTHROPIC_API_KEY,
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify({
      model: ANTHROPIC_MODEL,
      max_tokens: maxTokens,
      system,
      messages: [{ role: 'user', content: userMessage }],
    }),
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Anthropic API error (${res.status}): ${errText}`);
  }

  const data = await res.json();
  return data.content?.map((b) => b.text).join('\n') || '';
}

// ---------------------------------------------------------------------------
// Gap analysis: what does the JD ask for that the resume doesn't clearly show
// ---------------------------------------------------------------------------

function buildGapAnalysisPrompt() {
  return `You compare a job description to a candidate's resume and identify a short list of skills, requirements, tools, or qualifications the job description asks for that are NOT clearly already present in the candidate's resume.

Rules:
- Only list items that are genuinely missing or ambiguous in the resume — do not list things the resume already covers well.
- Focus on concrete, specific things: skills, tools, technologies, certifications, years-of-experience thresholds, domain knowledge. Skip vague soft skills (e.g. "team player") unless the JD calls them out as a hard requirement.
- Limit to the most important gaps, at most 8. Do not pad the list. If the resume already covers the JD well, return an empty array.
- For each gap, write a one-sentence "context" explaining what the JD says about it, so the candidate knows exactly what's being asked.

Output ONLY valid JSON — an array of objects, no markdown code fences, no commentary, nothing before or after:
[{"skill": "string, short name", "context": "string, one sentence from/about the JD"}]

If there are no meaningful gaps, output exactly: []`;
}

function parseGapsJson(text) {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const body = (fenced ? fenced[1] : text).trim();
  const start = body.indexOf('[');
  const end = body.lastIndexOf(']');
  if (start === -1 || end === -1) {
    throw new Error(`Gap analysis did not return JSON. Raw response:\n\n${text.slice(0, 500)}`);
  }
  const jsonSlice = body.slice(start, end + 1);
  const parsed = JSON.parse(jsonSlice);
  if (!Array.isArray(parsed)) throw new Error('Gap analysis JSON was not an array.');
  return parsed
    .filter((g) => g && typeof g.skill === 'string' && g.skill.trim())
    .map((g) => ({ skill: g.skill.trim(), context: (g.context || '').trim() }));
}

async function callClaudeForGaps(masterResume, jobDescription) {
  const system = buildGapAnalysisPrompt();
  const userMessage = `MASTER RESUME:\n---\n${masterResume}\n---\n\nJOB DESCRIPTION:\n---\n${jobDescription}\n---\n\nList the gaps now, as JSON only.`;
  const text = await anthropicMessage({ system, userMessage, maxTokens: 1024 });
  return parseGapsJson(text);
}

// ---------------------------------------------------------------------------
// Tailoring
// ---------------------------------------------------------------------------

function buildTailorSystemPrompt() {
  return `You are an ATS resume-tailoring assistant. You edit LaTeX resumes.

The user will give you their existing resume as LaTeX source (.tex). Treat it
as the source of truth for BOTH content and visual style. They may also give
you a second block of candidate-confirmed additional experience — facts they
typed themselves in response to gaps found in the job description. That
second block is just as trustworthy as the resume itself: it is real,
user-confirmed information, not an invention of yours.

HARD RULES (do not break these):
1. ZERO FABRICATION. Every fact, title, date, skill, and metric in your output must come from ONE of exactly two sources: (a) the candidate's Master Resume LaTeX source, or (b) the "ADDITIONAL CONFIRMED EXPERIENCE" block if the user provided one. Never invent, estimate, or embellish numbers or achievements beyond what those two sources state. If something isn't in either source, leave it out.
2. Do not fabricate a name, contact info, employer, or degree that isn't in the source material.
3. PRESERVE STRUCTURE. Keep the candidate's existing preamble, packages, custom macros/commands, fonts, colors, and margins exactly as given. You are tailoring CONTENT, not redesigning the document. Do not swap in a different template.
4. Keyword-first content selection: read the job description, extract its key skills/requirements/keywords, and prioritize/reorder matching content from the Master Resume (and any confirmed additional experience) so the most JD-relevant material appears first within each section. Reordering and emphasis are fine; inventing content is not.
5. You may tighten or lightly rephrase bullet wording for relevance and ATS keyword matching, but the underlying claim must still be true to the source — no new numbers, scope, or responsibilities beyond what was stated.
6. When incorporating the ADDITIONAL CONFIRMED EXPERIENCE block, place each item where it fits best (existing skills list, a relevant existing role's bullet list, or a new bullet/line in the most relevant section) — use judgment on placement, but don't invent a job/date/employer to house it under if the user didn't give one.
7. Preserve the source resume's page-length intent (e.g. if it's a one-page resume, keep it roughly one page; don't add so much that it overflows).
8. Escape LaTeX special characters (%, &, #, _, $, etc.) in any new or edited text if not already escaped.
9. Match the shape of the input: if the Master Resume source is a full document (starts with \\documentclass), output a full document too, starting with \\documentclass and ending with \\end{document}. If the Master Resume source is a fragment/snippet (no \\documentclass, e.g. just \\section/\\item content), output a tailored fragment in that same style — do NOT wrap it in \\documentclass or \\begin{document} that wasn't there originally.
10. Output ONLY LaTeX — no markdown code fences, no commentary before or after, no explanations.`;
}

function extractLatex(text) {
  // Strip markdown code fences if the model added them despite instructions.
  const fenced = text.match(/```(?:latex|tex)?\s*([\s\S]*?)```/i);
  let body = (fenced ? fenced[1] : text).trim();

  // If the model returned a full document, isolate exactly that span (in
  // case it added stray commentary before/after despite instructions).
  const start = body.indexOf('\\documentclass');
  const end = body.lastIndexOf('\\end{document}');
  if (start !== -1 && end !== -1) {
    return body.slice(start, end + '\\end{document}'.length).trim();
  }

  // Otherwise accept it as a LaTeX fragment/snippet — no \documentclass
  // wrapper required. Just sanity-check it actually looks like LaTeX rather
  // than plain prose the model wrote by mistake.
  if (!body || !/\\[a-zA-Z]/.test(body)) {
    throw new Error(
      `Model output did not look like LaTeX. Raw response:\n\n${text.slice(0, 800)}`
    );
  }
  return body;
}

function formatGapAnswers(gapAnswers) {
  return (gapAnswers || [])
    .filter((g) => g && typeof g.details === 'string' && g.details.trim())
    .map((g) => `- ${g.skill || 'Unlabeled'}: ${g.details.trim()}`)
    .join('\n');
}

async function callClaudeForTailor(masterResume, jobDescription, gapAnswers) {
  const system = buildTailorSystemPrompt();
  const confirmedExtras = formatGapAnswers(gapAnswers);

  const userMessage =
    `MASTER RESUME — your existing LaTeX source, the source of truth for content and style (do not add facts beyond this plus the confirmed experience below; do not change the visual design):\n---\n${masterResume}\n---\n\n` +
    (confirmedExtras
      ? `ADDITIONAL CONFIRMED EXPERIENCE — provided directly by the candidate, not present in the Master Resume text, but true and explicitly confirmed by them. Treat this with the same trust as the Master Resume and incorporate where relevant:\n---\n${confirmedExtras}\n---\n\n`
      : '') +
    `JOB DESCRIPTION TO TAILOR FOR:\n---\n${jobDescription}\n---\n\nProduce the tailored LaTeX resume now.`;

  const text = await anthropicMessage({ system, userMessage, maxTokens: 8192 });
  return extractLatex(text);
}

// ---------------------------------------------------------------------------
// Cover letter
// ---------------------------------------------------------------------------

function buildCoverLetterSystemPrompt(template) {
  return `You are a cover-letter-writing assistant. You write LaTeX cover letters.

HARD RULES (do not break these):
1. ZERO FABRICATION. Every fact, achievement, and detail in the letter must come from ONE of exactly two sources: (a) the candidate's Master Resume LaTeX source, or (b) the "ADDITIONAL CONFIRMED EXPERIENCE" block if the user provided one. Never invent employers, titles, metrics, or achievements. If something isn't in either source, leave it out.
2. Do not fabricate a name, contact info, or company detail. Pull the company/role name from the job description; pull the candidate's name/contact info from the Master Resume.
3. Keep the preamble (everything before \\begin{document}) EXACTLY as given in the template below — do not add or remove packages.
4. Inside \\begin{document}...\\end{document}, replace the example/comment content with a real, tailored cover letter using the candidate's actual details.
5. Address "Dear Hiring Manager," unless the job description names a specific contact person.
6. Structure: short opening paragraph (who you are + the role/company + one hook), 1-2 middle paragraphs connecting specific real experience to the job description's top requirements, and a brief closing paragraph. Keep it to roughly 250-400 words total — concise, not padded, no generic filler ("I am a hard worker who...").
7. Professional, genuine tone. No clichés, no over-the-top enthusiasm, no invented passion for the company beyond what's reasonable to state generically.
8. Escape LaTeX special characters (%, &, #, _, $, etc.) in any text.
9. Output ONLY a complete, valid LaTeX document that pdflatex/Overleaf can compile as-is — no markdown code fences, no commentary before or after, no explanations. Start with "\\documentclass" and end with "\\end{document}".

TEMPLATE (preamble must be preserved verbatim; body is an example to replace):
---
${template}
---

Return only the final .tex source, starting with "\\documentclass" and ending with "\\end{document}". Nothing else.`;
}

async function callClaudeForCoverLetter(masterResume, jobDescription, gapAnswers) {
  const template = fs.readFileSync(COVER_LETTER_TEMPLATE_PATH, 'utf8');
  const system = buildCoverLetterSystemPrompt(template);
  const confirmedExtras = formatGapAnswers(gapAnswers);

  const userMessage =
    `MASTER RESUME — the candidate's LaTeX resume source, the source of truth for their name, contact info, and experience:\n---\n${masterResume}\n---\n\n` +
    (confirmedExtras
      ? `ADDITIONAL CONFIRMED EXPERIENCE — provided directly by the candidate, not present in the Master Resume text, but true and explicitly confirmed by them. Treat this with the same trust as the Master Resume and use where relevant:\n---\n${confirmedExtras}\n---\n\n`
      : '') +
    `JOB DESCRIPTION TO WRITE THE COVER LETTER FOR:\n---\n${jobDescription}\n---\n\nProduce the tailored LaTeX cover letter now.`;

  const text = await anthropicMessage({ system, userMessage, maxTokens: 4096 });
  return extractLatex(text);
}

// ---------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------

app.get('/health', (req, res) => {
  res.json({ ok: true, model: ANTHROPIC_MODEL, apiKeySet: Boolean(ANTHROPIC_API_KEY) });
});

app.post('/gaps', async (req, res) => {
  try {
    const { masterResume, jobDescription } = req.body || {};
    if (!masterResume || !jobDescription) {
      return res.status(400).json({ error: 'masterResume and jobDescription are both required.' });
    }
    const gaps = await callClaudeForGaps(masterResume, jobDescription);
    res.json({ gaps });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message || String(err) });
  }
});

app.post('/tailor', async (req, res) => {
  try {
    const { masterResume, jobDescription, gapAnswers } = req.body || {};
    if (!masterResume || !jobDescription) {
      return res.status(400).json({ error: 'masterResume and jobDescription are both required.' });
    }

    const texSource = await callClaudeForTailor(masterResume, jobDescription, gapAnswers);
    res.setHeader('Content-Type', 'text/x-tex; charset=utf-8');
    res.send(texSource);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message || String(err) });
  }
});

app.post('/cover-letter', async (req, res) => {
  try {
    const { masterResume, jobDescription, gapAnswers } = req.body || {};
    if (!masterResume || !jobDescription) {
      return res.status(400).json({ error: 'masterResume and jobDescription are both required.' });
    }

    const texSource = await callClaudeForCoverLetter(masterResume, jobDescription, gapAnswers);
    res.setHeader('Content-Type', 'text/x-tex; charset=utf-8');
    res.send(texSource);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message || String(err) });
  }
});

app.listen(PORT, () => {
  console.log(`CV Tailor backend listening on http://localhost:${PORT}`);
  console.log(`Model: ${ANTHROPIC_MODEL} | API key set: ${Boolean(ANTHROPIC_API_KEY)}`);
});
