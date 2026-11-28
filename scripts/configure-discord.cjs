const fs = require('node:fs');
const path = require('node:path');

const [applicationId] = process.argv.slice(2);
if (!applicationId || !/^\d{17,20}$/.test(applicationId) || process.argv.length !== 3) {
  console.error('Usage: npm run discord:configure -- YOUR_APPLICATION_ID');
  process.exit(1);
}

const configPath = path.join(__dirname, '../electron/discord-config.json');
fs.writeFileSync(configPath, JSON.stringify({ applicationId }, null, 2) + '\n');
console.log('Saved the shared Discord Application ID in electron/discord-config.json.');
