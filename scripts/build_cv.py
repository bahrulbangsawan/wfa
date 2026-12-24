#!/usr/bin/env python3
"""Render cv.json to DOCX and PDF. The template named in cv.json sets the look and the default section order.

usage: build_cv.py cv.json --kind default --out DIR [--replace-default]
       build_cv.py cv.json --kind custom --company X --role Y --out DIR
       build_cv.py --list [word]      names of templates, optionally filtered
       build_cv.py --show NAME        section plan of one template
"""
import argparse, glob, hashlib, json, os, re, shutil, subprocess, sys, tempfile
from docx import Document
from docx.enum.text import WD_ALIGN_PARAGRAPH as AL, WD_TAB_ALIGNMENT as TA, WD_LINE_SPACING as LS
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.shared import Inches, Mm, Pt, RGBColor

HERE = os.path.dirname(os.path.abspath(__file__))
HEADINGS = {"experience": "Work Experience", "education": "Education", "category": "Skills", "award": "Awards",
            "certificate": "Certificates", "language": "Languages", "project": "Projects", "volunteer": "Volunteer Experience", "publication": "Publications", "skillgroup": "Experience"}
ORDER = list(HEADINGS)


def part(s):
    s = re.sub(r"[^\w\s-]", "", s, flags=re.UNICODE)
    return re.sub(r"[\s_]+", "-", s.strip()).strip("-")


def sha(p):
    return hashlib.sha256(open(p, "rb").read()).hexdigest()


