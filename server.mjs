import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { networkInterfaces } from 'node:os';
import { WebSocketServer } from './vendor/ws/wrapper.mjs';
import { FLEET, emptyBoard, placeShip, shipCells, inside, key, strike, afloat, firingShip } from './rules.mjs';

const rooms = new Map();
const lifetime = 6 * 60 * 60 * 1000;
const files = new Map([
  ['/', 'index.html'], ['/index.html', 'index.html'], ['/style.css', 'style.css'],
  ...['main.mjs', 'rules.mjs', 'sound.mjs', 'rooms.mjs', 'vendor/three.module.js', 'vendor/three.core.js']
    .map(file => ['/' + file, file])
]);
const mime = { html: 'text/html', css: 'text/css', mjs: 'text/javascript', js: 'text/javascript' };
const failure = (status, message) => Object.assign(new Error(message), { status });
const seat = () => ({ token: randomBytes(24).toString('hex'), board: null });
const lanAddresses = () => Object.values(networkInterfaces()).flat()
  .filter(network => network.family === 'IPv4' && !network.internal)
  .map(network => network.address);

async function body(request) {
  let data = '';
  for await (const chunk of request) {
    data += chunk;
    if (data.length > 8192) throw failure(413, 'Слишком большой запрос.');
  }
  try { return JSON.parse(data || '{}'); }
  catch { throw failure(400, 'Неверный формат запроса.'); }
}

function fleet(data) {
  if (!Array.isArray(data) || data.length !== FLEET.length) return;
  const board = emptyBoard();
  for (const [i, ship] of data.entries()) {
    if (!Number.isInteger(ship?.x) || !Number.isInteger(ship?.z) || typeof ship.horizontal !== 'boolean') return;
    const cells = shipCells(ship, FLEET[i], ship.horizontal);
    if (!placeShip(board, cells, ship.horizontal)) return;
  }
  return board;
}

function roomState(room, you, after) {
  const local = room.seats[you], opponent = room.seats[1 - you];
  const started = Boolean(local.board && opponent?.board);
  return {
    joined: Boolean(opponent), ready: Boolean(local.board),
    started, turn: room.turn, winner: room.winner, round: room.round,
    ...(room.winner !== null && { opponentFleet: opponent.board.ships }),
    opponentAim: started && room.winner === null && room.turn !== you ? opponent.aim ?? null : null,
    moves: room.moves.slice(after).map(({ attacker, ...move }) =>
      move.from === you ? { ...move, attacker } : move)
  };
}

function publish(room, onlyTo) {
  for (const client of room.clients) {
    if (onlyTo === undefined || client.you === onlyTo) client.update();
  }
}

function closeRoom(code, room) {
  rooms.delete(code);
  for (const client of room.clients) client.socket.close(4004, 'Room closed');
}

async function api(request, url) {
  const action = url.pathname.split('/').at(-1);
  const data = request.method === 'POST' ? await body(request) : {};
  const code = String(data.code ?? url.searchParams.get('code') ?? '').trim().toUpperCase();
  if (action === 'create' && request.method === 'POST') {
    let id;
    do { id = randomBytes(4).toString('hex').toUpperCase(); } while (rooms.has(id));
    const host = seat();
    rooms.set(id, { seats: [host], clients: new Set(), moves: [], turn: 0, winner: null, round: 0, touched: Date.now() });
    return { code: id, token: host.token, you: 0, lanAddress: lanAddresses()[0] };
  }
  const room = rooms.get(code);
  if (!room) throw failure(404, 'Комната не найдена.');
  if (action === 'join' && request.method === 'POST') {
    if (room.seats.length === 2) throw failure(409, 'В комнате уже два игрока.');
    const guest = seat();
    room.seats.push(guest);
    room.touched = Date.now();
    publish(room);
    return { code, token: guest.token, you: 1, lanAddress: lanAddresses()[0] };
  }
  const you = room.seats.findIndex(player => player.token === request.headers.authorization);
  if (you < 0) throw failure(403, 'Доступ к комнате недействителен.');
  const after = Math.max(0, Number(url.searchParams.get('after')) || 0);
  return roomAction(code, room, you, action, request.method, data, after);
}

