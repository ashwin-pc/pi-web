import { randomUUID } from "node:crypto";
import type { WebSocket } from "ws";

export type ConnectedSession = { id: string; title: string; since: number };
export type ConnectedClient = {
  clientId: string;
  /** The `id` of the sign-in listed by `/api/auth/security`, for browser sign-ins. */
  loginId?: string;
  /** The `id` of the API token, for token clients. */
  tokenId?: string;
  userAgent: string;
  connectedAt: number;
  /** When this client last opened a session, or connected if it has none. */
  activeAt: number;
  session: { id: string; title: string } | null;
  thisTab: boolean;
};
type Connection = Pick<ConnectedClient, "clientId" | "loginId" | "tokenId" | "userAgent" | "connectedAt">;

/** Presence belongs to live sockets, never to the longer-lived viewer leases. */
export class ConnectedClients {
  private readonly connections = new Map<WebSocket, Connection>();

  attach(socket: WebSocket, value: Omit<Connection, "clientId" | "connectedAt"> & { clientId?: string }, connectedAt = Date.now()) {
    this.connections.set(socket, {
      clientId: value.clientId || `socket:${randomUUID()}`,
      ...(value.loginId ? { loginId: value.loginId } : {}),
      ...(value.tokenId ? { tokenId: value.tokenId } : {}),
      userAgent: value.userAgent,
      connectedAt,
    });
    socket.once("close", () => this.connections.delete(socket));
  }

  snapshot(requestClientId: string, sessionForClient: (clientId: string) => ConnectedSession | null): ConnectedClient[] {
    const clients = new Map<string, ConnectedClient>();
    for (const [socket, connection] of this.connections) {
      if (socket.readyState !== socket.OPEN) continue;
      const existing = clients.get(connection.clientId);
      if (existing) {
        existing.connectedAt = Math.min(existing.connectedAt, connection.connectedAt);
        continue;
      }
      const session = sessionForClient(connection.clientId);
      clients.set(connection.clientId, {
        ...connection,
        activeAt: session?.since ?? connection.connectedAt,
        session: session ? { id: session.id, title: session.title } : null,
        thisTab: !!requestClientId && connection.clientId === requestClientId,
      });
    }
    return [...clients.values()].sort((a, b) => a.connectedAt - b.connectedAt || a.clientId.localeCompare(b.clientId));
  }
}
