# Design

Source: https://cv.bahrul.me and four sample PDFs exported from it, supplied by the skill's owner and measured (type sizes, positions, colours).

Fields: name, job title, email, phone, location, LinkedIn, optional photo, summary (max 500 characters). Sections: Experience, Education, Category, Award, Certificate, Language, Project, Volunteer.

## The four general templates (settings in `assets/templates.json`; school templates are in templates.md)
| Name | Header | Headings | Entry |
|---|---|---|---|
| `classic` (default) | centered, one contact line, no job title | centered capitals between two dark rules | "Title, Organization" with dates at the right; details below, indented |
| `centered` | centered with job title | left, title case, dark rule | title; "Organization / dates" joined by a bar; details |
| `split` | name left, contact lines at the right | left, title case, light rule | "Title at Organization"; dates; details |
| `left` | everything at the left | left capitals, light rule | as `split` |

`classic` is the most compact and is closest to Harvard's rule of placing dates at the right. In `split`, some parsers read the name and email as one line, so prefer another template when the posting mentions an ATS.

## Shared by all four
- Font Helvetica in the samples; Arial here, which has the same letter widths. Margins 0.56 in.
- Dates: "Feb 2022 – Present", three-letter months, en dash.
- Order: Professional Summary, Work Experience, Education, Skills, Certificates, Languages, Projects. Awards go before Certificates, Volunteer after Projects.
- Details line: employment type, work mode, location, joined by a middle dot.

## Deliberate differences from the samples
- Text is 10 pt or more (samples: 8-9 pt), because the owner's rules and all three standards set 10 pt as the minimum. Other sizes grow in proportion.
- Heading letters are spaced less widely. The samples' spacing makes text extraction read "P RO F E S S I O N A L", which an ATS may not recognize.
- Entries are newest first and the CV is 1-2 pages; the samples are 5-7 pages with some entries out of order.