function roomAction(code, room, you, action, method, data, after) {
  room.touched = Date.now();
  const local = room.seats[you];
  const opponent = room.seats[1 - you];
  if (action === 'leave' && method === 'POST') {
    closeRoom(code, room);
    return {};
  }
  if (action === 'restart' && method === 'POST') {
    if (you !== 0) throw failure(403, 'Начать заново может только владелец комнаты.');
    if (room.winner === null) throw failure(409, 'Сначала завершите бой.');
    for (const player of room.seats) player.board = player.aim = null;
    room.moves.length = 0;
    room.turn = 0;
    room.winner = null;
    room.round++;
    publish(room);
    return {};
  }
  if (action === 'ready' && method === 'POST') {
    if (local.board) return {};
    const board = fleet(data.ships);
    if (!board) throw failure(400, 'Проверьте расстановку флота.');
    local.board = board;
    publish(room);
    return {};
  }
  if (action === 'shot' && method === 'POST') {
    const { x, z } = data;
    if (!local.board || !opponent?.board || room.winner !== null || room.turn !== you) {
      throw failure(409, 'Сейчас нельзя стрелять.');
    }
    if (!Number.isInteger(x) || !Number.isInteger(z) || !inside(x, z)) throw failure(400, 'Клетка вне поля.');
    if (opponent.board.shots.has(key(x, z))) throw failure(409, 'Клетка уже открыта.');
    const attacker = data.attacker === undefined ? firingShip(local.board)
      : Number.isInteger(data.attacker) && local.board.ships[data.attacker];
    if (!attacker || attacker.hits >= attacker.cells.length) throw failure(400, 'Выберите действующий корабль.');
    const { hit, sunk, ship, revealed } = strike(opponent.board, { x, z });
    local.aim = null;
    if (!afloat(opponent.board).length) room.winner = you;
    if (!hit) room.turn = 1 - you;
    room.moves.push({ from: you, attacker: local.board.ships.indexOf(attacker), weapon: attacker.weapon, x, z, hit, sunk, revealed, ...(sunk && { ship }) });
    publish(room);
    return {};
  }
  if ((action === 'aim' || action === 'state') && method === 'POST') {
    if (local.board && opponent?.board && room.winner === null &&
        room.turn === you && after === room.moves.length) {
      const { x, z } = data.aim ?? {};
      const nextAim = Number.isInteger(x) && Number.isInteger(z) && inside(x, z) &&
        !opponent.board.shots.has(key(x, z)) ? { x, z } : null;
      if (local.aim?.x !== nextAim?.x || local.aim?.z !== nextAim?.z) {
        local.aim = nextAim;
        publish(room, 1 - you);
      }
    }
    if (action === 'aim') return {};
  }
  if (action === 'state' && ['GET', 'POST'].includes(method)) return roomState(room, you, after);
  throw failure(404, 'Действие не найдено.');
}

const server = createServer(async (request, response) => {
  try {
    const url = new URL(request.url, 'http://localhost');
    if (url.pathname.startsWith('/api/room/')) {
      const result = await api(request, url);
      response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      response.end(JSON.stringify(result));
      return;
    }
    const file = files.get(url.pathname);
    if (!file || request.method !== 'GET') throw failure(404, 'Файл не найден.');
    const content = await readFile(new URL(file, import.meta.url));
    response.writeHead(200, { 'Content-Type': mime[file.split('.').at(-1)] + '; charset=utf-8', 'Cache-Control': 'no-cache' });
    response.end(content);
  } catch (error) {
    response.writeHead(error.status || 500, { 'Content-Type': 'application/json; charset=utf-8' });
    response.end(JSON.stringify({ error: error.status ? error.message : 'Ошибка сервера.' }));
    if (!error.status) console.error(error);
  }
});

const sockets = new WebSocketServer({ server, path: '/api/room/live', maxPayload: 8192 });
sockets.on('connection', socket => {
  let client, room, code, alive = true;
  const authTimeout = setTimeout(() => socket.close(4003, 'Authentication required'), 5000);
  socket.on('error', () => socket.terminate());
  socket.on('pong', () => { alive = true; });
  const heartbeat = setInterval(() => {
    if (!alive) { socket.terminate(); return; }
    alive = false;
    socket.ping();
  }, 30000);
  socket.on('close', () => {
    clearTimeout(authTimeout);
    clearInterval(heartbeat);
    room?.clients.delete(client);
  });
  const send = message => {
    if (socket.readyState !== socket.OPEN) return;
    if (socket.bufferedAmount > 65536) { socket.terminate(); return; }
    socket.send(JSON.stringify(message));
  };
  socket.on('message', raw => {
    let message;
    try { message = JSON.parse(raw.toString()); } catch { /* Invalid message. */ }
    if (!client) {
      if (message?.action !== 'subscribe') { socket.close(4003, 'Authentication required'); return; }
      code = message.code;
      room = rooms.get(code);
      if (!room) { socket.close(4004, 'Room closed'); return; }
      const you = room.seats.findIndex(player => player.token === message.token);
      if (you < 0) { socket.close(4003, 'Invalid token'); return; }
      clearTimeout(authTimeout);
      let round = message.round;
      let after = Number.isInteger(message.after) ? Math.max(0, Math.min(message.after, room.moves.length)) : 0;
      client = { you, socket, update() {
        if (round !== room.round) after = 0;
        send({ state: roomState(room, you, after) });
        round = room.round;
        after = room.moves.length;
      } };
      room.clients.add(client);
      room.touched = Date.now();
      client.update();
      return;
    }
    if (socket.readyState !== socket.OPEN || rooms.get(code) !== room) return;
    if (!['ready', 'shot', 'aim', 'leave', 'restart'].includes(message?.action)) return;
    const { action, id, data, after } = message;
    try {
      roomAction(code, room, client.you, action, 'POST', data ?? {}, after);
      if (id !== undefined) send({ id });
    } catch (error) {
      if (!error.status) console.error(error);
      if (id !== undefined) send({ id, error: error.status ? error.message : 'Ошибка сервера.' });
    }
  });
});

setInterval(() => {
  for (const [code, room] of rooms) if (Date.now() - room.touched > lifetime) closeRoom(code, room);
}, 60000).unref();
const port = Number(process.env.NAVAL_PORT || 8766);
server.listen(port, '0.0.0.0', () => {
  console.log(`Local: http://127.0.0.1:${port}`);
  for (const address of lanAddresses()) console.log(`LAN:   http://${address}:${port}`);
});
