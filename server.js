const http = require("http");
const fs = require("fs");
const path = require("path");
const os = require("os");
const QRCode = require("qrcode");

const PORT = Number(process.env.PORT || 5173);
const HOST = "0.0.0.0";
const BASE_URL = (process.env.BASE_URL || "").trim().replace(/\/$/, "");
const PERSIST_TO_FILE = process.env.PERSIST_TO_FILE === "1";
const ROOT = __dirname;
const HTML_PATH = path.join(ROOT, "穿越之我是李清照.html");
const DATA_PATH = path.join(ROOT, "classroom-data.json");

const QUESTIONS = [
  {
    id: "q1",
    title: "李清照《如梦令》中，'常记溪亭日暮，沉醉不知归路' 之后，误入了什么深处？",
    keywords: ["藕花深处", "藕花"],
    score: 10
  },
  {
    id: "q2",
    title: "“莫道不销魂，帘卷西风，人比黄花瘦。”请写出最关键的意象词。",
    keywords: ["黄花"],
    score: 10
  },
  {
    id: "q3",
    title: "“只恐双溪舴艋舟，载不动许多愁。”这句中承载不动的是什么？",
    keywords: ["愁", "许多愁"],
    score: 10
  },
  {
    id: "q4",
    title: "“寻寻觅觅，冷冷清清，凄凄惨惨戚戚。”之后的下一句开头是什么？",
    keywords: ["乍暖还寒", "乍暖还寒时候"],
    score: 15
  },
  {
    id: "q5",
    title: "开放题：如果你穿越成李清照，你最想说的一句话是什么？",
    keywords: [],
    score: 15
  }
];

function createInitialState() {
  return {
    title: "穿越之我是李清照",
    phase: "lobby",
    questionIndex: 0,
    updatedAt: Date.now(),
    players: {},
    answers: {},
    questions: QUESTIONS
  };
}

let state = loadState();

function loadState() {
  if (!PERSIST_TO_FILE) {
    return createInitialState();
  }
  try {
    const raw = fs.readFileSync(DATA_PATH, "utf8");
    const data = JSON.parse(raw);
    return {
      ...createInitialState(),
      ...data,
      questions: QUESTIONS
    };
  } catch {
    return createInitialState();
  }
}

function saveState() {
  if (!PERSIST_TO_FILE) {
    return;
  }
  fs.writeFileSync(DATA_PATH, JSON.stringify(state, null, 2), "utf8");
}

function json(res, code, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(code, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
    "Cache-Control": "no-store"
  });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = "";
    req.on("data", (chunk) => {
      data += chunk;
      if (data.length > 1_000_000) {
        reject(new Error("请求过大"));
      }
    });
    req.on("end", () => {
      if (!data) return resolve({});
      try {
        resolve(JSON.parse(data));
      } catch {
        reject(new Error("JSON 格式错误"));
      }
    });
    req.on("error", reject);
  });
}

function normalizeText(value) {
  return String(value || "").replace(/\s+/g, "").trim();
}

function createId(prefix) {
  return `${prefix}_${Math.random().toString(36).slice(2, 10)}${Date.now().toString(36)}`;
}

function getPublicIps() {
  const interfaces = os.networkInterfaces();
  const list = [];
  for (const group of Object.values(interfaces)) {
    for (const item of group || []) {
      if (item.family === "IPv4" && !item.internal) {
        list.push(item.address);
      }
    }
  }
  return [...new Set(list)];
}

function buildSnapshot(req) {
  const players = Object.values(state.players).sort((a, b) => {
    return (b.score || 0) - (a.score || 0) || (a.joinedAt || 0) - (b.joinedAt || 0);
  });
  const currentQuestion = state.questions[state.questionIndex] || null;
  const currentAnswers = Object.values(state.answers[currentQuestion?.id] || {});
  return {
    title: state.title,
    phase: state.phase,
    questionIndex: state.questionIndex,
    currentQuestion,
    players,
    currentAnswers,
    playerCount: players.length,
    submittedCount: currentAnswers.length,
    updatedAt: state.updatedAt,
    joinUrls: getJoinUrls(req)
  };
}

function getJoinUrls(req) {
  if (BASE_URL) {
    return [BASE_URL];
  }
  const requestUrl = getRequestBaseUrl(req);
  if (requestUrl) {
    return [requestUrl];
  }
  return getPublicIps().map((ip) => `http://${ip}:${PORT}/`);
}

function getRequestBaseUrl(req) {
  if (!req || !req.headers) {
    return "";
  }
  const host = req.headers["x-forwarded-host"] || req.headers.host;
  if (!host) {
    return "";
  }
  const protoHeader = req.headers["x-forwarded-proto"];
  const protocol = protoHeader ? String(protoHeader).split(",")[0].trim() : "http";
  return `${protocol}://${host}`;
}

function ensurePlayer(name, playerId) {
  const cleanName = String(name || "").trim().slice(0, 30);
  if (!cleanName) {
    throw new Error("请先填写姓名");
  }
  if (!playerId) {
    throw new Error("缺少玩家标识");
  }
  const existing = state.players[playerId];
  state.players[playerId] = {
    playerId,
    name: cleanName,
    score: existing?.score || 0,
    correctCount: existing?.correctCount || 0,
    submittedCount: existing?.submittedCount || 0,
    joinedAt: existing?.joinedAt || Date.now(),
    updatedAt: Date.now()
  };
  state.updatedAt = Date.now();
  saveState();
  return state.players[playerId];
}