class CV:
    """Look comes from assets/templates.json; content comes from cv.json."""

    def __init__(self, cv, t, sort):
        self.cv, self.t, self.sort, self.d = cv, t, sort, Document()
        s = self.d.sections[0]
        s.page_width, s.page_height = (Inches(8.5), Inches(11)) if cv.get("paper", "A4").lower() == "letter" else (Mm(210), Mm(297))
        s.top_margin = s.right_margin = s.bottom_margin = s.left_margin = Inches(t["margin"])
        self.width = s.page_width - 2 * s.left_margin
        for name, size in (("Normal", t["body"]), ("Title", t["name"]), ("Heading 1", t["heading"]), ("List Bullet", t["body"])):
            st = self.d.styles[name]
            st.font.name, st.font.size = t["font"], Pt(size)
            st.font.color.rgb = RGBColor.from_string(t["text"])
            rpr, ppr = st.element.get_or_add_rPr(), st.element.get_or_add_pPr()
            rf = rpr.get_or_add_rFonts()
            for k in [k for k in rf.attrib if "Theme" in k]:
                del rf.attrib[k]
            for k in ("ascii", "hAnsi", "eastAsia", "cs"):
                rf.set(qn("w:" + k), t["font"])
            for el, tag in ((rpr, "w:spacing"), (ppr, "w:pBdr"), (ppr, "w:contextualSpacing")):
                e = el.find(qn(tag))
                if e is not None:
                    el.remove(e)
            st.paragraph_format.space_before = st.paragraph_format.space_after = Pt(0)
            st.paragraph_format.widow_control = True
        lb = self.d.styles["List Bullet"].paragraph_format
        lb.left_indent, lb.first_line_indent = Pt(13), Pt(-9)
        self.d.styles["Title"].font.bold = self.d.styles["Heading 1"].font.bold = True

    def para(self, runs, style=None, before=0, after=0, keep=False, align=None, tab=None, indent=0, line=None):
        """runs: list of (text, bold, size, colour); a leading tab moves text to the right."""
        p = self.d.add_paragraph(style=style)
        for text, bold, size, color, *ital in runs:
            r = p.add_run(text)
            r.italic = True if ital and ital[0] else None
            r.bold = bool(bold)
            r.font.size, r.font.color.rgb = Pt(size), RGBColor.from_string(color)
        f = p.paragraph_format
        f.space_before, f.space_after, f.keep_with_next = Pt(before), Pt(after), keep
        f.line_spacing, f.line_spacing_rule = Pt(line or self.t["line"]), LS.AT_LEAST
        if indent:
            f.left_indent = Pt(indent)
        if align is not None:
            p.alignment = align
        if tab is not None:
            f.tab_stops.add_tab_stop(*tab)
        return p

    def date(self, s):
        if self.t["month"] == "full":
            return s
        return re.sub(r"\b(January|February|March|April|May|June|July|August|September|October|November|December)\b", lambda m: m[0][:3], s)

    def dates(self, e):
        return self.date(" \u2013 ".join(x for x in (e.get("start"), e.get("end")) if x) or e.get("date", ""))

    def header(self):
        p, t = self.cv["personal"], self.t
        al = AL.CENTER if t["align"] == "center" else AL.LEFT
        if p.get("photo"):
            self.d.add_paragraph().add_run().add_picture(p["photo"], height=Inches(1.2))
            self.d.paragraphs[-1].alignment = al
        contact = [c for c in [p.get(k) for k in ("email", "phone", "location", "linkedin")] + list(p.get("links", [])) if c]
        name, job = (p["name"].upper() if t.get("name_caps") else p["name"], True, t["name"], t["name_color"]), (p.get("jobTitle", ""), False, t["title"], t["contact_color"])
        cc = lambda x: (x, False, t["meta"], t["contact_color"])
        if t["align"] == "split":
            x = self.width - Pt(max(len(c) for c in contact) * t["meta"] * 0.5)
            left = [name, job] + [None] * len(contact)
            for i, c in enumerate(contact):
                self.para(([left[i]] if left[i] and left[i][0] else []) + [cc("\t" + c)], style="Title" if i == 0 else None, tab=(x, TA.LEFT))
            return
        self.para([name], style="Title", align=al, line=19)
        if t["show_job_title"] and job[0]:
            self.para([job], align=al, after=3)
        rows = [contact]
        if len(t["separator"].join(contact)) > 100:  # keep web addresses whole on their own line
            links = [c for c in contact if c == p.get("linkedin") or c in p.get("links", [])]
            rows = [[c for c in contact if c not in links], links]
        for r in filter(None, rows):
            self.para([cc(t["separator"].join(r))], align=al)

    def heading(self, text):
        t = self.t
        p = self.para([(text.upper() if t["caps"] else text, True, t["heading"], t["ink"])], style="Heading 1", before=t["before_section"],
                      after=5, keep=True, align=AL.CENTER if t["heading_align"] == "center" else AL.LEFT)
        if t["caps"]:  # light tracking: wide tracking makes parsers read "S K I L L S"
            for r in p.runs:
                sp = OxmlElement("w:spacing"); sp.set(qn("w:val"), "14")
                r._r.get_or_add_rPr().insert_element_before(sp, "w:w", "w:kern", "w:position", "w:sz")
        if t["rules"] == "none":
            return
        b = OxmlElement("w:pBdr")
        for side in (("top", "bottom") if t["rules"] == "both" else ("bottom",)):
            e = OxmlElement("w:" + side)
            for k, v in (("val", "single"), ("sz", "6"), ("space", "2"), ("color", t["rule_color"])):
                e.set(qn("w:" + k), v)
            b.append(e)
        p._p.get_or_add_pPr().insert_element_before(b, "w:shd", "w:tabs", "w:suppressAutoHyphens", "w:spacing", "w:ind", "w:jc")

    def entry(self, title, org, dates, meta, more, before, kind):
        """Heading lines of one item in the template's arrangement."""
        t = self.t
        big = lambda x: (x, True, t["title"], t["entry_color"])
        small = lambda x: (x, False, t["meta"], t["meta_color"])
        join = t["joiner"] if kind in ("experience", "volunteer") or t["entry"] == "inline" else " \u2013 "
        meta = " \u00b7 ".join(x for x in meta if x)
        if t["entry"] == "school":  # organization and place, then role in italics and dates
            o = org.upper() if t.get("org_caps") else org
            right = lambda x: [small("\t" + x)] if x else []
            if kind in ("award", "certificate"):
                lines = [[big(title)] + ([small(", " + org)] if org else []) + right(dates)] + ([[small(meta)]] if meta else [])
            elif title and org:
                role = (title, False, t["meta"], t["meta_color"], True)
                lines = {"A": [[big(o)] + right(meta), [role] + right(dates)],
                         "B": [[big(o)] + right(dates), [role] + right(meta)],
                         "C": [[big(title), small(", " + ", ".join(x for x in (o, meta) if x))] + right(dates)],
                         "D": [[big(title)] + right(dates), [(o, False, t["meta"], t["meta_color"], True)] + right(meta)]}[t["layout"]]
            else:
                lines = [[big(o or title)] + right(dates)]
            meta = ""
        elif t["entry"] == "inline":
            lines = [[big(join.join(x for x in (title, org) if x))] + ([small("\t" + dates)] if dates else [])]
        elif t["entry"] == "stacked":
            lines = [[big(title or org)]]
            sub = " | ".join(x for x in (org if title else "", dates) if x)
            lines += [[small(sub)]] if sub else []
        else:
            lines = [[big(join.join(x for x in (title, org) if x))]]
            if kind in ("education", "certificate", "award"):
                meta = " \u00b7 ".join(x for x in (dates, meta) if x)
            elif dates:
                lines.append([small(dates)])
        if meta:
            lines.append([small(meta)])
        for i, l in enumerate(lines):
            self.para(l, before=before if i == 0 else 0, keep=more or i < len(lines) - 1, tab=(self.width, TA.RIGHT) if i == 0 or t["entry"] == "school" else None,
                      indent=t["meta_indent"] if i else 0, line=12.5 if t["entry"] == "school" else 13)

    def plan(self):
        return [x.split(":", 1) for x in self.t["outline"]]

    def head(self, s):
        return s.get("heading") or next((h for k, h in self.plan() if k == s["type"]), HEADINGS[s["type"]])

    def rank(self, s):
        """Position in the template: by heading, else by type, else after the plan."""
        plan, h = self.plan(), self.head(s).lower()
        exact = [i for i, (k, x) in enumerate(plan) if k == s["type"] and x.lower() == h]
        same = [i for i, (k, x) in enumerate(plan) if k == s["type"]]
        return exact[0] if exact else same[-1] + 0.5 if same else 100 + ORDER.index(s["type"])

    def section(self, s):
        kind, t = s["type"], self.t
        body = lambda x, b=False: (x, b, t["body"], t["text"])
        self.heading(self.head(s))
        gap = lambda i: t["before_entry"] if i else 0
        if kind == "category":
            for it in s["items"]:
                vals = ", ".join(v if isinstance(v, str) else v["text"] for v in it["values"])
                self.para(([body(it["label"] + ": ", True)] if it.get("label") else []) + [body(vals)], line=t["bullet_line"])
        elif kind == "skillgroup":
            for i, g in enumerate(s["groups"]):
                self.para([body(g["label"], True)], before=gap(i), keep=True)
                for x in g["bullets"]:
                    self.para([body(x["text"])], style="List Bullet", line=t["bullet_line"])
        elif kind == "publication":
            for it in s["items"]:
                own, c = it.get("ownName"), it["citation"]
                a, m, b = c.partition(own) if own else (c, "", "")
                p = self.para([body(a)] + ([body(m, True), body(b)] if m else []), after=3)
                p.paragraph_format.left_indent, p.paragraph_format.first_line_indent = Pt(18), Pt(-18)
        elif kind == "language":
            for it in s["items"]:
                self.para([body(it["name"], True)] + ([body(" \u2013 " + it["level"][0].upper() + it["level"][1:])] if it.get("level") else []))
        elif kind in ("award", "certificate"):
            for i, it in enumerate(s["items"]):
                cid = it.get("credentialId")
                meta = [("Credential ID: " if t["entry"] == "inline" else "ID: ") + cid] if cid else []
                self.entry(it["name"], it.get("issuer", ""), self.date(it.get("date", "")), meta, False, gap(i), kind)
        else:
            for i, e in enumerate(s["entries"]):
                bl = e.get("bullets", [])
                self.entry(e.get("title", ""), e.get("org", ""), self.dates(e), [e.get(k) for k in (("location",) if t["entry"] == "school" else ("employmentType", "workMode", "location"))],
                           bool(bl), gap(i), kind)
                plain = kind == "project" and len(bl) == 1
                if t.get("paragraph") and bl and kind != "education":
                    self.para([body(". ".join(x["text"].rstrip(".") for x in bl) + ".")])
                    continue
                group = None
                for x in bl:
                    if x.get("group") and x["group"] != group:
                        group = x["group"]
                        self.para([body(group, True)], before=2, keep=True)
                    self.para([body(x["text"])], style=None if plain else "List Bullet", line=t["bullet_line"])

    def later_pages(self):
        """Name and email on page 2 onward; page 1 stays clean."""
        s, p = self.d.sections[0], self.cv["personal"]
        s.different_first_page_header_footer = True
        s.header_distance = Inches(0.3)
        r = s.header.paragraphs[0].add_run(p["name"] + "  |  " + p.get("email", ""))
        r.font.size, r.font.color.rgb = Pt(10), RGBColor.from_string(self.t["soft"])

    def save(self, path):
        t = self.t
        self.header()
        if self.cv.get("summary") and (any(k == "summary" for k, _ in self.plan()) or self.cv.get("showSummary")):
            self.heading(next((h for k, h in self.plan() if k == "summary"), "Summary"))
            self.para([(self.cv["summary"]["text"], False, t["body"], t["text"])])
        secs = [dict(s) for s in self.cv["sections"]]
        if not any(k == "language" for k, _ in self.plan()) and any(s["type"] == "category" for s in secs):  # one Skills section, as in the school templates
            for l in [s for s in secs if s["type"] == "language"]:
                vals = [f'{i["name"]} ({i["level"]})' if i.get("level") else i["name"] for i in l["items"]]
                c = next(s for s in secs if s["type"] == "category")
                c["items"] = c["items"] + [{"label": "Languages", "values": vals}]
                secs.remove(l)
        if self.sort:
            secs.sort(key=self.rank)
        for s in secs:
            if s.get("entries") or s.get("items") or s.get("groups"):
                self.section(s)
        self.later_pages()
        c = self.d.core_properties
        c.author, c.title = self.cv["personal"]["name"], os.path.basename(path)[:-5]
        c.comments = c.keywords = ""
        self.d.save(path)


