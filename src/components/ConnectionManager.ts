import http from "http";
import WebSocket, { WebSocketServer } from "ws";
import pino from "pino";
import { RelayMetrics } from "../metrics/RelayMetrics.js";

// Forward declaration to avoid circular dependency
export interface SourceConnectionInterface {
  handleClientMessage(message: string): void;
}

/**
 * ConnectionManager handles client WebSocket connections.
 * 
 * Responsibilities:
 * - Track active client connections
 * - Handle client connection lifecycle (add, remove, cleanup)
 * - Broadcast messages to all connected clients
 * - Ping clients to maintain connection health
 * - Update metrics for client connections
 * - Forward client messages to source when enabled
 * 
 * Requirements: 3.1, 3.2, 3.3, 3.4, 3.5
 */
export class ConnectionManager {
  private logger = pino({ level: process.env.LOG_LEVEL ?? "info" });
  private clients = new Set<WebSocket>();
  private wss: WebSocketServer | null = null;
  private sourceConnection: SourceConnectionInterface | null = null;

  constructor(private metrics: RelayMetrics) {}

  /**
   * Set the source connection for client-to-source message forwarding.
   */
  setSourceConnection(sourceConnection: SourceConnectionInterface): void {
    this.sourceConnection = sourceConnection;
  }

  /**
   * Set up the WebSocket server for client connections.
   * Requirement 3.1: Add clients to active connections when they connect
   */
  setupWebSocketServer(server: http.Server, path: string): void {
    this.wss = new WebSocketServer({ server, path });
    this.wss.on("connection", (ws: WebSocket, req: http.IncomingMessage) => {
      this.addClient(ws, req);
    });
  }

  /**
   * Add a new client connection.
   * Requirement 3.1: WHEN a client connects, THE Connection_Manager SHALL add the client to the active connections
   */
  addClient(ws: WebSocket, req: http.IncomingMessage): void {
    this.logger.info({ ip: req.socket.remoteAddress }, "Client connected");
    this.clients.add(ws);
    this.metrics.connectedClients.set(this.clients.size);

    // Handle client messages for potential forwarding to source
    ws.on("message", (data) => {
      const msg = typeof data === "string" ? data : data.toString();
      if (this.sourceConnection) {
        this.sourceConnection.handleClientMessage(msg);
      }
    });

    // Requirement 3.2: Handle client disconnection
    ws.on("close", () => {
      this.removeClient(ws);
    });

    // Handle errors to ensure cleanup
    // Requirement 3.3: Clean up failed connections gracefully
    ws.on("error", (err) => {
      this.logger.warn({ err }, "Client connection error");
      this.removeClient(ws);
    });
  }

  /**
   * Remove a client connection.
   * Requirement 3.2: WHEN a client disconnects, THE Connection_Manager SHALL remove the client from active connections
   */
  removeClient(ws: WebSocket): void {
    if (this.clients.has(ws)) {
      this.logger.info("Client disconnected");
      this.clients.delete(ws);
      this.metrics.connectedClients.set(this.clients.size);
    }
  }

  /**
   * Broadcast a message to all connected clients.
   * Requirement 3.4: THE Connection_Manager SHALL provide methods to broadcast messages to all active clients
   */
  broadcastMessage(message: string): void {
    const messagesToRemove: WebSocket[] = [];

    for (const client of this.clients) {
      if (client.readyState === WebSocket.OPEN) {
        try {
          client.send(message);
          this.metrics.messagesForwarded.inc();

          // Track bytes forwarded
          const bytes = Buffer.byteLength(message, "utf8");
          this.metrics.messagesForwardedBytes.inc(bytes);
        } catch (err) {
          this.logger.warn({ err }, "Failed to send to client");
          this.metrics.failedClientSend.inc();
          messagesToRemove.push(client);
        }
      } else {
        // Client is not in OPEN state, mark for removal
        messagesToRemove.push(client);
      }
    }

    // Requirement 3.3: Clean up failed connections gracefully
    for (const client of messagesToRemove) {
      this.clients.delete(client);
    }

    // Update metrics after cleanup
    if (messagesToRemove.length > 0) {
      this.metrics.connectedClients.set(this.clients.size);
    }
  }

  /**
   * Get the current number of connected clients.
   * Requirement 3.5: THE Connection_Manager SHALL track connection count for metrics
   */
  getClientCount(): number {
    return this.clients.size;
  }

  /**
   * Ping all connected clients to maintain connection health.
   * Requirement 3.3: Clean up connections that fail ping
   */
  pingClients(): void {
    const clientsToRemove: WebSocket[] = [];

    for (const ws of this.clients) {
      if (ws.readyState === WebSocket.OPEN) {
        try {
          ws.ping();
        } catch (err) {
          this.logger.warn({ err }, "Client ping failed");
          clientsToRemove.push(ws);
        }
      } else {
        // Client is not in OPEN state, mark for removal
        clientsToRemove.push(ws);
      }
    }

    // Clean up failed connections
    for (const client of clientsToRemove) {
      this.clients.delete(client);
    }

    // Update metrics after cleanup
    if (clientsToRemove.length > 0) {
      this.metrics.connectedClients.set(this.clients.size);
    }
  }

  /**
   * Close all client connections gracefully.
   * Used during shutdown.
   * Requirement 3.3: Clean up connections gracefully
   */
  closeAllClients(): void {
    for (const ws of this.clients) {
      try {
        ws.close(1001, "server-shutdown");
      } catch (err) {
        this.logger.warn({ err }, "Failed to close client connection");
      }
    }
    this.clients.clear();
    this.metrics.connectedClients.set(0);
  }

  /**
   * Get all active client connections.
   * Useful for testing and advanced operations.
   */
  getClients(): Set<WebSocket> {
    return this.clients;
  }
}
