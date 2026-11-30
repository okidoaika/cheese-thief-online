'use strict';
const $ = (id) => document.getElementById(id);
const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
let ws = null, myId = null, roomCode = null, lastState = null;

function connect(onOpen) {
  ws = new WebSocket(`${proto}//${location.host}`);
  ws.onopen = onOpen;
  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.type === 'joined') { myId = msg.playerId; roomCode = msg.code; onJoined(); }
    else if (msg.type === 'state') { lastState = msg.state; render(msg.state); }
    else if (msg.type === 'chat') renderChat(msg.chatLog);
    else if (msg.type === 'error') { $('homeError').textContent = msg.text; $('gameError').textContent = msg.text; }
    else if (msg.type === 'notice') { $('notice').textContent = msg.text; alert(msg.text); }
  };
  ws.onclose = () => { $('gameError').textContent = 'サーバーとの接続が切れました。ページを再読み込みしてください。'; };
}
const send = (obj) => ws && ws.readyState === 1 && ws.send(JSON.stringify(obj));

function onJoined() {
  $('roomInfo').classList.remove('hidden');
  $('roomCode').textContent = roomCode;
  $('chatBox').classList.remove('hidden');
  const url = new URL(location.href); url.searchParams.set('room', roomCode);
  history.replaceState(null, '', url);
}
$('copyLinkBtn').onclick = () => {
  const url = new URL(location.href); url.searchParams.set('room', roomCode);
  navigator.clipboard.writeText(url.toString()).then(() => { $('notice').textContent = '招待リンクをコピーしました。このURLを友だちに送ってください。'; });
};

$('createBtn').onclick = () => {
  const name = $('nameInput').value.trim(); if (!name) { $('homeError').textContent = '名前を入力してください。'; return; }
  localStorage.setItem('ct_name', name);
  connect(() => send({ type: 'create', name }));
};
$('joinBtn').onclick = () => {
  const name = $('nameInput').value.trim(); const code = $('codeInput').value.trim().toUpperCase();
  if (!name) { $('homeError').textContent = '名前を入力してください。'; return; }
  if (!code) { $('homeError').textContent = 'ルームコードを入力してください。'; return; }
  localStorage.setItem('ct_name', name);
  connect(() => send({ type: 'join', name, code }));
};

// 招待リンク (?room=XXXX) で開いたらコードを自動入力
const params = new URLSearchParams(location.search);
if (params.get('room')) $('codeInput').value = params.get('room').toUpperCase();
$('nameInput').value = localStorage.getItem('ct_name') || '';

const VIEWS = ['home', 'lobby', 'deal', 'night', 'follower', 'discussion', 'voting', 'result'];
function show(view) { for (const v of VIEWS) $('view-' + v).classList.toggle('hidden', v !== view); }

const ROLE_LABEL = { thief: '🧀 チーズドロボー', sleepyhead: '💤 ねぼすけ', ochoushimono: '🎭 おちょうしもの' };

