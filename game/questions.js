'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { randomInt } = require('node:crypto');

const LADDER = [
  '1,000', '2,000', '3,000', '5,000', '10,000', '20,000', '40,000', '80,000',
  '1,60,000', '3,20,000', '6,40,000', '12,50,000', '25,00,000', '50,00,000',
  '75,00,000', '1 Crore', '2 Crore', '5 Crore', '7 Crore',
];

function parseQuestions(hooks, choices) {
  const byTitle = new Map((Array.isArray(choices?.songs) ? choices.songs : [])
    .filter(song => song && typeof song.title === 'string').map(song => [song.title, song]));
  const invalid = [];
  const ids = new Set();
  const songs = [];
  for (const song of Array.isArray(hooks?.songs) ? hooks.songs : []) {
    if (!song || typeof song !== 'object') continue;
    const options = byTitle.get(song.title);
    // Options also identify clipped songs whose caption metadata is still pending.
    if (!song.clip && !song.clip_no && !options) continue;
    if (!Number.isInteger(song.clip_no) || song.clip_no < 1 ||
        typeof song.title !== 'string' || !song.title.trim() ||
        typeof song.clip !== 'string' || path.basename(song.clip) !== song.clip || !/\.mp4$/i.test(song.clip) ||
        !Array.isArray(song.lines) || !song.lines.length ||
        !song.lines.every(line => line && typeof line.en === 'string' && line.en.trim()) ||
        !Array.isArray(options?.options) || options.options.length !== 4 ||
        !options.options.every(option => Array.isArray(option) && typeof option[0] === 'string' && option[0].trim()) ||
        !Number.isInteger(options.answer) || options.answer < 0 || options.answer > 3 ||
        !Number.isInteger(options.keep) || options.keep < 0 || options.keep > 3 || options.keep === options.answer ||
        typeof options.expert !== 'string' || !options.expert.trim() ||
        ids.has(String(song.clip_no))) {
      invalid.push(song.title || `clip ${song.clip_no ?? '?'}`);
      continue;
    }
    ids.add(String(song.clip_no));
    songs.push({
      id: String(song.clip_no),
      title: song.title,
      clipNo: song.clip_no,
      clip: song.clip,
      lines: song.lines.map(({ en, x }) => ({ en, ...(Number.isInteger(x) && x > 1 ? { x } : {}) })),
      options: options.options.map(option => option[0]),
      answer: options.answer,
      keep: options.keep,
      expert: options.expert,
    });
  }
  return { pool: songs.sort((a, b) => a.clipNo - b.clipNo), invalid };
}

function loadQuestions({ directory = path.join(__dirname, '..', 'media', 'Karaoke') } = {}) {
  try {
    const hooks = JSON.parse(fs.readFileSync(path.join(directory, 'english-hooks.json'), 'utf8'));
    const choices = JSON.parse(fs.readFileSync(path.join(directory, 'kbc-options.json'), 'utf8'));
    return parseQuestions(hooks, choices);
  } catch (error) {
    return { pool: [], invalid: [], error: `Could not load question data: ${error.message}` };
  }
}

function shuffleQuestions(songs) {
  for (let index = songs.length - 1; index > 0; index--) {
    const other = randomInt(index + 1);
    [songs[index], songs[other]] = [songs[other], songs[index]];
  }
  return songs;
}

module.exports = { LADDER, loadQuestions, parseQuestions, shuffleQuestions };
