# Bollywood Mixers 🎶

A house-party game played over LAN. Teams hear a Bollywood song whose **Hindi vocals are replaced with English** while the original music stays, and they race to name the song.

## How a game works

- Guests split into **teams of about 5**. Each team joins the host's server from one phone.
- A game has **20 songs**. For each one, the host plays the English-vocal version.
- Teams type the song name in a chat, and **every message is timestamped**.
- A **20-second countdown** closes guessing.
- The host reviews the chat history and picks **1st, 2nd and 3rd**:

  | Place | Points |
  |---|---|
  | 1st | 3 |
  | 2nd | 2 |
  | 3rd | 0 |

- Chat order is the default ranking, but **the host has the final say**. AI-assisted suggestions help judge near-misses such as spelling slips, partial titles, or movie and lyric references. The song name is what counts, and small errors are fine.
- After 20 songs, the team with the **most points wins**.

## Status

- [x] Song shortlist: 40 songs + 1 demo → [`docs/song-shortlist.md`](docs/song-shortlist.md)
- [ ] Pick the final 20 and their running order
- [ ] Prepare the English-vocal clips (kept locally, never committed)
- [ ] Game server: teams, rounds, timestamps, countdown
- [ ] Judging and scoring, including AI suggestions
- [ ] UI (later)

## Open decisions

- **3rd place = 0 points** as specified. Confirm, or change to 1?
- **Tie for the overall win:** the tie-break rule is still to be decided.

## Repo notes

- `docs/` holds game design docs, starting with the song shortlist.
- `.ref/` holds a local copy of *Office Scribble*, used as the reference codebase. It is not tracked because it has its own git repo.
- Song audio is copyrighted and is **never committed**; `.gitignore` blocks common audio formats.
