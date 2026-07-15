const BACKEND_URL = 'http://localhost:8787';

const masterResumeEl = document.getElementById('masterResume');
const jobDescriptionEl = document.getElementById('jobDescription');
const resultEl = document.getElementById('result');
const statusEl = document.getElementById('status');
const saveBtn = document.getElementById('saveBtn');
const scrapeBtn = document.getElementById('scrapeBtn');
const gapsBtn = document.getElementById('gapsBtn');
const gapsContainer = document.getElementById('gapsContainer');
const tailorBtn = document.getElementById('tailorBtn');
const copyBtn = document.getElementById('copyBtn');
const downloadTexBtn = document.getElementById('downloadTexBtn');
const coverLetterCheckbox = document.getElementById('coverLetterCheckbox');
const coverLetterSection = document.getElementById('coverLetterSection');
const coverLetterResultEl = document.getElementById('coverLetterResult');
const copyCoverLetterBtn = document.getElementById('copyCoverLetterBtn');
const downloadCoverLetterBtn = document.getElementById('downloadCoverLetterBtn');

// Populated by "Find skill gaps": [{ skill, context, inputEl }]
let currentGaps = [];

function setStatus(msg, isError = false) {
  statusEl.textContent = msg;
  statusEl.classList.toggle('error', isError);
}

// Load saved resume on popup open.
chrome.storage.local.get(['masterResume'], (result) => {
  if (result.masterResume) masterResumeEl.value = result.masterResume;
});

saveBtn.addEventListener('click', () => {
  chrome.storage.local.set({ masterResume: masterResumeEl.value }, () => {
    setStatus('Resume saved locally.');
  });
});

// Runs inside the target page. Tries common job-board selectors first,
// falls back to full page text. Keep this function self-contained since
// it is serialized and injected via chrome.scripting.executeScript.
function scrapeJobPostingText() {
  const selectors = [
    '.jobs-description__container', // LinkedIn
    '.jobs-box__html-content',
    '#jobDescriptionText', // Indeed
    '#content', // Greenhouse
    '.job__description',
    '.section-wrapper', // Lever
    '[data-testid="jobDescriptionText"]',
    'article',
    'main',
  ];
  for (const sel of selectors) {
    const el = document.querySelector(sel);
    if (el && el.innerText && el.innerText.trim().length > 200) {
      return el.innerText.trim().slice(0, 20000);
    }
  }
  return document.body.innerText.trim().slice(0, 20000);
}

scrapeBtn.addEventListener('click', async () => {
  setStatus('Scraping current tab...');
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab?.id) throw new Error('No active tab found.');
    const [{ result }] = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: scrapeJobPostingText,
    });
    jobDescriptionEl.value = result || '';
    setStatus(result ? 'Scraped. Review/edit before tailoring.' : 'Could not find text on this page.');
  } catch (err) {
    setStatus(`Scrape failed: ${err.message}`, true);
  }
});

function renderGaps(gaps) {
  gapsContainer.innerHTML = '';
  currentGaps = gaps.map((g) => {
    const item = document.createElement('div');
    item.className = 'gap-item';

    const skillEl = document.createElement('div');
    skillEl.className = 'gap-skill';
    skillEl.textContent = g.skill;
    item.appendChild(skillEl);

    if (g.context) {
      const contextEl = document.createElement('div');
      contextEl.className = 'gap-context';
      contextEl.textContent = g.context;
      item.appendChild(contextEl);
    }

    const inputEl = document.createElement('textarea');
    inputEl.className = 'gap-input';
    inputEl.placeholder = 'If you have this, briefly say where/how (e.g. "Yes — used at Acme Corp, 2022-2023"). Leave blank if you don\'t.';
    item.appendChild(inputEl);

    gapsContainer.appendChild(item);
    return { skill: g.skill, context: g.context, inputEl };
  });
}

