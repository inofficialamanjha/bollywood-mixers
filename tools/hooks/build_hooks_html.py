"""Build the audience screen for the game clips from the English hook lines.

Usage: python tools/hooks/build_hooks_html.py [hooks.json] [output.html]
Defaults: media/Karaoke/english-hooks.json -> media/Karaoke/english-hooks.html

The JSON is {"not_captured": [titles], "songs": [song]}. Each song has title, film,
year, level (Demo|Easy|Medium|Hard), order (shortlist number, 0 for the demo),
singers, section, lines [{cue, singer, en, x?}] and optional notes. x = times sung.

A song with a game clip also has clip (the video's file name, next to the JSON) and
clip_no, and its lines are exactly the ones sung in that clip. The page shows only
those songs, one per slide as "Song <clip_no>", with nothing but the English lines,
so it never gives the answer away. Songs without a clip are kept as a reference.
"""
import html
import json
import pathlib
import re
import sys

KARAOKE = pathlib.Path(__file__).resolve().parents[2] / "media" / "Karaoke"
REQUIRED = ("title", "film", "year", "level", "order", "singers", "section", "lines")
VIDEO = {".mp4", ".m4v", ".mov", ".mkv", ".webm", ".avi"}
CLAUSE_END = re.compile(r"(?<=[,;:!?.—])\s+")

CSS = """
*{box-sizing:border-box}
html,body,main{height:100%}
body{margin:0;overflow:hidden;color:#fff;font:16px/1.25 system-ui,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;
background:radial-gradient(circle at 15% 10%,#c2185b 0,transparent 50%),radial-gradient(circle at 90% 95%,#f57c00 0,transparent 45%),#2a0a1c}
.slide{height:100%;display:flex;flex-direction:column;justify-content:center;align-items:center;text-align:center;padding:6vh 7vw 13vh}
.slide[hidden]{display:none}
.kicker{margin:0 0 4vh;color:#ffd54f;font-size:clamp(1rem,2.4vw,2.2rem);font-weight:700;letter-spacing:.18em;text-transform:uppercase}
.cover h1{margin:0;font-size:clamp(2.6rem,9vw,8rem);line-height:1.05;text-shadow:0 4px 30px rgba(0,0,0,.35)}
.sub{margin:3vh 0 0;font-size:clamp(1rem,2.2vw,1.8rem);opacity:.85}
.lines p{margin:0 0 .45em;font-size:clamp(1.5rem,min(4.6vw,8vh),5rem);font-weight:700;text-wrap:balance}
.lines.dense p{font-size:clamp(1.3rem,min(3.8vw,6.6vh),4.2rem)}
.c{display:inline-block}
.rep{display:inline-block;margin-left:.35em;padding:0 .3em;border-radius:.25em;background:rgba(255,255,255,.16);color:#ffd54f;font-size:.55em;vertical-align:.25em}
.controls{position:fixed;left:0;right:0;bottom:3vh;display:flex;justify-content:center;gap:18px;opacity:.3;transition:opacity .2s}
.controls:hover,.controls:focus-within{opacity:1}
.controls button{width:2.4em;height:2.4em;border-radius:50%;border:1px solid rgba(255,255,255,.5);background:rgba(0,0,0,.25);color:#fff;font:inherit;font-size:1.5rem;line-height:1;cursor:pointer}
.controls button:disabled{opacity:.3;cursor:default}
"""

JS = """
const slides=[...document.querySelectorAll('.slide')],prev=document.getElementById('prev'),next=document.getElementById('next');
let cur=-1,digits='',timer=0;
function show(n){n=Math.max(0,Math.min(slides.length-1,n));if(n===cur)return;cur=n;
slides.forEach((s,k)=>{s.hidden=k!==n;});prev.disabled=n===0;next.disabled=n===slides.length-1;
try{history.replaceState(null,'','#'+slides[n].id);}catch{}}
function find(id){return slides.findIndex(s=>s.id===id);}
function fromHash(){const k=find(decodeURIComponent(location.hash.slice(1)));show(k<0?0:k);}
function jump(){const v=Number(digits);digits='';const k=v===0?0:find('song-'+v);if(k>=0)show(k);}
addEventListener('keydown',e=>{if(e.ctrlKey||e.altKey||e.metaKey)return;const key=e.key;
if(/^[0-9]$/.test(key)){digits+=key;clearTimeout(timer);timer=setTimeout(jump,700);return;}
if(key==='Enter'&&digits){clearTimeout(timer);e.preventDefault();jump();return;}
const step={ArrowRight:1,ArrowDown:1,PageDown:1,' ':1,Enter:1,ArrowLeft:-1,ArrowUp:-1,PageUp:-1,Backspace:-1}[key];
if(step){e.preventDefault();show(cur+step);}
else if(key==='Home'){e.preventDefault();show(0);}
else if(key==='End'){e.preventDefault();show(slides.length-1);}});
prev.addEventListener('click',()=>{show(cur-1);prev.blur();});
next.addEventListener('click',()=>{show(cur+1);next.blur();});
addEventListener('hashchange',fromHash);fromHash();
"""


