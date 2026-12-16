"""Render the English hook lines (JSON) into a self-contained HTML page.

Usage: python tools/hooks/build_hooks_html.py [hooks.json] [output.html]
Defaults: media/Karaoke/english-hooks.json -> media/Karaoke/english-hooks.html

The JSON is {"not_captured": [titles], "songs": [song]}. Each song has title, film,
year, level (Demo|Easy|Medium|Hard), order (shortlist number, 0 for the demo),
singers, section, lines [{cue, singer, en, x?}] and optional notes. x = times sung.
"""
import html
import json
import pathlib
import re
import sys

KARAOKE = pathlib.Path(__file__).resolve().parents[2] / "media" / "Karaoke"
REQUIRED = ("title", "film", "year", "level", "order", "singers", "section", "lines")

CSS = """
:root{--bg:#fff8f0;--card:#fff;--ink:#2b1a12;--muted:#78645a;--line:#f0e0d2;--accent:#c2185b;--chip:#fbe9f0}
@media (prefers-color-scheme:dark){:root{--bg:#16100d;--card:#211915;--ink:#f6ece4;--muted:#b49e90;--line:#3b2d26;--accent:#ff5c9a;--chip:#3a1f2b}}
*{box-sizing:border-box}
body{margin:0;font:16px/1.5 system-ui,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;background:var(--bg);color:var(--ink)}
.top{background:linear-gradient(120deg,#6a0f3d,#c2185b 50%,#f57c00);color:#fff;padding:28px 20px 24px}
.top>div{max-width:980px;margin:0 auto}
.top h1{margin:0 0 6px;font-size:1.9rem;letter-spacing:.3px}
.top p{margin:4px 0;max-width:760px;opacity:.95}
main{max-width:980px;margin:0 auto;padding:0 16px 40px}
.toolbar{position:sticky;top:0;z-index:2;background:var(--bg);padding:12px 0;display:flex;gap:12px;align-items:center;border-bottom:1px solid var(--line)}
.toolbar input{flex:1;min-width:0;padding:10px 12px;border:1px solid var(--line);border-radius:10px;background:var(--card);color:var(--ink);font:inherit}
.toolbar span{color:var(--muted);font-size:.9rem;white-space:nowrap}
.howto{color:var(--muted);font-size:.92rem;margin:14px 0}
.howto strong{color:var(--ink)}
nav.index{margin:8px 0 18px}
nav.index ol{columns:3 230px;column-gap:24px;margin:0;padding-left:2.2em;font-size:.92rem}
nav.index li{break-inside:avoid;margin:2px 0}
nav.index li.demo{list-style:none;margin-left:-1.3em}
a{color:var(--accent);text-decoration:none}
a:hover{text-decoration:underline}
.songs{display:grid;gap:14px}
.song{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:16px 18px;scroll-margin-top:72px}
.song>header{display:flex;justify-content:space-between;align-items:baseline;gap:10px;flex-wrap:wrap}
.song h2{margin:0;font-size:1.22rem}
.num{color:var(--accent);margin-right:.1em;font-variant-numeric:tabular-nums}
.level{font-size:.75rem;font-weight:600;padding:1px 9px;border-radius:999px;border:1px solid currentColor;white-space:nowrap}
.level.easy{color:#2e7d32}.level.medium{color:#e65100}.level.hard{color:#c62828}.level.demo{color:var(--accent)}
@media (prefers-color-scheme:dark){.level.easy{color:#81c784}.level.medium{color:#ffb74d}.level.hard{color:#ef9a9a}}
.meta,.section{margin:3px 0;color:var(--muted);font-size:.92rem}
.section b{color:var(--ink);font-weight:600}
ol.lines{margin:12px 0 4px;padding-left:1.7em}
ol.lines li{margin:8px 0;padding-left:.2em}
ol.lines li::marker{color:var(--muted);font-variant-numeric:tabular-nums}
.en{display:block;font-size:1.1rem;font-weight:600}
.rep{display:inline-block;margin-left:.5em;font-size:.75rem;font-weight:700;color:var(--accent);background:var(--chip);border-radius:6px;padding:0 6px;vertical-align:2px}
.cue{display:block;color:var(--muted);font-size:.86rem}
.cue q{font-style:italic}
.notes{margin:12px 0 0;padding-top:8px;border-top:1px dashed var(--line);color:var(--muted);font-size:.88rem}
.actions{margin-top:10px}
button.copy{font:inherit;font-size:.85rem;padding:5px 12px;border-radius:8px;border:1px solid var(--accent);background:transparent;color:var(--accent);cursor:pointer}
button.copy:hover{background:var(--chip)}
footer{color:var(--muted);font-size:.85rem;margin-top:28px;border-top:1px solid var(--line);padding-top:12px}
.empty{color:var(--muted);text-align:center;padding:30px 0}
@media print{.toolbar,.actions,nav.index,.howto{display:none}.top{background:none;color:#000;padding:0 0 10px}.song{break-inside:avoid;border-color:#ccc}body{background:#fff;color:#000}}
"""

JS = """
const q=document.getElementById('q'),count=document.getElementById('count'),cards=[...document.querySelectorAll('.song')],empty=document.getElementById('empty');
function filter(){const t=q.value.trim().toLowerCase();let n=0;for(const c of cards){const hit=!t||c.dataset.search.includes(t);c.hidden=!hit;if(hit)n++;}count.textContent=n+' of '+cards.length+' songs';empty.hidden=n>0;}
q.addEventListener('input',filter);filter();
document.addEventListener('click',async e=>{const b=e.target.closest('button.copy');if(!b)return;
const text=[...b.closest('.song').querySelectorAll('ol.lines li')].map(li=>li.dataset.copy).join('\\n');
try{await navigator.clipboard.writeText(text);}catch{const ta=document.createElement('textarea');ta.value=text;document.body.appendChild(ta);ta.select();document.execCommand('copy');ta.remove();}
b.textContent='Copied \\u2713';setTimeout(()=>b.textContent='Copy English lines',1400);});
"""


