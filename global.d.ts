// global.d.ts
import { WebSocketServer } from 'ws'; // adjust if you use another ws lib

declare global {
  // extend globalThis
  var ws: WebSocketServer;
}

export {};
