'use strict';

const { spawn } = require('node:child_process');
const path = require('node:path');

const PORT_BUSY_EXIT = 98;

function supervise({
  spawnProcess = spawn, now = Date.now, logger = console,
  parent = process, restartDelay = 500,
} = {}) {
  let child;
  let stopping = false;
  let restart;
  let crashes = [];

  function launch(autoResume) {
    if (stopping) return;
    try {
      child = spawnProcess(process.execPath, [path.join(__dirname, 'server.js')], {
        stdio: 'inherit',
        env: { ...process.env, KBC_AUTO_RESUME: autoResume ? '1' : '0' },
      });
      child.once('error', error => {
        logger.error(`Could not run the game server: ${error.message}`);
        stopping = true;
        parent.exitCode = 1;
      });
      child.once('exit', (code, signal) => {
        if (stopping) return;
        if (code === 0 || code === PORT_BUSY_EXIT || ['SIGINT', 'SIGTERM'].includes(signal)) {
          stopping = true;
          parent.exitCode = code === PORT_BUSY_EXIT ? PORT_BUSY_EXIT : 0;
          return;
        }
        crashes = crashes.filter(time => now() - time < 60000);
        crashes.push(now());
        if (crashes.length >= 5) {
          stopping = true;
          logger.error('The game server stopped after 5 crashes in 60 seconds. Run npm start to try again.');
          parent.exitCode = 1;
          return;
        }
        logger.warn('The game server crashed. Restarting and resuming the saved game…');
        restart = setTimeout(() => {
          try { launch(true); } catch (error) {
            stopping = true;
            logger.error(`Could not restart the game server: ${error.message}`);
            parent.exitCode = 1;
          }
        }, restartDelay);
      });
    } catch (error) {
      stopping = true;
      logger.error(`Could not run the game server: ${error.message}`);
      parent.exitCode = 1;
    }
  }

  function stop() {
    stopping = true;
    clearTimeout(restart);
    if (child && child.exitCode === null) child.kill('SIGINT');
  }

  for (const signal of ['SIGINT', 'SIGTERM']) parent.once(signal, stop);
  launch(false);
  return { stop };
}

module.exports = { supervise };

if (require.main === module) supervise();
