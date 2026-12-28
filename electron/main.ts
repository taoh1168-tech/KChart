import { app, BrowserWindow } from 'electron';
import { closeStore, startApp } from './app.js';

app.whenReady().then(() => {
  startApp();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      startApp();
    }
  });
});

app.on('before-quit', () => {
  closeStore();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
