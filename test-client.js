'use strict';
// 4人分のWebSocketクライアントで1ゲーム通しプレイする自動テスト
const WebSocket = require('ws');
const URL = 'ws://localhost:3456';
let code = null, done = false;
const clients = [];

function makeClient(name, isHost) {
  const ws = new WebSocket(URL);
  const c = { name, ws, state: null, isHost, votedFor: null };
  ws.on('open', () => {
    if (isHost) ws.send(JSON.stringify({ type: 'create', name }));
    else ws.send(JSON.stringify({ type: 'join', name, code }));
  });
  ws.on('message', (raw) => {
    const msg = JSON.parse(raw);
    if (msg.type === 'joined') { c.id = msg.playerId; if (isHost) { code = msg.code; console.log('room code:', code); for (const n of ['B', 'C', 'D']) makeClient(n, false); } }
    if (msg.type === 'error') console.log(name, 'ERROR:', msg.text);
    if (msg.type !== 'state') return;
    const s = msg.state; c.state = s;
    setTimeout(() => act(c, s), 150);
  });
  clients.push(c);
  return c;
}

function act(c, s) {
  const send = (o) => c.ws.send(JSON.stringify(o));
  if (s.phase === 'lobby' && c.isHost && s.players.length === 4) send({ type: 'start', useOchoushimono: false });
  else if (s.phase === 'deal' && !s.me.confirmed) send({ type: 'confirm' });
  else if (s.phase === 'night' && s.night.iAmAwake && !s.night.acted) {
    if (s.night.iAmThief) send({ type: 'nightAction', action: 'steal' });
    else if (s.night.canPeek) send({ type: 'nightAction', action: 'peek', targetId: s.night.peekChoices[0].id });
    else send({ type: 'nightAction', action: 'done' });
  }
  else if (s.phase === 'follower' && s.followerPick) send({ type: 'pickFollower', targetId: s.followerPick.choices[0].id });
  else if (s.phase === 'discussion' && c.isHost) send({ type: 'skipDiscussion' });
  else if (s.phase === 'voting' && !s.me.myVote) {
    // 全員がドロボー以外の適当な相手…ではなく、テストでは「全員同じ人」に投票して決着を確認する
    const target = s.voting.choices[0];
    if (target) send({ type: 'vote', targetId: target.id });
  }
  else if (s.phase === 'result' && !done) {
    done = true;
    console.log('=== RESULT ===');
    console.log('winner:', s.result.winner);
    console.log('reason:', s.result.reason);
    console.log('stolenAtHour:', s.stolenAtHour);
    console.log('roles:', s.players.map((p) => `${p.name}=${p.role}/dice${p.dice}/follower:${p.follower}`).join(' | '));
    console.log('tally:', JSON.stringify(s.result.tally));
    const ok = !!s.result.winner && s.stolenAtHour >= 1 && s.stolenAtHour <= 6 && s.players.filter((p) => p.role === 'thief').length === 1;
    console.log(ok ? 'TEST PASS' : 'TEST FAIL');
    process.exit(ok ? 0 : 1);
  }
}

makeClient('A-host', true);
setTimeout(() => { console.log('TIMEOUT - states:', clients.map((c) => c.state && c.state.phase).join(',')); process.exit(2); }, 90000);
