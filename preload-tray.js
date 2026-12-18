// メニューバー（タスクトレイ）の小窓（renderer/tray.html）に、要る操作だけを公開する
// 承認・質問への答えは、メインの画面・受信箱と同じ処理（card:permission・card:answer・card:send）に渡る（main.js の tray: のハンドラ）
const { contextBridge, ipcRenderer } = require('electron');

async function call(channel, arg) {
  const r = await ipcRenderer.invoke(channel, arg);
  if (!r.ok) throw new Error(r.error);
  return r.data;
}

contextBridge.exposeInMainWorld('api', {
  language: ipcRenderer.sendSync('app:language'),
  platform: process.platform, // Mac はすりガラスの背景にする
  state: () => call('tray:state'),
  onState: (cb) => ipcRenderer.on('tray:changed', (_e, d) => cb(d)),
  answerPermission: (id, reqId, decision, message) => call('tray:permission', { id, reqId, decision, message }),
  answerQuestion: (id, reqId, answers) => call('tray:answer', { id, reqId, answers }),
  sendSpec: (id, message) => call('tray:spec', { id, message }),
  openMain: (id) => call('tray:openMain', { id: id || '' }),
  close: () => call('tray:close'),
});
