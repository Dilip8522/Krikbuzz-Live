// k6 WebSocket load test script (alternative when k6 is installed)
// Usage: k6 run scripts/k6-ws-test.js
import ws from 'k6/ws';
import { check } from 'k6';

export const options = {
  vus: 50,
  duration: '15s',
};

const WS_URL = __ENV.WS_URL || 'ws://127.0.0.1:4000/ws?matchId=demo&since=0';

export default function () {
  const res = ws.connect(WS_URL, {}, function (socket) {
    let balls = 0;
    socket.on('message', (data) => {
      try {
        const msg = JSON.parse(data);
        if (msg.type === 'ball') {
          balls += 1;
          const lag = Date.now() - Date.parse(msg.timestamp);
          check(lag, { 'ball latency < 1000ms': (v) => v < 1000 });
        }
      } catch (_e) {}
    });
    socket.setTimeout(() => {
      check(balls, { 'received at least 1 ball': (b) => b >= 1 });
      socket.close();
    }, 10000);
  });
  check(res, { 'status is 101': (r) => r && r.status === 101 });
}