def esc(s):
    return html.escape(str(s), quote=True)


def slug(s):
    return re.sub(r"[^a-z0-9]+", "-", s.lower()).strip("-")


def render_song(song, label):
    level = song["level"]
    lines_html = []
    copy_lines = []
    for line in song["lines"]:
        rep = int(line.get("x", 1))
        rep_html = f'<span class="rep" title="sung {rep} times">×{rep}</span>' if rep > 1 else ""
        copy_text = line["en"] + (f" (x{rep})" if rep > 1 else "")
        copy_lines.append(copy_text)
        lines_html.append(
            f'<li data-copy="{esc(copy_text)}"><span class="en" lang="en">{esc(line["en"])}{rep_html}</span>'
            f'<span class="cue">{esc(line["singer"])} · cue <q lang="hi-Latn">{esc(line["cue"])}</q></span></li>'
        )
    search = " ".join(
        [song["title"], song["film"], str(song["year"]), song["singers"], level]
        + [l["en"] for l in song["lines"]] + [l["cue"] for l in song["lines"]]
    ).lower()
    notes = f'<p class="notes">{esc(song["notes"])}</p>' if song.get("notes") else ""
    return f"""<article class="song" id="{slug(song['title'])}" data-search="{esc(search)}">
<header><h2><span class="num">{esc(label)}</span> {esc(song['title'])}</h2><span class="level {level.lower()}">{esc(level)}</span></header>
<p class="meta">{esc(song['film'])} ({song['year']}) · {esc(song['singers'])}</p>
<p class="section"><b>Hook:</b> {esc(song['section'])}</p>
<ol class="lines">
{chr(10).join(lines_html)}
</ol>
{notes}
<div class="actions"><button class="copy" type="button" aria-label="Copy the English lines of {esc(song['title'])}">Copy English lines</button></div>
</article>"""


def main():
    src = pathlib.Path(sys.argv[1]) if len(sys.argv) > 1 else KARAOKE / "english-hooks.json"
    out = pathlib.Path(sys.argv[2]) if len(sys.argv) > 2 else src.with_suffix(".html")
    data = json.loads(src.read_text(encoding="utf-8"))
    songs, not_captured = data["songs"], data.get("not_captured", [])
    for s in songs:
        missing = [k for k in REQUIRED if s.get(k) in (None, "", [])]
        bad = [i for i, l in enumerate(s.get("lines", []), 1) if not all(l.get(k) for k in ("cue", "singer", "en"))]
        if missing or bad:
            sys.exit(f"{s.get('title', '?')}: missing {', '.join(missing) or 'cue/singer/en in line ' + ', '.join(map(str, bad))}")
    demo = [s for s in songs if s["level"] == "Demo"]
    rest = sorted((s for s in songs if s["level"] != "Demo"), key=lambda s: (s["year"], s["order"]))
    ordered = [(s, "Demo") for s in demo] + [(s, f"{i}.") for i, s in enumerate(rest, 1)]

    index = "\n".join(
        ('<li class="demo">' if label == "Demo" else f'<li value="{label.rstrip(".")}">')
        + f'<a href="#{slug(s["title"])}">{"Demo: " if label == "Demo" else ""}{esc(s["title"])}</a> ({s["year"]})</li>'
        for s, label in ordered
    )
    cards = "\n".join(render_song(s, label) for s, label in ordered)
    n_lines = sum(len(s["lines"]) for s in songs)

    page = f"""<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Bollywood Mixers: English hook lines</title>
<style>{CSS}</style>
</head>
<body>
<header class="top"><div>
<h1>Bollywood Mixers: English hook lines</h1>
<p>The hook of every captured song, translated into English to be voiced over the original music. {len(songs)} songs (the demo plus {len(rest)} from the shortlist), {n_lines} lines.</p>
</div></header>
<main>
<div class="toolbar"><input id="q" type="search" placeholder="Search by song, film, year, singer or lyric…" aria-label="Search songs"><span id="count" aria-live="polite"></span></div>
<p class="howto"><strong>How to read a card.</strong> Each numbered line is a faithful English translation of one line of the song's hook, in the order it's sung, and close to its syllable count so it fits the tune. Under it are the original singer (a best guess where voices trade lines; pick a matching voice) and the <strong>cue</strong>: the opening words of the Hindi line it replaces, so you can line it up in the clip. <strong>×2</strong> means the line is sung twice. Songs are in release order; the level is from the shortlist.</p>
<nav class="index" aria-label="Songs"><ol>
{index}
</ol></nav>
<section class="songs">
{cards}
<p id="empty" class="empty" hidden>No song matches that search.</p>
</section>
<footer>
{f'<p>Not captured, so not included: {esc(", ".join(not_captured))}.</p>' if not_captured else ''}
<p>The English lines are our own translations of short hook excerpts, for a private party game. Cues give only the opening words of each Hindi line; no full lyrics are stored. Song audio and video are never committed to this repo.</p>
</footer>
</main>
<script>{JS}</script>
</body>
</html>
"""
    out.write_text(page, encoding="utf-8", newline="\n")
    print(f"wrote {out} ({len(songs)} songs, {n_lines} lines)")


if __name__ == "__main__":
    main()
