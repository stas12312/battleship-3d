export async function roomRequest(action, data, token) {
  const url = new URL(`/api/room/${action}`, location.href);
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(token && { Authorization: token }) },
    body: JSON.stringify(data),
    signal: AbortSignal.timeout(8000)
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(result.error || 'Запустите игру через обновлённый start.cmd.');
    error.status = response.status;
    throw error;
  }
  return result;
}

export function subscribeRoom(session, after, round, onState, onClose) {
  const url = new URL('/api/room/live', location.href);
  url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const socket = new WebSocket(url);
  const pending = new Map();
  let nextId = 0;
  const disconnected = () => new Error('Связь с комнатой прервана.');
  const send = (action, data, cursor, id) => {
    if (socket.readyState !== WebSocket.OPEN) return false;
    socket.send(JSON.stringify({ action, data, after: cursor, id }));
    return true;
  };
  socket.addEventListener('open', () => {
    socket.send(JSON.stringify({ action: 'subscribe', code: session.code, token: session.token, after, round }));
  });
  socket.addEventListener('message', event => {
    const message = JSON.parse(event.data);
    if (message.state) { onState(message.state); return; }
    const request = pending.get(message.id);
    if (!request) return;
    pending.delete(message.id);
    if (message.error) request.reject(new Error(message.error));
    else request.resolve();
  });
  socket.addEventListener('close', event => {
    onClose(event.code);
    for (const request of pending.values()) request.reject(disconnected());
    pending.clear();
  });
  return {
    send,
    request(action, data) {
      const id = ++nextId;
      return new Promise((resolve, reject) => {
        if (send(action, data, undefined, id)) pending.set(id, { resolve, reject });
        else reject(disconnected());
      });
    },
    close: () => socket.close()
  };
}
