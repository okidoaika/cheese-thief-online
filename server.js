'use strict';
/*
 * チーズは誰が食べた？ (Cheese Thief) オンライン版サーバー
 * - ルームコードを知っている人同士で遊ぶ WebSocket サーバー
 * - 4〜8人 (足りない分はボット追加可)
 * ルール概要:
 *  1人 = チーズドロボー、残り = ねぼすけ (6人以上で任意: おちょうしもの)
 *  各自ダイスを振り、出目 = 夜に起きる時刻 (1〜6時)
 *  夜: 時刻ごとに該当者が目を開ける。ドロボーは必ずチーズを盗む。
 *       1人だけ起きたねぼすけは他人のダイスを1つ覗ける。
 *       ドロボーが盗む瞬間を目撃したねぼすけは仲間(子分)になる (5人以上、目撃者複数の場合はドロボーが1人選ぶ)
 *  議論 -> 同時投票で最多票の人の役職を公開。当たればねぼすけ側、外せばドロボー側の勝ち。
 *  おちょうしものは最多票を集めると単独勝ち。
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const { WebSocketServer } = require('ws');

const PORT = process.env.PORT || 3000;
const PUBLIC_DIR = path.join(__dirname, 'public');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png' };

const server = http.createServer((req, res) => {
  let urlPath = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (urlPath === '/healthz') { res.writeHead(200); return res.end('ok'); }
  if (urlPath === '/') urlPath = '/index.html';
  const file = path.join(PUBLIC_DIR, urlPath);
  if (!file.startsWith(PUBLIC_DIR) || !fs.existsSync(file)) { res.writeHead(404); return res.end('not found'); }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
});

const wss = new WebSocketServer({ server });
const rooms = new Map();
let nextPlayerId = 1;

const CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
function makeCode() {
  let code;
  do { code = Array.from({ length: 4 }, () => CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)]).join(''); } while (rooms.has(code));
  return code;
}
const rnd = (n) => Math.floor(Math.random() * n);
const shuffle = (a) => { for (let i = a.length - 1; i > 0; i--) { const j = rnd(i + 1); [a[i], a[j]] = [a[j], a[i]]; } return a; };

function newRoom(code, hostId) {
  return {
    code, hostId, phase: 'lobby', // lobby | deal | night | follower | discussion | voting | result
    players: [], // {id,name,ws,bot,role,dice,follower,confirmed,vote,peekLog:[]}
    useOchoushimono: false,
    cheesePresent: true, stolenAtHour: null, witnesses: [],
    hour: 0, hourActed: new Set(), hourTimer: null, phaseTimer: null,
    discussionSec: 180, votes: new Map(), runoff: null, result: null,
    chatLog: [], nightPublicLog: [],
  };
}

function send(ws, obj) { if (ws && ws.readyState === 1) ws.send(JSON.stringify(obj)); }
function roomOf(ws) { return ws && ws._roomCode ? rooms.get(ws._roomCode) : null; }
function playerOf(ws, room) { return room ? room.players.find((p) => p.id === ws._playerId) : null; }

function broadcastState(room) {
  for (const p of room.players) if (!p.bot) send(p.ws, { type: 'state', state: publicState(room, p) });
}
function broadcastChat(room) {
  for (const p of room.players) if (!p.bot) send(p.ws, { type: 'chat', chatLog: room.chatLog.slice(-80) });
}
function pushChat(room, name, text, system = false) {
  room.chatLog.push({ name, text, system, at: Date.now() });
  if (room.chatLog.length > 200) room.chatLog.shift();
  broadcastChat(room);
}

function awakePlayers(room) { return room.players.filter((p) => p.dice === room.hour); }

function publicState(room, me) {
  const awake = room.phase === 'night' ? awakePlayers(room) : [];
  const iAmAwake = awake.some((p) => p.id === me.id);
  const coAwake = iAmAwake ? awake.filter((p) => p.id !== me.id).map((p) => ({ id: p.id, name: p.name })) : [];
  const soloSleepyhead = iAmAwake && awake.length === 1 && me.role === 'sleepyhead';
  const revealed = room.phase === 'result';
  return {
    code: room.code, phase: room.phase, isHost: room.hostId === me.id,
    useOchoushimono: room.useOchoushimono,
    players: room.players.map((p) => ({
      id: p.id, name: p.name, bot: p.bot, connected: p.bot || !!p.ws,
      confirmed: !!p.confirmed, hasVoted: room.votes.has(p.id),
      role: revealed ? p.role : undefined,
      dice: revealed ? p.dice : undefined,
      follower: revealed ? !!p.follower : undefined,
    })),
    me: {
      id: me.id, name: me.name,
      role: ['deal', 'night', 'follower', 'discussion', 'voting', 'result'].includes(room.phase) ? me.role : null,
      dice: ['deal', 'night', 'follower', 'discussion', 'voting', 'result'].includes(room.phase) ? me.dice : null,
      follower: !!me.follower, confirmed: !!me.confirmed,
      peekLog: me.peekLog || [], myVote: room.votes.get(me.id) || null,
    },
    night: room.phase === 'night' ? {
      hour: room.hour, iAmAwake, coAwake,
      cheesePresent: iAmAwake ? room.cheesePresent : null,
      canPeek: soloSleepyhead, iAmThief: iAmAwake && me.role === 'thief',
      acted: room.hourActed.has(me.id),
      peekChoices: soloSleepyhead ? room.players.filter((p) => p.id !== me.id).map((p) => ({ id: p.id, name: p.name })) : [],
    } : null,
    followerPick: room.phase === 'follower' && me.role === 'thief'
      ? { choices: room.witnesses.map((id) => { const p = room.players.find((x) => x.id === id); return { id, name: p ? p.name : '?' }; }) }
      : null,
    discussionSec: room.discussionSec,
    voting: room.phase === 'voting' ? {
      cast: room.votes.size, total: room.players.length,
      runoffTargets: room.runoff ? room.runoff.map((id) => { const p = room.players.find((x) => x.id === id); return { id, name: p ? p.name : '?' }; }) : null,
      choices: room.players.filter((p) => p.id !== me.id && (!room.runoff || room.runoff.includes(p.id))).map((p) => ({ id: p.id, name: p.name })),
    } : null,
    result: revealed ? room.result : null,
    stolenAtHour: revealed ? room.stolenAtHour : null,
  };
}

/* ---------------- ゲーム進行 ---------------- */