function render(s) {
  $('gameError').textContent = '';
  if (s.phase === 'lobby') {
    show('lobby');
    $('playerList').innerHTML = s.players.map((p) => `<li>${p.bot ? '🤖' : '🐭'} ${escapeHtml(p.name)} ${p.id === s.me.id ? '（あなた）' : ''} ${s.players[0] && p.id === s.players[0].id ? '' : ''}${!p.connected ? '（切断中）' : ''}</li>`).join('') + `<li class="hint">${s.players.length} / 8人（4人から開始できます）</li>`;
    $('hostControls').classList.toggle('hidden', !s.isHost);
    $('waitHost').classList.toggle('hidden', s.isHost);
    return;
  }
  if (s.phase === 'deal') {
    show('deal');
    $('roleCard').textContent = ROLE_LABEL[s.me.role] || s.me.role;
    if (s.me.follower) $('roleCard').textContent += '（仲間）';
    $('diceInfo').textContent = `🎲 あなたのダイス： ${s.me.dice}（${s.me.dice}時に起きます）`;
    const done = s.players.filter((p) => p.confirmed).length;
    $('confirmWait').textContent = `確認済み ${done} / ${s.players.length}人。全員が確認すると夜が始まります。`;
    $('confirmBtn').disabled = s.me.confirmed;
    return;
  }
  if (s.phase === 'night') {
    show('night');
    const n = s.night;
    $('nightTitle').textContent = `🌙 夜 — 現在 ${n.hour}時`;
    $('sleepView').classList.toggle('hidden', n.iAmAwake);
    $('wakeView').classList.toggle('hidden', !n.iAmAwake);
    $('sleepHour').textContent = `司会「${n.hour}時です」。あなたは ${s.me.dice}時に起きます。`;
    if (n.iAmAwake) {
      $('wakeHour').textContent = `👀 ${n.hour}時 — 目を開けました`;
      $('coAwakeInfo').textContent = n.coAwake.length ? `一緒に起きている人： ${n.coAwake.map((p) => p.name).join('、')}` : '起きているのはあなただけです。';
      $('cheeseInfo').textContent = n.cheesePresent ? '🧀 チーズはまだあります' : 'チーズはもうありません…！';
      $('thiefAction').classList.toggle('hidden', !(n.iAmThief && n.cheesePresent && !n.acted));
      if (n.iAmThief && !n.cheesePresent) $('thiefAction').classList.add('hidden');
      const showPeek = n.canPeek && !n.acted;
      $('peekAction').classList.toggle('hidden', !showPeek);
      if (showPeek) {
        $('peekChoices').innerHTML = '';
        for (const c of n.peekChoices) {
          const b = document.createElement('button');
          b.textContent = `${c.name} のダイスを覗く`;
          b.onclick = () => send({ type: 'nightAction', action: 'peek', targetId: c.id });
          $('peekChoices').appendChild(b);
        }
      }
      const showMulti = !n.iAmThief && !n.canPeek && !n.acted;
      $('multiAction').classList.toggle('hidden', !showMulti);
      if (n.acted) { $('thiefAction').classList.add('hidden'); $('peekAction').classList.add('hidden'); $('multiAction').classList.add('hidden'); $('peekResult').textContent = '行動しました。目を閉じて次の時刻を待ちます。'; }
      else $('peekResult').textContent = '';
    }
    $('myPeekLog').textContent = s.me.peekLog.length ? '🔍 覗いた記録\n' + s.me.peekLog.map((l) => `${l.targetName} のダイスは ${l.dice}`).join('\n') : '';
    return;
  }
  if (s.phase === 'follower') {
    show('follower');
    if (s.followerPick) {
      $('followerText').textContent = 'チーズを盗むところを目撃されました。目撃者の中から仲間にする人を1人選んでください。';
      $('followerChoices').innerHTML = '';
      for (const c of s.followerPick.choices) {
        const b = document.createElement('button');
        b.textContent = `${c.name} を仲間にする`;
        b.onclick = () => send({ type: 'pickFollower', targetId: c.id });
        $('followerChoices').appendChild(b);
      }
    } else {
      $('followerText').textContent = 'ドロボーが仲間を選んでいます…';
      $('followerChoices').innerHTML = '';
    }
    return;
  }
  if (s.phase === 'discussion') {
    show('discussion');
    const m = Math.floor(s.discussionSec / 60), sec = String(s.discussionSec % 60).padStart(2, '0');
    $('discTimer').textContent = `${m}:${sec}`;
    let info = `あなたの役職： ${ROLE_LABEL[s.me.role]}${s.me.follower ? '（ドロボーの仲間）' : ''} ／ ダイス： ${s.me.dice}時`;
    if (s.me.peekLog.length) info += '\n覗いた記録： ' + s.me.peekLog.map((l) => `${l.targetName}=${l.dice}`).join('、');
    $('discInfo').innerText = info;
    $('skipDiscBtn').classList.toggle('hidden', !s.isHost);
    return;
  }
  if (s.phase === 'voting') {
    show('voting');
    const v = s.voting;
    $('voteInfo').textContent = v.runoffTargets ? `決選投票です。対象： ${v.runoffTargets.map((t) => t.name).join(' / ')}` : 'チーズドロボーだと思う人を1人選んでください。';
    $('voteChoices').innerHTML = '';
    for (const c of v.choices) {
      const b = document.createElement('button');
      b.textContent = c.name;
      if (s.me.myVote === c.id) b.classList.add('selected');
      b.onclick = () => send({ type: 'vote', targetId: c.id });
      $('voteChoices').appendChild(b);
    }
    $('voteWait').textContent = `投票済み ${v.cast} / ${v.total}人`;
    return;
  }
  if (s.phase === 'result') {
    show('result');
    const r = s.result;
    const winLabel = { sleepyheads: '💤 ねぼすけチームの勝利', thief: '🧀 ドロボーチームの勝利', ochoushimono: '🎭 おちょうしものの単独勝利' }[r.winner];
    $('resultReason').textContent = `${winLabel} — ${r.reason}`;
    let html = `<p>チーズが盗まれた時刻： ${s.stolenAtHour}時</p>`;
    html += '<table><tr><th>名前</th><th>役職</th><th>ダイス</th><th>仲間</th><th>得票</th></tr>';
    for (const p of s.players) {
      const tally = r.tally.find((t) => t.name === p.name);
      html += `<tr><td>${escapeHtml(p.name)}</td><td>${ROLE_LABEL[p.role] || p.role}</td><td>${p.dice}時</td><td>${p.follower ? '○' : ''}</td><td>${tally ? tally.count : 0}</td></tr>`;
    }
    html += '</table>';
    $('resultDetail').innerHTML = html;
    $('againBtn').classList.toggle('hidden', !s.isHost);
    return;
  }
  show('home');
}

function renderChat(log) {
  $('chatLog').innerHTML = log.map((m) => m.system ? `<div class="system">${escapeHtml(m.text)}</div>` : `<div><strong>${escapeHtml(m.name)}</strong>： ${escapeHtml(m.text)}</div>`).join('');
  $('chatLog').scrollTop = $('chatLog').scrollHeight;
}
function escapeHtml(s) { return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }

$('addBotBtn').onclick = () => send({ type: 'addBot' });
$('removeBotsBtn').onclick = () => send({ type: 'removeBots' });
$('startBtn').onclick = () => send({ type: 'start', useOchoushimono: $('ochouCheck').checked });
$('confirmBtn').onclick = () => send({ type: 'confirm' });
$('stealBtn').onclick = () => send({ type: 'nightAction', action: 'steal' });
$('peekSkipBtn').onclick = () => send({ type: 'nightAction', action: 'done' });
$('multiDoneBtn').onclick = () => send({ type: 'nightAction', action: 'done' });
$('skipDiscBtn').onclick = () => send({ type: 'skipDiscussion' });
$('againBtn').onclick = () => send({ type: 'playAgain' });
$('chatSendBtn').onclick = sendChat;
$('chatInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') sendChat(); });
function sendChat() { const t = $('chatInput').value.trim(); if (t) { send({ type: 'chat', text: t }); $('chatInput').value = ''; } }
