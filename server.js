const express = require('express');
const http = require('http');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { Server } = require('socket.io');
const QUESTIONS = require('./questions');

const PORT = process.env.PORT || 3000;
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'bingo2026';
const BOARD_SIZE = 9;
const MAX_PER_WORD = 9;
const DATA_FILE = path.join(__dirname, 'data.json');

const WORDS = QUESTIONS.map((x, i) => ({ id: i, word: x.word }));

// ---------- state ----------
let state = freshState();
function freshState() {
  return { players: {}, current: null, asked: [], closed: true };
}
try {
  if (fs.existsSync(DATA_FILE)) state = Object.assign(freshState(), JSON.parse(fs.readFileSync(DATA_FILE, 'utf8')));
} catch (e) { console.error('could not load state', e); }
let saveTimer = null;
function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    fs.writeFile(DATA_FILE, JSON.stringify(state), () => {});
  }, 300);
}

// ---------- answer matching ----------
function norm(s) {
  return String(s || '')
    .replace(/[֑-ׇ]/g, '')            // ניקוד וטעמים
    .replace(/[׳']/g, "'")
    .replace(/[^א-תa-zA-Z0-9' ]+/g, ' ') // סימני פיסוק
    .toLowerCase()
    .replace(/[ךםןףץ]/g, c => ({ 'ך': 'כ', 'ם': 'מ', 'ן': 'נ', 'ף': 'פ', 'ץ': 'צ' })[c]) // אותיות סופיות
    .replace(/\s+/g, ' ')
    .trim();
}
function variants(s) {
  const n = norm(s);
  const noApos = n.replace(/'/g, '');
  const noHe = noApos.split(' ').map(w => (w.length > 2 && w[0] === 'ה' ? w.slice(1) : w)).join(' ');
  const set = new Set([n, noApos, noHe, noApos.replace(/ /g, ''), noHe.replace(/ /g, '')]);
  return set;
}
function isCorrect(qid, text) {
  const input = variants(text);
  const q = QUESTIONS[qid];
  for (const a of q.aliases.concat([q.word])) {
    for (const av of variants(a)) {
      if (!av) continue;
      for (const iv of input) {
        if (!iv) continue;
        if (iv === av) return true;
        // התשובה מכילה את המילה (למשל "ססיל רודס")
        if (av.length >= 3 && (' ' + iv + ' ').includes(' ' + av + ' ')) return true;
      }
    }
  }
  return false;
}

// ---------- שגיאות כתיב ----------
function lev(a, b) {
  const m = a.length, n = b.length;
  if (!m) return n; if (!n) return m;
  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    const cur = [i];
    for (let j = 1; j <= n; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[n];
}
function compact(s) { return [...variants(s)].map(v => v.replace(/ /g, '')).filter(Boolean); }
function distTo(qid, inputs) {
  const q = QUESTIONS[qid];
  let best = Infinity, len = 0;
  for (const a of q.aliases.concat([q.word])) for (const av of compact(a)) for (const iv of inputs) {
    const d = lev(iv, av);
    if (d < best) { best = d; len = av.length; }
  }
  return { d: best, len };
}
function tolerance(len) { return len <= 3 ? 0 : len <= 5 ? 1 : len <= 9 ? 2 : 3; }
// 'exact' | 'typo' | false
function checkAnswer(qid, text) {
  if (isCorrect(qid, text)) return 'exact';
  const inputs = compact(text);
  if (!inputs.length) return false;
  const t = distTo(qid, inputs);
  if (t.d > tolerance(t.len)) return false;
  // לא מקבלים אם התשובה קרובה יותר (או באותה מידה) למילה אחרת ברשימה
  for (let i = 0; i < QUESTIONS.length; i++) if (i !== qid && distTo(i, inputs).d <= t.d) return false;
  return 'typo';
}

// ---------- helpers ----------
function wordCounts() {
  const counts = WORDS.map(() => 0);
  for (const p of Object.values(state.players)) if (p.board) p.board.forEach(w => counts[w]++);
  return counts;
}
function publicQuestion() {
  if (state.current == null) return null;
  return { id: state.current, text: QUESTIONS[state.current].q, number: state.asked.length, closed: state.closed,
    answer: state.closed ? QUESTIONS[state.current].word : null };
}
function playerView(p) {
  return {
    id: p.id, name: p.name, score: p.score, won: p.won,
    board: p.board ? p.board.map(w => ({ id: w, word: WORDS[w].word, covered: p.covered.includes(w), missed: (p.missed || []).includes(w) })) : null,
    answered: state.current != null && p.answers[state.current]
      ? Object.assign({ answer: QUESTIONS[state.current].word }, p.answers[state.current]) : null,
  };
}
function adminView() {
  const counts = wordCounts();
  const players = Object.values(state.players).map(p => ({
    id: p.id, name: p.name, score: p.score, won: p.won, hasBoard: !!p.board,
    covered: p.covered.length, joinedAt: p.joinedAt, wonAt: p.wonAt || null,
    board: p.board ? p.board.map(w => ({ word: WORDS[w].word, covered: p.covered.includes(w) })) : null,
    currentAnswer: state.current != null ? (p.answers[state.current] || null) : null,
  }));
  return {
    questions: QUESTIONS.map((x, i) => ({ id: i, q: x.q, word: x.word, count: counts[i], asked: state.asked.includes(i) })),
    current: publicQuestion(),
    players,
  };
}

// ---------- server ----------
const app = express();
app.use(express.static(path.join(__dirname, 'public')));
app.get('/admin', (req, res) => res.sendFile(path.join(__dirname, 'public', 'admin.html')));
app.get('/scores', (req, res) => res.sendFile(path.join(__dirname, 'public', 'scores.html')));
app.get('/health', (req, res) => res.send('ok'));
const server = http.createServer(app);
const io = new Server(server);

function broadcastWords() { io.emit('words', { words: WORDS, counts: wordCounts(), max: MAX_PER_WORD, size: BOARD_SIZE }); }
function broadcastQuestion() { io.emit('question', publicQuestion()); }
function sendPlayer(p) { io.to('p:' + p.id).emit('me', playerView(p)); }
function sendAllPlayers() { Object.values(state.players).forEach(sendPlayer); }
let adminTimer = null;
function scoresView() {
  return Object.values(state.players).filter(p => p.board)
    .map(p => ({ name: p.name, score: p.score, won: p.won, wonAt: p.wonAt || null, covered: p.covered.length }));
}
function pushAdmin() {
  if (adminTimer) return;
  adminTimer = setTimeout(() => {
    adminTimer = null;
    io.to('admins').emit('admin:state', adminView());
    io.to('scores').emit('scores', scoresView());
  }, 150);
}

io.on('connection', socket => {
  socket.emit('words', { words: WORDS, counts: wordCounts(), max: MAX_PER_WORD, size: BOARD_SIZE });
  socket.emit('question', publicQuestion());

  socket.on('scores:watch', () => { socket.join('scores'); socket.emit('scores', scoresView()); });

  // ----- player -----
  socket.on('player:hello', ({ playerId } = {}) => {
    const p = playerId && state.players[playerId];
    if (p) { socket.data.pid = p.id; socket.join('p:' + p.id); sendPlayer(p); }
    else socket.emit('me', null);
  });

  socket.on('player:join', ({ name } = {}, cb = () => {}) => {
    name = String(name || '').replace(/\s+/g, ' ').trim().slice(0, 40);
    if (name.split(' ').length < 2) return cb({ error: 'יש להקליד שם מלא (שם פרטי ושם משפחה).' });
    const id = crypto.randomBytes(8).toString('hex');
    const p = { id, name, board: null, covered: [], score: 0, won: false, answers: {}, joinedAt: Date.now() };
    state.players[id] = p;
    socket.data.pid = id; socket.join('p:' + id);
    save(); sendPlayer(p); pushAdmin();
    cb({ ok: true, playerId: id });
  });

  socket.on('player:board', ({ words } = {}, cb = () => {}) => {
    const p = state.players[socket.data.pid];
    if (!p) return cb({ error: 'השחקן לא נמצא. רעננו את הדף.' });
    if (p.board) return cb({ error: 'כבר יצרת לוח.' });
    if (!Array.isArray(words)) return cb({ error: 'בחירה לא תקינה.' });
    const uniq = [...new Set(words.map(Number))].filter(w => Number.isInteger(w) && w >= 0 && w < WORDS.length);
    if (uniq.length !== BOARD_SIZE) return cb({ error: `יש לבחור בדיוק ${BOARD_SIZE} מילים.` });
    const counts = wordCounts();
    const full = uniq.filter(w => counts[w] >= MAX_PER_WORD);
    if (full.length) return cb({ error: 'המילים האלה כבר נבחרו על ידי 9 משתתפים: ' + full.map(w => WORDS[w].word).join(', ') + '. בחרו מילים אחרות.', full });
    p.board = uniq;
    // מילים שכבר נשאלו ונענו נכון קודם לא מכוסות אוטומטית — הלוח מתחיל נקי
    save(); sendPlayer(p); broadcastWords(); pushAdmin();
    cb({ ok: true });
  });

  socket.on('player:answer', ({ text } = {}, cb = () => {}) => {
    const p = state.players[socket.data.pid];
    if (!p) return cb({ error: 'השחקן לא נמצא.' });
    if (!p.board) return cb({ error: 'קודם צריך ליצור לוח.' });
    const qid = state.current;
    if (qid == null || state.closed) return cb({ error: 'אין כרגע שאלה פתוחה.' });
    if (p.answers[qid]) return cb({ error: 'כבר עניתם על השאלה הזו.' });
    text = String(text || '').trim().slice(0, 80);
    if (!text) return cb({ error: 'הקלידו תשובה.' });
    const result = checkAnswer(qid, text);
    const correct = !!result;
    const typo = result === 'typo';
    const onBoard = p.board.includes(qid);
    // נכון ובלוח: 2 | נכון ולא בלוח: 1 | שגוי אבל בלוח: 1 (והמילה מסומנת) | שגוי ולא בלוח: 0
    const points = correct ? (onBoard ? 2 : 1) : (onBoard ? 1 : 0);
    p.answers[qid] = { text, correct, typo, onBoard, points, at: Date.now() };
    p.score += points;
    if (onBoard && !p.covered.includes(qid)) p.covered.push(qid);
    if (onBoard && !correct) { p.missed = p.missed || []; if (!p.missed.includes(qid)) p.missed.push(qid); }
    if (!p.won && p.covered.length === BOARD_SIZE) { p.won = true; p.wonAt = Date.now(); }
    save(); sendPlayer(p); pushAdmin();
    cb({ ok: true, correct, typo, onBoard, points, won: p.won, answer: QUESTIONS[qid].word });
  });

  // ----- admin -----
  socket.on('admin:auth', ({ password } = {}, cb = () => {}) => {
    if (password !== ADMIN_PASSWORD) return cb({ error: 'סיסמה שגויה.' });
    socket.data.admin = true; socket.join('admins');
    socket.emit('admin:state', adminView());
    cb({ ok: true });
  });
  const admin = fn => (...args) => { if (socket.data.admin) fn(...args); };

  socket.on('admin:ask', admin(({ qid } = {}) => {
    qid = Number(qid);
    if (!QUESTIONS[qid]) return;
    state.current = qid; state.closed = false;
    if (!state.asked.includes(qid)) state.asked.push(qid);
    save(); broadcastQuestion(); sendAllPlayers(); pushAdmin();
  }));
  socket.on('admin:close', admin(() => {
    if (state.current == null) return;
    state.closed = true;
    save(); broadcastQuestion(); sendAllPlayers(); pushAdmin();
  }));
  socket.on('admin:clearQuestion', admin(() => {
    state.current = null; state.closed = true;
    save(); broadcastQuestion(); sendAllPlayers(); pushAdmin();
  }));
  socket.on('admin:removePlayer', admin(({ id } = {}) => {
    if (!state.players[id]) return;
    delete state.players[id];
    io.to('p:' + id).emit('me', null);
    save(); broadcastWords(); pushAdmin();
  }));
  socket.on('admin:reset', admin(() => {
    const ids = Object.keys(state.players);
    state = freshState();
    ids.forEach(id => io.to('p:' + id).emit('me', null));
    save(); broadcastWords(); broadcastQuestion(); pushAdmin();
  }));
});

if (require.main === module) server.listen(PORT, () => console.log(`Bingo running on http://localhost:${PORT}  (admin: /admin)`));
module.exports = { isCorrect, checkAnswer };
