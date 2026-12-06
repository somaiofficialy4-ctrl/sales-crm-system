import { createApp } from './app';
import { openDatabase } from './database/index';

process.umask(0o077);

const db = openDatabase('data/studio.sqlite');
const app = createApp(db);

const server = app.listen(3000, '127.0.0.1', () => {
  console.log('API ready: http://127.0.0.1:3000');
});

function shutdown() {
  server.close(() => {
    db.close();
    process.exit(0);
  });
}

process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);