function startGame(room, useOchou) {
  const n = room.players.length;
  room.useOchoushimono = !!useOchou && n >= 6;
  const roles = ['thief'];
  if (room.useOchoushimono) roles.push('ochoushimono');
  while (roles.length < n) roles.push('sleepyhead');
  shuffle(roles);
  room.players.forEach((p, i) => {
    p.role = roles[i]; p.dice = 1 + rnd(6); p.follower = false;
    p.confirmed = p.bot; p.peekLog = [];
  });
  room.cheesePresent = true; room.stolenAtHour = null; room.witnesses = [];
  room.votes.clear(); room.runoff = null; room.result = null; room.phase = 'deal';
  pushChat(room, 'システム', '役職とダイスが配られました。自分のカードを確認してください。', true);
  broadcastState(room);
  if (room.players.every((p) => p.confirmed)) beginNight(room);
}

function beginNight(room) {
  room.phase = 'night'; room.hour = 0;
  pushChat(room, 'システム', '夜になりました。みんな目を閉じて…（画面の指示に従ってください）', true);
  advanceHour(room);
}

function advanceHour(room) {
  clearTimeout(room.hourTimer);
  room.hour += 1; room.hourActed = new Set();
  if (room.hour > 6) return endNight(room);
  broadcastState(room);
  // ボットの行動
  for (const p of awakePlayers(room)) {
    if (!p.bot) continue;
    setTimeout(() => {
      if (room.phase !== 'night' || room.hourActed.has(p.id)) return;
      if (p.role === 'thief') doSteal(room, p);
      else if (awakePlayers(room).length === 1) {
        const targets = room.players.filter((x) => x.id !== p.id);
        const t = targets[rnd(targets.length)];
        p.peekLog.push({ targetName: t.name, dice: t.dice });
      }
      room.hourActed.add(p.id); checkHourDone(room);
    }, 1200 + rnd(1500));
  }
  room.hourTimer = setTimeout(() => resolveHour(room), awakePlayers(room).length === 0 ? 4000 : 12000);
}

