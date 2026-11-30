// Smoke test: boots the browser under Xvfb, drives it, takes screenshots. Not shipped.
const { app } = require('electron');
app.setPath('userData', '/tmp/shpak-smoke');
const main = require('../src/main.js');
const { execSync } = require('child_process');
const wait = (ms) => new Promise(r => setTimeout(r, ms));
const shot = (n) => execSync(`import -window root /tmp/shot-${n}.png`);
app.whenReady().then(async () => {
  await wait(2500);
  const { store } = main;
  store.addBookmarks([{ url: 'https://github.com/001masonik', title: 'GitHub', folder: '' }, { url: 'https://youtube.com', title: 'YouTube', folder: 'Media' }]);
  main.runCommand('new-tab'); await wait(1200);
  shot('dim-newtab');
  main.runCommand('settings'); await wait(1500);
  console.log('tabs', main.serialize().tabs.map(t => t.title + '|' + t.url).join(' ; '));
  shot('dim-settings');
  store.setSetting('theme', 'light'); await wait(1200);
  shot('light-settings');
  main.runCommand('navigate', 'data:text/html,<title>Page</title><h1 style="font-family:sans-serif">Hello</h1>'); await wait(1200);
  console.log('after nav from settings', main.serialize().tabs.map(t => t.title).join(' ; '));
  main.runCommand('palette'); await wait(800); shot('light-palette'); main.runCommand('palette');
  store.setSetting('theme', 'dark'); main.runCommand('downloads'); await wait(1200); shot('dark-downloads');
  store.setSetting('theme', 'dim'); await wait(300);
  app.quit();
});