gapsBtn.addEventListener('click', async () => {
  const masterResume = masterResumeEl.value.trim();
  const jobDescription = jobDescriptionEl.value.trim();
  if (!masterResume) return setStatus('Add and save your master resume (LaTeX source) first.', true);
  if (!jobDescription) return setStatus('Add a job description (scrape or paste) first.', true);

  gapsBtn.disabled = true;
  setStatus('Checking the job posting against your resume...');
  try {
    const res = await fetch(`${BACKEND_URL}/gaps`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ masterResume, jobDescription }),
    });
    if (!res.ok) {
      const errBody = await res.json().catch(() => ({}));
      throw new Error(errBody.error || `Backend error (${res.status})`);
    }
    const { gaps } = await res.json();
    renderGaps(gaps || []);
    setStatus(
      gaps && gaps.length
        ? `Found ${gaps.length} thing(s) the JD asks for that aren't clearly on your resume. Fill in what applies below, then tailor.`
        : 'No notable gaps found — your resume already covers this JD well.'
    );
  } catch (err) {
    setStatus(`Gap check failed: ${err.message}`, true);
  } finally {
    gapsBtn.disabled = false;
  }
});

tailorBtn.addEventListener('click', async () => {
  const masterResume = masterResumeEl.value.trim();
  const jobDescription = jobDescriptionEl.value.trim();
  if (!masterResume) return setStatus('Add and save your master resume (LaTeX source) first.', true);
  if (!jobDescription) return setStatus('Add a job description (scrape or paste) first.', true);

  const gapAnswers = currentGaps.map((g) => ({ skill: g.skill, details: g.inputEl.value }));
  const wantsCoverLetter = coverLetterCheckbox.checked;

  tailorBtn.disabled = true;
  copyBtn.disabled = true;
  downloadTexBtn.disabled = true;
  resultEl.value = '';
  coverLetterSection.style.display = wantsCoverLetter ? 'block' : 'none';
  copyCoverLetterBtn.disabled = true;
  downloadCoverLetterBtn.disabled = true;
  coverLetterResultEl.value = '';
  setStatus(
    wantsCoverLetter
      ? 'Tailoring resume + writing cover letter (calling Claude)... this can take ~30-60s.'
      : 'Tailoring resume (calling Claude)... this can take ~20-40s.'
  );
  try {
    const payload = { masterResume, jobDescription, gapAnswers };

    const requests = [
      fetch(`${BACKEND_URL}/tailor`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      }),
    ];
    if (wantsCoverLetter) {
      requests.push(
        fetch(`${BACKEND_URL}/cover-letter`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(payload),
        })
      );
    }

    const [resumeRes, coverLetterRes] = await Promise.all(requests);

    if (!resumeRes.ok) {
      const errBody = await resumeRes.json().catch(() => ({}));
      throw new Error(`Resume: ${errBody.error || `Backend error (${resumeRes.status})`}`);
    }
    const tex = await resumeRes.text();
    resultEl.value = tex;
    copyBtn.disabled = false;
    downloadTexBtn.disabled = false;

    if (wantsCoverLetter) {
      if (!coverLetterRes.ok) {
        const errBody = await coverLetterRes.json().catch(() => ({}));
        throw new Error(`Cover letter: ${errBody.error || `Backend error (${coverLetterRes.status})`}`);
      }
      const coverLetterTex = await coverLetterRes.text();
      coverLetterResultEl.value = coverLetterTex;
      copyCoverLetterBtn.disabled = false;
      downloadCoverLetterBtn.disabled = false;
    }

    setStatus('Done. Compile the .tex with pdflatex or on Overleaf.');
  } catch (err) {
    setStatus(
      `Failed: ${err.message}\n\nIs the local backend running? (cd backend && npm start)`,
      true
    );
  } finally {
    tailorBtn.disabled = false;
  }
});

copyBtn.addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(resultEl.value);
    setStatus('Copied to clipboard.');
  } catch (err) {
    setStatus(`Copy failed: ${err.message}`, true);
  }
});

downloadTexBtn.addEventListener('click', async () => {
  const blob = new Blob([resultEl.value], { type: 'text/x-tex' });
  const url = URL.createObjectURL(blob);
  await chrome.downloads.download({
    url,
    filename: 'tailored-resume.tex',
    saveAs: true,
  });
  setTimeout(() => URL.revokeObjectURL(url), 60000);
});

copyCoverLetterBtn.addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(coverLetterResultEl.value);
    setStatus('Cover letter copied to clipboard.');
  } catch (err) {
    setStatus(`Copy failed: ${err.message}`, true);
  }
});

downloadCoverLetterBtn.addEventListener('click', async () => {
  const blob = new Blob([coverLetterResultEl.value], { type: 'text/x-tex' });
  const url = URL.createObjectURL(blob);
  await chrome.downloads.download({
    url,
    filename: 'cover-letter.tex',
    saveAs: true,
  });
  setTimeout(() => URL.revokeObjectURL(url), 60000);
});