function resolveHour(room) {
  if (room.phase !== 'night') return;
  // ドロボーは必ず盗む (未実行なら自動実行)
  const thief = awakePlayers(room).find((p) => p.role === 'thief');
  if (thief && room.cheesePresent) doSteal(room, thief);
  advanceHour(room);
}

function checkHourDone(room) {
  const awake = awakePlayers(room);
  if (awake.length && awake.every((p) => room.hourActed.has(p.id))) {
    clearTimeout(room.hourTimer);
    room.hourTimer = setTimeout(() => advanceHour(room), 1200);
  }
  broadcastState(room);
}

function doSteal(room, thief) {
  if (!room.cheesePresent) return;
  room.cheesePresent = false; room.stolenAtHour = room.hour;
  room.witnesses = awakePlayers(room).filter((p) => p.id !== thief.id && p.role === 'sleepyhead').map((p) => p.id);
}

function endNight(room) {
  clearTimeout(room.hourTimer);
  // 仲間決定
  if (room.players.length >= 5 && room.witnesses.length === 1) {
    const w = room.players.find((p) => p.id === room.witnesses[0]);
    if (w) { w.follower = true; send(w.ws, { type: 'notice', text: 'チーズを盗むところを見てしまった…！ あなたはドロボーの仲間になりました。ドロボーをかばってください。' }); }
    return beginDiscussion(room);
  }
  if (room.players.length >= 5 && room.witnesses.length >= 2) {
    room.phase = 'follower';
    broadcastState(room);
    room.phaseTimer = setTimeout(() => {
      if (room.phase !== 'follower') return;
      pickFollower(room, room.witnesses[rnd(room.witnesses.length)]);
    }, 30000);
    // ボットのドロボーはランダムに選ぶ
    const thief = room.players.find((p) => p.role === 'thief');
    if (thief && thief.bot) setTimeout(() => room.phase === 'follower' && pickFollower(room, room.witnesses[rnd(room.witnesses.length)]), 2000);
    return;
  }
  beginDiscussion(room);
}

function pickFollower(room, targetId) {
  clearTimeout(room.phaseTimer);
  const w = room.players.find((p) => p.id === targetId);
  if (w) { w.follower = true; send(w.ws, { type: 'notice', text: 'ドロボーに仲間に誘われました…！ あなたはドロボーの仲間です。ドロボーをかばってください。' }); }
  beginDiscussion(room);
}

function beginDiscussion(room) {
  room.phase = 'discussion'; room.discussionSec = 180;
  pushChat(room, 'システム', '朝になりました。チーズが消えている…！ 3分間議論して、ドロボーを探してください。', true);
  broadcastState(room);
  clearInterval(room.phaseTimer);
  room.phaseTimer = setInterval(() => {
    room.discussionSec -= 1;
    if (room.discussionSec <= 0) { clearInterval(room.phaseTimer); beginVoting(room); }
    else if (room.discussionSec % 15 === 0) broadcastState(room);
  }, 1000);
  // ボットの雑談
  const botLines = ['わたしは3時に起きたけど、チーズはまだあったよ', 'わたしは5時に起きたらもう無かった…', 'なんか怪しい動きなかった？', 'わたしは1人で起きたから、こっそりダイス覗いたよ', 'うーん、誰だろう'];
  for (const b of room.players.filter((p) => p.bot)) {
    setTimeout(() => { if (room.phase === 'discussion') pushChat(room, b.name, botLines[rnd(botLines.length)]); }, 4000 + rnd(20000));
  }
}

