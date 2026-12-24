#!/usr/bin/env python3
"""Check cv.json (and its PDF) against wfa-master.md and the formatting rules.

usage: check_cv.py cv.json wfa-master.md [--pdf file.pdf] [--academic] [--png DIR]
ERROR = fix before delivery. WARN = look and decide. It proves that cited facts, names and numbers
exist in the master; whether the wording exaggerates a fact still needs a human-style read.
"""
import argparse, json, os, re, subprocess, sys, unicodedata

MONTHS = {m: i for i, m in enumerate("january february march april may june july august september october november december".split(), 1)}
WORDS = dict(zip("two three four five six seven eight nine ten eleven twelve".split(), map(str, range(2, 13))))
WORDS.update(twenty="20", thirty="30", forty="40", fifty="50", hundred="100", thousand="1000", doubled="2x", tripled="3x", halved="0.5x")
IRREG = "led built wrote taught spoke sold drew ran won grew cut set made began drove oversaw rewrote kept held gave brought sent met found took".split()
IRREG_BASE = "lead build write teach speak sell draw run win grow cut set make begin drive oversee rewrite keep hold give bring send meet find take".split()
WEAK = r"responsible for|duties included|hired to|tasked with|helped with|worked on|highly skilled|outstanding|various|several|etc\."
PERSONAL = r"\b(date of birth|born in|marital|married|religion|gender|male|female|years old|references available|nationality)\b"
errors, warns = [], []
err, warn = errors.append, warns.append


def norm(s):
    s = unicodedata.normalize("NFKC", s).lower().replace("\u2013", "-").replace("\u2019", "'")
    return re.sub(r"\s+", " ", s).strip()


def numbers(s):
    s = norm(s)
    out = {re.sub(r"[,.](?=\d{3}\b)", "", n) for n in re.findall(r"\d+(?:[.,]\d+)*", s)}
    return out | {v for w, v in WORDS.items() if re.search(rf"\b{w}\b", s)}


def read_master(path):
    ids, block = {}, None
    text = open(path, encoding="utf-8").read()
    usable = True
    for line in text.splitlines():
        if line.startswith("## "):
            usable = not re.match(r"## (Not for the CV|Confirmed not held|Missing details|Default CV)", line); block = None
        elif line.startswith("### "):
            block = line[4:].strip(); ids[block] = ""
        elif usable:
            m = re.match(r"\s*- \[([A-Z]+\d+(?:\.\d+)?)\]\s*(.+)", line)
            if m:
                ids[m[1]] = m[2]
            if block:
                ids[block] += "\n" + (m[2] if m else line)
    keep = re.split(r"(?m)^## (?:Not for the CV|Confirmed not held|Missing details|Default CV)", text)[0]
    return ids, norm(keep), text


def when(s):
    if not s:
        return None
    if norm(s) == "present":
        return (9999, 12)
    m = re.fullmatch(r"(?:(\w+) )?(\d{4})", s.replace("Expected ", "").strip())
    if not m or (m[1] and m[1].lower() not in MONTHS):
        err(f"date '{s}' is not 'Month YYYY', 'YYYY' or 'Present'"); return None
    return (int(m[2]), MONTHS.get((m[1] or "").lower(), 0))


def is_past(w):
    return w in IRREG or w.endswith("ed")


