"""Build the host's KBC outline: each clip's English lines with its four options,
the Expert Advice and the two options left after 50:50.

Usage: python tools/hooks/build_outline_html.py
Reads media/Karaoke/english-hooks.json (songs with a clip, by clip_no) and
media/Karaoke/kbc-options.json, and writes media/Karaoke/Outline.html.

kbc-options.json is {"songs": [{title, options, answer, keep, expert}]}: title matches
english-hooks.json, options are four [song, film, year], answer is the index of the
right one, keep is the index of the wrong one that survives 50:50, and expert is the
Expert Advice, which always names the film. The page shows the answers, so it is for
the host only.
"""
import html
import json
import pathlib
import sys

KARAOKE = pathlib.Path(__file__).resolve().parents[2] / "media" / "Karaoke"
LETTERS = "ABCD"

CSS = """
*{box-sizing:border-box}
body{margin:0;color:#fff;font:16px/1.4 system-ui,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;
background:radial-gradient(circle at 50% 0,#3b1d8f 0,transparent 60%),#0b0630}
header,main{max-width:1000px;margin:0 auto;padding:0 20px}
header{padding-top:32px;text-align:center}
h1{margin:0;color:#ffd54f;font-size:2.2rem;letter-spacing:.06em}
header p{margin:.4em 0 0;opacity:.8}
.song{margin:28px 0;padding:22px 24px;border:1px solid #6d5bd0;border-radius:16px;background:rgba(255,255,255,.05);break-inside:avoid}
.song h2{margin:0 0 12px;color:#ffd54f;font-size:1.1rem;letter-spacing:.16em;text-transform:uppercase}
.lines p{margin:0 0 .2em;font-size:1.15rem;font-weight:600}
.rep{margin-left:.35em;padding:0 .3em;border-radius:.25em;background:rgba(255,255,255,.16);color:#ffd54f;font-size:.8em}
.options{display:grid;grid-template-columns:1fr 1fr;gap:10px;margin:18px 0}
.opt{display:flex;gap:.6em;align-items:baseline;padding:10px 18px;border:2px solid #8f7ce8;border-radius:999px;background:linear-gradient(#1c1260,#120a45)}
.opt b{color:#ffd54f}
.opt small{margin-left:auto;padding-left:.6em;opacity:.65;white-space:nowrap}
.opt.right{border-color:#3ddc84;background:linear-gradient(#0f5c35,#0a3f25)}
.opt.right b{color:#fff}
dl{display:grid;grid-template-columns:max-content 1fr;gap:6px 16px;margin:0}
dt{color:#ffd54f;font-weight:700}
dd{margin:0}
@media (max-width:640px){.options{grid-template-columns:1fr}}
@media print{body{background:#fff;color:#000}.song{border-color:#999;background:none}.opt{background:none;border-color:#999}.opt.right{background:#d9f7e6}.song h2,dt,.opt b,h1,.rep{color:#000}}
"""


def esc(s):
    return html.escape(str(s), quote=True)


def option_label(opt):
    song, film, year = opt
    return f"{esc(song)}<small>{esc(film)}, {year}</small>"


def check(kbc, song):
    title = song["title"]
    opts = kbc.get("options", [])
    if len(opts) != 4 or not all(isinstance(o, list) and len(o) == 3 for o in opts):
        return "needs four options, each [song, film, year]"
    if len({o[0].casefold() for o in opts}) != 4:
        return "has the same option twice"
    a, k = kbc.get("answer"), kbc.get("keep")
    if a not in range(4) or k not in range(4) or a == k:
        return "answer and keep must be two different indexes from 0 to 3"
    if opts[a] != [title, song["film"], song["year"]]:
        return f"answer {opts[a]} doesn't match {[title, song['film'], song['year']]}"
    if song["film"].casefold() not in kbc.get("expert", "").casefold():
        return "Expert Advice must name the film"
    return None


def render(song, kbc):
    n, opts, a, k = song["clip_no"], kbc["options"], kbc["answer"], kbc["keep"]
    lines = []
    for line in song["lines"]:
        rep = int(line.get("x", 1))
        chip = f'<span class="rep">×{rep}</span>' if rep > 1 else ""
        lines.append(f"<p>{esc(line['en'])}{chip}</p>")
    cells = "\n".join(
        f'<div class="opt{" right" if i == a else ""}"><b>{LETTERS[i]}</b> {option_label(o)}</div>'
        for i, o in enumerate(opts)
    )
    left = " · ".join(f"{LETTERS[i]}: {esc(opts[i][0])}" for i in sorted((a, k)))
    return f"""<section class="song" id="song-{n}">
<h2>Song {n}</h2>
<div class="lines" lang="en">
{chr(10).join(lines)}
</div>
<div class="options">
{cells}
</div>
<dl>
<dt>Answer</dt><dd>{LETTERS[a]}: {esc(opts[a][0])}</dd>
<dt>After 50:50</dt><dd>{left}</dd>
<dt>Expert Advice</dt><dd>{esc(kbc["expert"])}</dd>
</dl>
</section>"""


def main():
    for stream in (sys.stdout, sys.stderr):
        if hasattr(stream, "reconfigure"):
            stream.reconfigure(errors="backslashreplace")
    songs = json.loads((KARAOKE / "english-hooks.json").read_text(encoding="utf-8"))["songs"]
    kbc = {s["title"]: s for s in json.loads((KARAOKE / "kbc-options.json").read_text(encoding="utf-8"))["songs"]}
    by_title = {s["title"]: s for s in songs}
    unknown = sorted(set(kbc) - set(by_title))
    if unknown:
        sys.exit(f"kbc-options.json has songs not in english-hooks.json: {', '.join(unknown)}")
    errors = [f"{t}: {e}" for t, k in kbc.items() if (e := check(k, by_title[t]))]
    if errors:
        sys.exit("\n".join(errors))

    clips = sorted((s for s in songs if s.get("clip")), key=lambda s: s["clip_no"])
    no_options = [s["title"] for s in clips if s["title"] not in kbc]
    if no_options:
        sys.exit(f"no options yet for: {', '.join(no_options)}")
    waiting = [t for t in kbc if not by_title[t].get("clip")]

    count = f"{len(clips)} song{'' if len(clips) == 1 else 's'}"
    body = "\n".join(render(s, kbc[s["title"]]) for s in clips)
    page = f"""<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Bollywood Mixers: KBC outline (host only)</title>
<style>{CSS}</style>
</head>
<body>
<header>
<h1>KBC for Bollywood: outline</h1>
<p>Host only, as it shows the answers · {count}</p>
</header>
<main>
{body}
</main>
</body>
</html>
"""
    out = KARAOKE / "Outline.html"
    out.write_text(page, encoding="utf-8", newline="\n")
    print(f"wrote {out} ({count})")
    if waiting:
        print(f"options ready, waiting for clip lines: {', '.join(waiting)}")


if __name__ == "__main__":
    main()
