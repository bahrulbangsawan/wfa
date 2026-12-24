# wfa

A Claude skill that turns your notes, an old CV or a LinkedIn profile into a job-ready CV (PDF and DOCX), then tailors it to job postings without inventing anything.

![General templates](assets/previews/general.png)

## Commands

| Command | What it does |
|---|---|
| `/wfa` | Collects your information, saves it to `wfa-master.md`, and builds the default CV |
| `/wfa tailor` | Builds a separate CV for a job posting, with a match report |
| `/wfa templates` | Shows the available templates |
| `/wfa update` | Adds or corrects information in your master profile |

Plain requests work too, in any language. CVs are written in English unless you ask otherwise.

## What is inside

- **81 templates**: 4 general, 37 Harvard, 25 Stanford, 15 MIT. See [references/templates.md](references/templates.md) and [assets/previews](assets/previews).
- **A writing guide** for job descriptions, summary, education, skills, projects and special cases: [references/writing-guide.md](references/writing-guide.md).
- **Three standards**, summarized with a source for each rule: [Harvard](references/harvard.md), [Stanford](references/stanford.md), [MIT](references/mit.md), and [how they differ](references/comparison.md).
- **A fact check**: every CV line cites a fact in your master profile, and a script checks names, dates and numbers against it. It cannot judge whether wording exaggerates, so read your CV before sending it.

## Install

**Claude Code**

```bash
git clone https://github.com/bahrulbangsawan/wfa ~/.claude/skills/wfa
```

**Claude app**: download this repository as a ZIP and upload it as a skill, if your plan or organization allows custom skills.

Requirements: Python 3 with `python-docx`, LibreOffice, and poppler (`pdftotext`, `pdftoppm`).

## Use the scripts directly

```bash
python3 scripts/build_cv.py --list finance
python3 scripts/build_cv.py --show harvard-finance
python3 scripts/build_cv.py cv.json --kind default --out out
python3 scripts/check_cv.py cv.json wfa-master.md --pdf out/CV_Name_Default.pdf
```

The `cv.json` format is described in [SKILL.md](SKILL.md).

## Privacy

Your master profile and CVs contain personal data. Keep them outside this folder; `.gitignore` blocks the usual file names as a safeguard. All people and companies in `evals/` and the previews are fictional.

## Notes

- Not affiliated with or endorsed by Harvard, Stanford or MIT. The school templates follow the section plans of their published samples; fonts and rules are chosen within each school's guidance, so they are not exact copies.
- Not yet tested: `/wfa update`, photos, and postings supplied as a PDF, screenshot or URL.