def esc(s):
    return html.escape(str(s), quote=True)


def clauses(text):
    """Keep each clause together, so a long line wraps after a comma, dash or sentence."""
    parts = CLAUSE_END.split(text)
    return " ".join(f'<span class="c">{esc(p)}</span>' for p in parts) if len(parts) > 1 else esc(text)


def render_slide(song):
    n = song["clip_no"]
    lines = []
    for line in song["lines"]:
        rep = int(line.get("x", 1))
        rep_html = f'<span class="rep" title="sung {rep} times">×{rep}</span>' if rep > 1 else ""
        lines.append(f"<p>{clauses(line['en'])}{rep_html}</p>")
    # Many or long lines get a smaller size so the whole clip fits on one screen.
    dense = len(song["lines"]) > 4 or max(len(l["en"]) for l in song["lines"]) > 42
    cls = "lines dense" if dense else "lines"
    return (
        f'<section class="slide" id="song-{n}" aria-label="Song {n}" hidden>\n'
        f'<p class="kicker">Song {n}</p>\n<div class="{cls}" lang="en">\n'
        + "\n".join(lines)
        + "\n</div>\n</section>"
    )


def main():
    for stream in (sys.stdout, sys.stderr):
        if hasattr(stream, "reconfigure"):
            stream.reconfigure(errors="backslashreplace")
    src = pathlib.Path(sys.argv[1]) if len(sys.argv) > 1 else KARAOKE / "english-hooks.json"
    out = pathlib.Path(sys.argv[2]) if len(sys.argv) > 2 else src.with_suffix(".html")
    songs = json.loads(src.read_text(encoding="utf-8"))["songs"]
    for s in songs:
        missing = [k for k in REQUIRED if s.get(k) in (None, "", [])]
        bad = [i for i, l in enumerate(s.get("lines", []), 1) if not all(l.get(k) for k in ("cue", "singer", "en"))]
        if missing or bad:
            sys.exit(f"{s.get('title', '?')}: missing {', '.join(missing) or 'cue/singer/en in line ' + ', '.join(map(str, bad))}")

    clips = [s for s in songs if s.get("clip")]
    wrong = [s["title"] for s in clips if type(s.get("clip_no")) is not int or s["clip_no"] < 1]
    if wrong:
        sys.exit(f"clip_no must be a whole number from 1 up: {', '.join(wrong)}")
    nos = [s["clip_no"] for s in clips]
    dupes = sorted({n for n in nos if nos.count(n) > 1})
    if dupes:
        sys.exit(f"clip_no used more than once: {', '.join(map(str, dupes))}")
    clips.sort(key=lambda s: s["clip_no"])

    folder = src.parent
    for s in clips:
        if not (folder / s["clip"]).is_file():
            print(f"warning: {s['title']}: no clip named {s['clip']} in {folder}", file=sys.stderr)
    used = {s["clip"].casefold() for s in clips}
    waiting = sorted(p.name for p in folder.iterdir() if p.suffix.lower() in VIDEO and p.name.casefold() not in used)

    count = f"{len(clips)} song{'' if len(clips) == 1 else 's'}"
    slides = "\n".join(render_slide(s) for s in clips)
    page = f"""<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Bollywood Mixers: guess the song</title>
<style>{CSS}</style>
</head>
<body>
<main>
<section class="slide cover" id="start" aria-label="Start">
<p class="kicker">Bollywood Mixers</p>
<h1>Guess the song!</h1>
<p class="sub">{count} · press → to start</p>
</section>
{slides}
</main>
<nav class="controls" aria-label="Songs">
<button type="button" id="prev" aria-label="Previous">‹</button>
<button type="button" id="next" aria-label="Next">›</button>
</nav>
<script>{JS}</script>
</body>
</html>
"""
    out.write_text(page, encoding="utf-8", newline="\n")
    print(f"wrote {out} ({count})")
    for s in clips:
        print(f"  Song {s['clip_no']}: {s['title']} ({s['clip']})")
    if waiting:
        print(f"clips with no lines yet: {', '.join(waiting)}")


if __name__ == "__main__":
    main()