def main():
    a = argparse.ArgumentParser()
    a.add_argument("cv"); a.add_argument("master"); a.add_argument("--pdf"); a.add_argument("--png")
    a.add_argument("--academic", action="store_true")
    a = a.parse_args()
    cv = json.load(open(a.cv, encoding="utf-8"))
    ids, master, _ = read_master(a.master)
    in_master = lambda s: norm(s) in master

    def cited(text, src, where):
        bad = [i for i in src or [] if i not in ids]
        if not src or bad:
            err(f"{where}: " + (f"unknown fact id {bad}" if bad else "no src fact ids")); return
        missing = numbers(text) - numbers("\n".join(ids[i] for i in src))
        if missing:
            err(f"{where}: number {sorted(missing)} not in {src}: {text}")

    p = cv["personal"]
    for k in ("name", "jobTitle", "email", "phone", "location", "linkedin"):
        if p.get(k) and not in_master(p[k]):
            (warn if k == "jobTitle" else err)(f"personal.{k} '{p[k]}' is not in the master")
    for k in ("name", "email", "phone"):
        if not p.get(k):
            err(f"personal.{k} is missing")
    if p.get("photo"):
        warn("photo included: all three standards advise against it; tell the user")
    texts = []
    here = os.path.dirname(os.path.abspath(__file__))
    looks = json.load(open(os.path.join(here, "../assets/templates.json"), encoding="utf-8"))
    look = looks[cv.get("template", "classic")]
    look = {**looks[look["base"]], **look}
    if look.get("standard") and look["standard"] != cv.get("standard", "harvard").lower():
        err(f"template {cv['template']} belongs to {look['standard']}, but standard is {cv.get('standard')}")
    s = cv.get("summary")
    if s and not (any(x.startswith("summary:") for x in look["outline"]) or cv.get("showSummary")):
        print("note: this template has no summary, so it is left out of the CV"); s = None
    if s:
        if len(s["text"]) > 500:
            err(f"summary has {len(s['text'])} characters, limit 500")
        cited(s["text"], s.get("src"), "summary"); texts.append(s["text"])
    openers = []
    for sec in cv["sections"]:
        t = sec["type"]; last = None
        if not (sec.get("entries") or sec.get("items") or sec.get("groups")):
            err(f"empty section {t}")
        for e in sec.get("entries", []):
            eid = e.get("id"); block = norm(ids.get(eid, ""))
            if eid not in ids:
                err(f"entry '{e.get('org')}' has unknown id {eid}"); continue
            for k in ("org", "title", "location", "employmentType", "workMode", "start", "end", "date"):
                if e.get(k) and norm(e[k]) not in block:
                    err(f"{eid}.{k} '{e[k]}' differs from the master")
            end, start = when(e.get("end") or e.get("date")), when(e.get("start"))
            if start and end and start > end:
                err(f"{eid}: starts after it ends")
            key = (end or (0, 0), start or (0, 0))
            if last and key > last:
                err(f"{t}: {eid} breaks reverse chronological order")
            last = key
            for b in e.get("bullets", []):
                x = b["text"]; texts.append(x); cited(x, b.get("src"), eid)
                stray = [i for i in b.get("src", []) if not i.startswith(eid) and not i.startswith("K")]
                if stray:
                    warn(f"{eid}: bullet cites facts from another entry {stray}: {x}")
                if t == "education":
                    continue
                w = re.split(r"\W", norm(x))[0]; openers.append(w)
                if end and end != (9999, 12) and not is_past(w):
                    err(f"{eid}: finished role, bullet should open with a past-tense verb: {x}")
                if end == (9999, 12) and re.search(r"(ing|ly|s)$", w) and w not in ("process", "assess", "discuss", "address"):
                    warn(f"{eid}: does '{w}' open with an action verb? {x}")
        for g in sec.get("groups", []):
            for b in g["bullets"]:
                texts.append(b["text"]); cited(b["text"], b.get("src"), g["label"])
        for it in sec.get("items", []):
            for v in it.get("values", []):
                if isinstance(v, dict):
                    cited(v["text"], v.get("src"), f"{t} item"); warn(f"reworded skill, confirm it means the same: '{v['text']}' from {v.get('src')}")
                elif not in_master(v):
                    err(f"{t}: '{v}' is not in the master")
            if it.get("citation") and not in_master(it["citation"]):
                err(f"{t}: citation is not in the master: {it['citation'][:60]}")
            for k in ("name", "issuer", "level", "date", "credentialId"):
                if it.get(k) and not in_master(it[k]):
                    err(f"{t}: {k} '{it[k]}' is not in the master")
        if t in ("award", "certificate"):
            ds = [when(i.get("date")) or (0, 0) for i in sec["items"]]
            if ds != sorted(ds, reverse=True):
                err(f"{t}: not newest first")
    full = "\n".join(texts)
    for m in re.finditer(r"\b(I|me|my|mine|we|our|us)\b", full):
        if m[0] != "US":
            err(f"first-person word '{m[0]}'")
    if re.search(PERSONAL, full, re.I):
        err("personal detail or references line: " + re.search(PERSONAL, full, re.I)[0])
    for m in re.finditer(WEAK, full, re.I):
        warn(f"weak phrase '{m[0]}'")
    for x in re.findall(r"\[[^\]]*\]|\bTBD\b|\bXX+\b", full):
        err(f"placeholder {x}")
    for w in {w for w in openers if openers.count(w) > 2}:
        warn(f"'{w}' opens {openers.count(w)} bullets")
    ends = {x.rstrip()[-1:] == "." for sec in cv["sections"] for e in sec.get("entries", []) for x in [b["text"] for b in e.get("bullets", [])]}
    if len(ends) > 1:
        err("some bullets end with a period and others do not")

    if a.pdf:
        run = lambda *c: subprocess.run(c, capture_output=True, text=True, check=True).stdout
        n = int(re.search(r"Pages:\s+(\d+)", run("pdfinfo", a.pdf))[1])
        print(f"pages: {n}")
        if n > 2 and not (a.academic or look.get("academic")):
            err(f"{n} pages, maximum 2")
        txt = norm(run("pdftotext", "-layout", a.pdf, "-"))
        flat = txt.replace(" ", "")
        for sec in cv["sections"]:
            h = norm(sec.get("heading") or "")
            if h and n == 1 and h not in txt:
                err(f"heading '{h}' does not extract as whole words from the PDF")
        for x in texts + [p["name"], p["email"]]:
            if norm(x).replace(" ", "") not in flat and n == 1:
                err(f"text missing or split in the PDF: {x[:60]}")
        fonts = run("pdffonts", a.pdf).splitlines()[2:]
        if not fonts:
            err("PDF text is not selectable")
        sizes = [float(y) for y in re.findall(r'<word[^>]*yMin="[\d.]+"[^>]*yMax="([\d.]+)"', run("pdftotext", "-bbox", "-l", "1000", a.pdf, "-"))]
        last = run("pdftotext", "-layout", "-f", str(n), "-l", str(n), a.pdf, "-").strip().splitlines()
        print(f"lowest text at {max(sizes or [0]):.0f} pt; lines on last page: {len([l for l in last if l.strip()])}")
        if n == 2 and len(last) < 15:
            warn("page 2 is nearly empty: cut words to fit one page")
        if a.png:
            os.makedirs(a.png, exist_ok=True)
            out = os.path.join(a.png, os.path.basename(a.pdf)[:-4])
            run("pdftoppm", "-r", "80", "-png", a.pdf, out); print("page images:", out + "-*.png")
    for m in errors: print("ERROR", m)
    for m in warns: print("WARN ", m)
    print(f"{len(errors)} errors, {len(warns)} warnings")
    sys.exit(bool(errors))


main()
