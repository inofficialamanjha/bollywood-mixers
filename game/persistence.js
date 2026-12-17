'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');

function defaultDataDirectory() {
  return process.env.KBC_DATA_DIR ||
    path.join(process.env.LOCALAPPDATA || os.tmpdir(), 'KBC Bollywood');
}

function createStore({ directory = defaultDataDirectory(), logger = console, files = fs.promises } = {}) {
  const file = path.join(directory, 'game.json');
  const temporary = path.join(directory, `game.${process.pid}.tmp`);
  let writes = Promise.resolve();

  function read() {
    try {
      return JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (error) {
      if (error.code !== 'ENOENT') logger.error(`Could not read the saved game: ${error.message}`);
      return null;
    }
  }

  function write(snapshot) {
    const json = JSON.stringify(snapshot);
    writes = writes.then(async () => {
      await files.mkdir(directory, { recursive: true });
      for (let attempt = 0; ; attempt++) {
        try {
          await files.writeFile(temporary, json, { encoding: 'utf8', flush: true });
          await files.rename(temporary, file);
          return true;
        } catch (error) {
          if (!['EPERM', 'EBUSY'].includes(error.code) || attempt >= 5) throw error;
          await delay(30 * 2 ** attempt);
        }
      }
    }).catch(async error => {
      logger.error(`Could not save the game; play can continue: ${error.message}`);
      try { await files.unlink(temporary); } catch { /* Preserve the previous complete save. */ }
      return false;
    });
    return writes;
  }

  return { file, read, write, flush: () => writes };
}

module.exports = { createStore, defaultDataDirectory };