def to_pdf(docx, out):
    exe = shutil.which("soffice") or shutil.which("libreoffice")
    if not exe:
        sys.exit(f"DOCX saved at {docx}, but LibreOffice is missing so no PDF was made. Install it or convert another way.")
    with tempfile.TemporaryDirectory() as tmp:
        subprocess.run([exe, f"-env:UserInstallation=file://{tmp}/p", "--headless", "--convert-to", "pdf", "--outdir", out, docx],
                       check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=180)


def main():
    a = argparse.ArgumentParser()
    a.add_argument("json", nargs="?"); a.add_argument("--list", nargs="?", const="");  a.add_argument("--show"); a.add_argument("--kind", choices=["default", "custom"])
    a.add_argument("--company", default=""); a.add_argument("--role", default="")
    a.add_argument("--out", default="."); a.add_argument("--replace-default", action="store_true")
    a = a.parse_args()
    looks = json.load(open(os.path.join(HERE, "../assets/templates.json"), encoding="utf-8"))
    if a.list is not None:
        for k, v in looks.items():
            if k[0] != "_" and a.list.lower() in (k + " " + v["for"]).lower():
                print(f"{k}: {v['for']}")
        return
    if a.show:
        v = looks[a.show]
        print(f"{a.show}: {v['for']}\nsections in order (type: heading):")
        print("\n".join("  " + x.replace(":", ": ", 1) for x in v["outline"]))
        for k, say in (("grouped", "give bullets a 'group' label"), ("paragraph", "bullets are joined into a paragraph"), ("academic", "academic CV, no page limit")):
            if v.get(k):
                print("note:", say)
        print("source:", looks["_sources"][v["source"]])
        return
    if not (a.json and a.kind):
        sys.exit("Give cv.json and --kind.")
    cv = json.load(open(a.json, encoding="utf-8"))
    name = cv.get("template", "classic")
    if name not in looks:
        sys.exit(f"Unknown template '{name}'. Run with --list.")
    theme = {**looks[looks[name]["base"]], **looks[name]}
    os.makedirs(a.out, exist_ok=True)
    name = "CV_" + part(cv["personal"]["name"])
    defaults = {p: sha(p) for p in glob.glob(os.path.join(glob.escape(a.out), "CV_*_Default.*"))}
    if a.kind == "default":
        base = name + "_Default"
        if os.path.exists(os.path.join(a.out, base + ".docx")) and not a.replace_default:
            sys.exit(f"{base}.docx already exists. Ask the user first, then rerun with --replace-default.")
    else:
        if not (part(a.company) or part(a.role)):
            sys.exit("A custom CV needs --company and --role.")
        base = "_".join(x for x in (name, part(a.company), part(a.role)) if x)
        n, stem = 2, base
        while os.path.exists(os.path.join(a.out, base + ".docx")):
            base, n = f"{stem}_v{n}", n + 1
    docx = os.path.join(a.out, base + ".docx")
    CV(cv, theme, a.kind == "default").save(docx)
    to_pdf(docx, a.out)
    print(docx); print(docx[:-5] + ".pdf")
    if a.kind == "custom":
        same = all(os.path.exists(p) and sha(p) == h for p, h in defaults.items())
        print(f"default CV files unchanged: {same} ({len(defaults)} checked)")


main()
