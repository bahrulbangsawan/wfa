<div align="center">

# wfa

**Job-ready CVs from your rough notes, with a source for every line.**

A Claude skill that builds your CV as PDF and DOCX, then tailors it to each job posting without inventing anything.

[![Templates: 81](https://img.shields.io/badge/templates-81-17233A?style=flat-square)](references/templates.md)
[![Output: PDF and DOCX](https://img.shields.io/badge/output-PDF%20%2B%20DOCX-17233A?style=flat-square)](#use-the-scripts-directly)
[![License: MIT](https://img.shields.io/badge/license-MIT-17233A?style=flat-square)](LICENSE)

[Installation](#installation) · [Commands](#commands) · [Templates](#templates) · [How it works](#how-it-works) · [Privacy](#privacy)

</div>

## Installation

**1. Add the skill**

```bash
npx skills add bahrulbangsawan/wfa
```

This uses the [skills CLI](https://github.com/vercel-labs/skills), needs Node.js, and asks which agent to install to. To install for Claude Code in all your projects without questions:

```bash
npx skills add bahrulbangsawan/wfa -g -a claude-code -y
```

**2. Install what it needs to make PDFs** (macOS with Homebrew)

```bash
python3 -m pip install python-docx
brew install poppler
brew install --cask libreoffice
```

On other systems, install Python 3 with `python-docx`, LibreOffice and poppler (`pdftotext`, `pdftoppm`). If pip reports an externally managed environment, install `python-docx` in a virtual environment.

**3. Start**

Open your agent, type `/wfa`, and paste your notes, an old CV or your LinkedIn profile.

<details>
<summary><b>Update, remove or install another way</b></summary>

<br>

| Task | How |
|---|---|
| Update a global install | `npx skills update wfa -g` |
| Remove a global install | `npx skills remove wfa -g` |
| Install with git | `git clone https://github.com/bahrulbangsawan/wfa ~/.claude/skills/wfa` |
| Claude app | [Download the ZIP](https://github.com/bahrulbangsawan/wfa/archive/refs/heads/main.zip) and upload it as a skill, if your plan or organization allows custom skills |

</details>

<img src="assets/readme/hero.svg" width="100%" alt="Animation: facts are highlighted in rough notes, then appear as CV lines, each tagged with the ID of the fact behind it">

## Commands

| Command | What it does |
|---|---|
| `/wfa` | Collects your information, saves it to `wfa-master.md`, and builds the default CV |
| `/wfa tailor` | Builds a separate CV for a job posting, with a match report |
| `/wfa templates` | Shows the available templates |
| `/wfa update` | Adds or corrects information in your master profile |

Plain requests work too, in any language. CVs are written in English unless you ask otherwise.

## Tailor it to a job, honestly

Paste a posting after `/wfa tailor`. Each requirement is matched to facts you have confirmed. Gaps go in the report, never in the CV.

<img src="assets/readme/match.svg" width="100%" alt="Animation: a match report. Degree and spreadsheet skills are strong matches, English is partial, and SQL is missing, so it is reported and kept out of the CV">

<sub>Illustration based on a fictional candidate and company from <a href="evals/nadia-lentera">evals</a>.</sub>

## How it works

```mermaid
flowchart LR
    A[Notes, old CV<br>or LinkedIn] --> B[(wfa-master.md<br>confirmed facts)]
    B --> C[Default CV]
    B --> D[Tailored CV]
    P[Job posting] --> D
    P --> R[Match report]
    B --> R
```

1. **One file of facts.** Everything you confirm is saved in `wfa-master.md`, and each fact gets an ID.
2. **Every line cites a fact.** Summary lines and job bullets carry the IDs of the facts behind them.
3. **A script checks the result.** It compares names, dates and numbers in the CV with your master profile.

> [!IMPORTANT]
> The script cannot judge whether wording exaggerates. Read your CV before you send it.

## Templates

81 templates for students, professionals, career changers, PhDs and academics.

<img src="assets/previews/general.png" width="100%" alt="The four general templates: classic, centered, split and left">

<details>
<summary><b>Harvard</b>: 37 templates</summary>
<br>
<img src="assets/previews/harvard.png" width="100%" alt="Previews of the 37 Harvard-style templates">
</details>

<details>
<summary><b>Stanford</b>: 25 templates</summary>
<br>
<img src="assets/previews/stanford.png" width="100%" alt="Previews of the 25 Stanford-style templates">
</details>

<details>
<summary><b>MIT</b>: 15 templates</summary>
<br>
<img src="assets/previews/mit.png" width="100%" alt="Previews of the 15 MIT-style templates">
</details>

See the [full template list](references/templates.md).

## Writing guides

| Guide | What it covers |
|---|---|
| [Writing guide](references/writing-guide.md) | Job descriptions, summary, education, skills, projects and special cases |
| [Harvard](references/harvard.md), [Stanford](references/stanford.md), [MIT](references/mit.md) | Each school's standard, with a source for each rule |
| [Comparison](references/comparison.md) | How the three standards differ |

## Use the scripts directly

<details>
<summary><b>Show the commands</b></summary>

<br>

```bash
python3 scripts/build_cv.py --list finance
python3 scripts/build_cv.py --show harvard-finance
python3 scripts/build_cv.py cv.json --kind default --out out
python3 scripts/check_cv.py cv.json wfa-master.md --pdf out/CV_Name_Default.pdf
```

The `cv.json` format is described in [SKILL.md](SKILL.md).

</details>

## Privacy

> [!WARNING]
> Your master profile and CVs contain personal data. Keep them outside this folder. `.gitignore` blocks the usual file names as a safeguard.

All people and companies in `evals/`, the previews and the animations are fictional.

## Good to know

- **Not affiliated** with or endorsed by Harvard, Stanford or MIT. The school templates follow the section plans of their published samples. Fonts and rules are chosen within each school's guidance, so they are not exact copies.
- **Not yet tested:** `/wfa update`, photos, and postings supplied as a PDF, screenshot or URL.

## License

Released under the [MIT License](LICENSE), © 2026 Bahrul Bangsawan.
