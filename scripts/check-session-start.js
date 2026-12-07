require('dotenv').config({ quiet: true });

async function main() {
  const [, , chargerId, uid] = process.argv;
  if (!/^[a-zA-Z0-9_-]{1,120}$/.test(chargerId || '') || !/^[a-zA-Z0-9-]{4,64}$/.test(uid || '')) {
    throw new Error('Cú pháp: npm run check:session-start -- <ID trụ> <UID RFID>');
  }
  const { db } = require('../src/config/firebase');
  try {
    const { checkStart } = require('../src/services/deviceSessions');
    const result = await checkStart(chargerId, uid.toUpperCase());
    console.log(JSON.stringify({ chargerId, ...result }, null, 2));
  } finally {
    await db.terminate();
  }
}

main().catch(error => {
  console.error(error.status ? `HTTP ${error.status} - ${error.message}` : error.message);
  process.exitCode = 1;
});