function submitAnswer(playerId, answer) {
  const player = state.players[playerId];
  if (!player) {
    throw new Error("请先进入课堂");
  }
  if (state.phase !== "question") {
    throw new Error("教师当前没有开放答题");
  }
  const currentQuestion = state.questions[state.questionIndex];
  if (!currentQuestion) {
    throw new Error("当前没有题目");
  }
  const text = String(answer || "").trim();
  if (!text) {
    throw new Error("请先填写答案");
  }
  if (!state.answers[currentQuestion.id]) {
    state.answers[currentQuestion.id] = {};
  }
  state.answers[currentQuestion.id][playerId] = {
    playerId,
    playerName: player.name,
    answer: text,
    settled: false,
    scoreAwarded: 0,
    submittedAt: Date.now()
  };
  state.updatedAt = Date.now();
  saveState();
}

function scoreAnswer(question, answer) {
  if (!question.keywords.length) {
    return question.score;
  }
  const normalized = normalizeText(answer);
  const ok = question.keywords.some((word) => normalized.includes(normalizeText(word)));
  return ok ? question.score : 0;
}

function settleCurrentQuestion() {
  const question = state.questions[state.questionIndex];
  if (!question) {
    throw new Error("当前没有题目");
  }
  const bucket = state.answers[question.id] || {};
  for (const answer of Object.values(bucket)) {
    if (answer.settled) continue;
    const awarded = scoreAnswer(question, answer.answer);
    const player = state.players[answer.playerId];
    if (!player) continue;
    player.score += awarded;
    player.correctCount += awarded > 0 ? 1 : 0;
    player.submittedCount += 1;
    player.updatedAt = Date.now();
    answer.settled = true;
    answer.scoreAwarded = awarded;
    answer.settledAt = Date.now();
  }
  state.phase = "review";
  state.updatedAt = Date.now();
  saveState();
}

function nextQuestion() {
  if (state.questionIndex >= state.questions.length - 1) {
    throw new Error("已经是最后一题了");
  }
  state.questionIndex += 1;
  state.phase = "question";
  state.updatedAt = Date.now();
  saveState();
}

function setPhase(phase) {
  state.phase = phase;
  state.updatedAt = Date.now();
  saveState();
}

function resetClassroom() {
  state = createInitialState();
  saveState();
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);

  if (req.method === "GET" && url.pathname === "/") {
    const html = fs.readFileSync(HTML_PATH, "utf8");
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(html);
    return;
  }

  if (req.method === "GET" && url.pathname === "/api/state") {
    json(res, 200, { ok: true, snapshot: buildSnapshot(req) });
    return;
  }

  if (req.method === "GET" && url.pathname === "/api/qrcode") {
    try {
      const text = String(url.searchParams.get("text") || "").trim();
      if (!text) {
        throw new Error("缺少二维码内容");
      }
      const png = await QRCode.toBuffer(text, {
        type: "png",
        width: 280,
        margin: 1,
        color: {
          dark: "#3a2214",
          light: "#fffdf8"
        }
      });
      res.writeHead(200, {
        "Content-Type": "image/png",
        "Content-Length": png.length,
        "Cache-Control": "no-store"
      });
      res.end(png);
    } catch (error) {
      json(res, 400, { ok: false, message: error.message || String(error) });
    }
    return;
  }

  if (req.method === "POST" && url.pathname === "/api/join") {
    try {
      const body = await readBody(req);
      const playerId = body.playerId || createId("player");
      const player = ensurePlayer(body.name, playerId);
      json(res, 200, { ok: true, player, snapshot: buildSnapshot(req) });
    } catch (error) {
      json(res, 400, { ok: false, message: error.message || String(error) });
    }
    return;
  }

  if (req.method === "POST" && url.pathname === "/api/answer") {
    try {
      const body = await readBody(req);
      submitAnswer(body.playerId, body.answer);
      json(res, 200, { ok: true, snapshot: buildSnapshot(req) });
    } catch (error) {
      json(res, 400, { ok: false, message: error.message || String(error) });
    }
    return;
  }

  if (req.method === "POST" && url.pathname === "/api/teacher") {
    try {
      const body = await readBody(req);
      const action = body.action;
      if (action === "start") setPhase("question");
      else if (action === "settle") settleCurrentQuestion();
      else if (action === "next") nextQuestion();
      else if (action === "leaderboard") setPhase("leaderboard");
      else if (action === "finish") setPhase("finished");
      else if (action === "lobby") setPhase("lobby");
      else if (action === "reset") resetClassroom();
      else throw new Error("未知操作");
      json(res, 200, { ok: true, snapshot: buildSnapshot(req) });
    } catch (error) {
      json(res, 400, { ok: false, message: error.message || String(error) });
    }
    return;
  }

  json(res, 404, { ok: false, message: "Not found" });
});

server.listen(PORT, HOST, () => {
  const joinUrls = getJoinUrls();
  const teacherUrl = BASE_URL ? `${BASE_URL}/?role=teacher` : `http://127.0.0.1:${PORT}/?role=teacher`;
  console.log("");
  console.log("课堂服务已启动");
  console.log(`教师端：${teacherUrl}`);
  if (joinUrls.length) {
    console.log("学生扫码入口：");
    joinUrls.forEach((url) => console.log(url));
  } else {
    console.log("未检测到局域网 IP，请先连接教室 Wi‑Fi 或打开个人热点。");
  }
  if (!PERSIST_TO_FILE) {
    console.log("当前使用课堂内存模式，服务重启后会重新开始计分。");
  }
  console.log("");
});