function beginVoting(room) {
  clearInterval(room.phaseTimer);
  room.phase = 'voting'; room.votes.clear();
  pushChat(room, 'システム', '投票の時間です。チーズドロボーだと思う人を選んでください。', true);
  for (const b of room.players.filter((p) => p.bot)) {
    const targets = room.players.filter((x) => x.id !== b.id && (!room.runoff || room.runoff.includes(x.id)));
    // ドロボーのボットはねぼすけに投票、それ以外はランダム
    room.votes.set(b.id, targets[rnd(targets.length)].id);
  }
  broadcastState(room);
  if (room.votes.size >= room.players.length) tally(room);
}

function tally(room) {
  const counts = new Map();
  for (const targetId of room.votes.values()) counts.set(targetId, (counts.get(targetId) || 0) + 1);
  const max = Math.max(...counts.values());
  const top = [...counts.entries()].filter(([, c]) => c === max).map(([id]) => id);
  if (top.length > 1 && !room.runoff) {
    room.runoff = top;
    pushChat(room, 'システム', `同数票です。決選投票を行います（対象: ${top.map((id) => room.players.find((p) => p.id === id).name).join(' / ')}）`, true);
    beginVoting(room);
    return;
  }
  let votedId;
  if (top.length > 1) { // 決選でも同数 → ドロボー逃げ切り
    finish(room, null, counts, '決選投票でも同数となり、ドロボーは逃げ切りました。');
    return;
  }
  votedId = top[0];
  finish(room, votedId, counts, null);
}

function finish(room, votedId, counts, note) {
  room.phase = 'result';
  const voted = votedId ? room.players.find((p) => p.id === votedId) : null;
  const thief = room.players.find((p) => p.role === 'thief');
  let winner, reason;
  if (voted && voted.role === 'ochoushimono') { winner = 'ochoushimono'; reason = `${voted.name} は「おちょうしもの」でした。最多票を集めたので単独勝利！`; }
  else if (voted && voted.role === 'thief') { winner = 'sleepyheads'; reason = `${voted.name} がチーズドロボーでした。ねぼすけチームの勝利！`; }
  else { winner = 'thief'; reason = voted ? `${voted.name} はねぼすけでした…。チーズドロボー（${thief.name}）チームの勝利！` : `${note} チーズドロボー（${thief.name}）チームの勝利！`; }
  room.result = {
    winner, reason, votedName: voted ? voted.name : null,
    tally: [...counts.entries()].map(([id, c]) => ({ name: room.players.find((p) => p.id === id).name, count: c })),
  };
  pushChat(room, 'システム', reason, true);
  broadcastState(room);
}

/* ---------------- 接続処理 ---------------- */

const BOT_NAMES = ['モッツァ', 'チェダー', 'ゴーダ', 'カマン', 'パルミ', 'エメン', 'ブルー'];
function addBot(room) {
  const used = new Set(room.players.map((p) => p.name));
  const name = BOT_NAMES.find((n) => !used.has(n + '(bot)')) || `ボット${room.players.length}`;
  room.players.push({ id: nextPlayerId++, name: `${name}(bot)`, ws: null, bot: true, role: null, dice: null, follower: false, confirmed: true, peekLog: [] });
}

