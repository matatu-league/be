import { WebSocketServer, WebSocket } from 'ws';
import { ExtendedWebSocket } from './types';
import { handlePlayerDisconnect } from './handlers/handlePlayerDisconnect';

const HEARTBEAT_INTERVAL = 2000;

export const startHeartbeatCleanup = (wss: WebSocketServer) => {
  setInterval(() => {
    wss.clients.forEach((ws) => {
        // console.log(`💓 ${ws.uid}: ${ws.readyState === WebSocket.OPEN ? 'OPEN' : 'CLOSED'}`) ;
        
      const extWs = ws as ExtendedWebSocket;
      if (extWs.isAlive === false) {
        console.log(`🔥 Terminating stale connection: ${extWs.uid ?? '[unknown UID]'}`);

        handlePlayerDisconnect(extWs);
        return extWs.terminate();
      }
      extWs.isAlive = false;
      extWs.ping(); // Client must reply with `pong`
    });
  }, HEARTBEAT_INTERVAL);
};
