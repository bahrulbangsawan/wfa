<img src="assets/readme/cover.svg" width="100%" alt="wfa, a Claude skill for CVs, drawn as a CV being corrected in red. 'Led data analytics' becomes 'Prepared monthly Excel reports', because that is what the user wrote. 'Expert in SQL' is struck out, because the user never said it.">

# wfa

wfa turns your notes, an old CV or a LinkedIn profile into a finished CV, as PDF and DOCX. Give it a job posting and it builds a second CV for that job. It only uses facts you gave it.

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

## Commands

| Command | What it does |
|---|---|
| `/wfa` | Collects your information, saves it to `wfa-master.md`, and builds the default CV |
| `/wfa tailor` | Builds a separate CV for a job posting, with a match report |
| `/wfa templates` | Shows the available templates |
| `/wfa update` | Adds or corrects information in your master profile |

Plain requests work too, in any language. CVs are written in English unless you ask otherwise.

## Tailoring to a job

<img src="assets/readme/tailor.svg" width="100%" alt="The posting asks for strong spreadsheet skills, so the Skills section moves from the bottom of the CV to the top. The facts stay the same.">

Run `/wfa tailor` and paste the posting. wfa reorders and rewords your CV for the role, leaves your default CV untouched, and reports how well you match:

| Requirement | Match | Evidence |
|---|---|---|
| Degree in a quantitative field, accounting or business | Strong | Bachelor of Accounting |
| Strong spreadsheet skills | Strong | Excel (PivotTable, VLOOKUP), Google Sheets |
| English for written reports | Partial | TOEFL ITP 540 |
| Working knowledge of SQL | Missing | None, so it is not in the CV |

This example uses a fictional candidate and company from [evals](evals/nadia-lentera).

## How it keeps to the facts

Everything you confirm is saved in one file, `wfa-master.md`, where each fact has an ID. The summary and every job bullet must cite the facts behind them. A script then compares the names, dates and numbers in the CV with that file.

The script cannot tell when wording exaggerates. Read your CV before you send it.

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

```bash
python3 scripts/build_cv.py --list finance
python3 scripts/build_cv.py --show harvard-finance
python3 scripts/build_cv.py cv.json --kind default --out out
python3 scripts/check_cv.py cv.json wfa-master.md --pdf out/CV_Name_Default.pdf
```

The `cv.json` format is described in [SKILL.md](SKILL.md).

## Privacy

Your master profile and CVs contain personal data, so keep them outside this folder. `.gitignore` blocks the usual file names as a safeguard. All people and companies in `evals/`, the previews and the illustrations are fictional.

## Limits

- wfa is not affiliated with or endorsed by Harvard, Stanford or MIT. The school templates follow the section plans of their published samples. Fonts and rules are chosen within each school's guidance, so they are not exact copies.
- Not yet tested: `/wfa update`, photos, and postings supplied as a PDF, screenshot or URL.

## License

[MIT](LICENSE), © 2026 Bahrul Bangsawan