wss.on('connection', (ws) => {
  ws.on('message', (raw) => {
    let msg; try { msg = JSON.parse(raw); } catch { return; }
    const room = roomOf(ws);
    const me = playerOf(ws, room);
    try {
      switch (msg.type) {
        case 'create': {
          const code = makeCode();
          const id = nextPlayerId++;
          const r = newRoom(code, id);
          r.players.push({ id, name: String(msg.name || 'プレイヤー').slice(0, 16), ws, bot: false, role: null, dice: null, follower: false, confirmed: false, peekLog: [] });
          rooms.set(code, r);
          ws._roomCode = code; ws._playerId = id;
          send(ws, { type: 'joined', code, playerId: id });
          broadcastState(r);
          break;
        }
        case 'join': {
          const r = rooms.get(String(msg.code || '').toUpperCase().trim());
          if (!r) return send(ws, { type: 'error', text: 'そのルームコードの部屋が見つかりませんでした。' });
          if (r.phase !== 'lobby') return send(ws, { type: 'error', text: 'その部屋はすでに対戦中です。' });
          if (r.players.length >= 8) return send(ws, { type: 'error', text: 'その部屋は満員（8人）です。' });
          const id = nextPlayerId++;
          r.players.push({ id, name: String(msg.name || 'プレイヤー').slice(0, 16), ws, bot: false, role: null, dice: null, follower: false, confirmed: false, peekLog: [] });
          ws._roomCode = r.code; ws._playerId = id;
          send(ws, { type: 'joined', code: r.code, playerId: id });
          pushChat(r, 'システム', `${msg.name} さんが入室しました。`, true);
          broadcastState(r);
          break;
        }
        case 'addBot': if (room && me && room.hostId === me.id && room.phase === 'lobby' && room.players.length < 8) { addBot(room); broadcastState(room); } break;
        case 'removeBots': if (room && me && room.hostId === me.id && room.phase === 'lobby') { room.players = room.players.filter((p) => !p.bot); broadcastState(room); } break;
        case 'start': {
          if (!room || !me || room.hostId !== me.id || room.phase !== 'lobby') return;
          if (room.players.length < 4) return send(ws, { type: 'error', text: '4人以上必要です。ボットを追加して人数をそろえることもできます。' });
          startGame(room, msg.useOchoushimono);
          break;
        }
        case 'confirm': if (room && me && room.phase === 'deal') { me.confirmed = true; broadcastState(room); if (room.players.every((p) => p.confirmed)) beginNight(room); } break;
        case 'nightAction': {
          if (!room || !me || room.phase !== 'night' || me.dice !== room.hour || room.hourActed.has(me.id)) return;
          if (msg.action === 'steal' && me.role === 'thief') { doSteal(room, me); room.hourActed.add(me.id); }
          else if (msg.action === 'peek' && me.role === 'sleepyhead' && awakePlayers(room).length === 1) {
            const t = room.players.find((p) => p.id === msg.targetId);
            if (t) { me.peekLog.push({ targetName: t.name, dice: t.dice }); send(ws, { type: 'notice', text: `${t.name} のダイスは「${t.dice}」でした。` }); }
            room.hourActed.add(me.id);
          } else if (msg.action === 'done') { room.hourActed.add(me.id); }
          else return;
          checkHourDone(room);
          break;
        }
        case 'pickFollower': if (room && me && room.phase === 'follower' && me.role === 'thief' && room.witnesses.includes(msg.targetId)) pickFollower(room, msg.targetId); break;
        case 'chat': if (room && me && msg.text) pushChat(room, me.name, String(msg.text).slice(0, 200)); break;
        case 'skipDiscussion': if (room && me && room.phase === 'discussion' && room.hostId === me.id) beginVoting(room); break;
        case 'vote': {
          if (!room || !me || room.phase !== 'voting') return;
          const t = room.players.find((p) => p.id === msg.targetId);
          if (!t || t.id === me.id) return;
          if (room.runoff && !room.runoff.includes(t.id)) return;
          room.votes.set(me.id, t.id);
          broadcastState(room);
          if (room.votes.size >= room.players.length) tally(room);
          break;
        }
        case 'playAgain': if (room && me && room.hostId === me.id && room.phase === 'result') { room.phase = 'lobby'; room.players.forEach((p) => { p.role = null; p.dice = null; p.follower = false; p.confirmed = p.bot; p.peekLog = []; }); room.votes.clear(); room.runoff = null; room.result = null; broadcastState(room); } break;
      }
    } catch (e) { console.error(e); }
  });
  ws.on('close', () => {
    const room = roomOf(ws); const me = playerOf(ws, room);
    if (!room || !me) return;
    me.ws = null;
    if (room.phase === 'lobby') {
      room.players = room.players.filter((p) => p.id !== me.id);
      if (room.hostId === me.id && room.players.length) room.hostId = room.players.find((p) => !p.bot)?.id ?? room.players[0].id;
      if (!room.players.some((p) => !p.bot)) { clearTimeout(room.hourTimer); clearInterval(room.phaseTimer); rooms.delete(room.code); return; }
    }
    broadcastState(room);
  });
});

server.listen(PORT, () => console.log(`Cheese Thief Online listening on :${PORT}`));
