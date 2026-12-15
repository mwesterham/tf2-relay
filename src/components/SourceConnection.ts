import WebSocket from "ws";
import ReconnectingWebSocket from "reconnecting-websocket";
import pino from "pino";
import { RelayMetrics } from "../metrics/RelayMetrics";
import { ConnectionManager } from "./ConnectionManager";

export interface RelayOptions {
  sourceUrl: string;
  port: number;
  path: string;
  clientToSource: boolean;
  pingIntervalMs: number;
}

/** Optional reconnect timings (defaults are the production values). */
export interface ReconnectTimings {
  connectionTimeoutMs?: number;
  minReconnectionDelayMs?: number;
  maxReconnectionDelayMs?: number;
}

// reconnecting-websocket removes its listeners and closes the socket when a
// connection TIMEOUT fires. If the socket is still CONNECTING, `ws` then emits
// "closed before the connection was established" with no 'error' listener,
// which Node turns into an uncaught exception (the relay then exited).
// This subclass keeps a permanent listener so that error is only logged.
function makeSafeWebSocket(logger: pino.Logger) {
  return class SafeWebSocket extends WebSocket {
    constructor(address: string | URL, protocols?: string | string[], options?: WebSocket.ClientOptions) {
      super(address, protocols, options);
      this.on("error", (err: Error) => {
        logger.warn({ err: err.message }, "Source websocket error (will reconnect)");
      });
    }
  };
}

/**
 * SourceConnection manages the connection to the upstream WebSocket source.
 * 
 * Responsibilities:
 * - Establish and maintain connection to source WebSocket
 * - Handle automatic reconnection on failures
 * - Parse and validate incoming messages
 * - Route messages to ConnectionManager for broadcasting
 * - Track SKU updates and update metrics
 * - Handle client-to-source message forwarding
 * 
 * Requirements: 4.1, 4.2, 4.3, 4.4, 5.1, 5.2, 5.3, 5.4, 5.5
 */
export class SourceConnection {
  private logger = pino({ level: process.env.LOG_LEVEL ?? "info" });
  private SafeWebSocket = makeSafeWebSocket(this.logger);
  private source: ReconnectingWebSocket | null = null;
  private lastMessageTime = Date.now();
  private isReconnecting = false;

  constructor(
    private config: RelayOptions,
    private metrics: RelayMetrics,
    private connectionManager: ConnectionManager,
    private timings: ReconnectTimings = {}
  ) {}

  /**
   * Establish connection to the source WebSocket.
   * Requirement 4.1: WHEN the source connection is established, THE Source_Connection SHALL notify other components of the connection state
   */
  connect(): void {
    this.logger.info(`Connecting to source: ${this.config.sourceUrl}`);
    this.metrics.sourceReconnects.inc();

    this.source = new ReconnectingWebSocket(this.config.sourceUrl, [], {
      WebSocket: this.SafeWebSocket,
      connectionTimeout: this.timings.connectionTimeoutMs ?? 10000, // 10 seconds
      maxRetries: Infinity,
      maxReconnectionDelay: this.timings.maxReconnectionDelayMs ?? 30000, // Max 30 seconds between attempts
      minReconnectionDelay: this.timings.minReconnectionDelayMs ?? 1000, // Start with 1 second
      reconnectionDelayGrowFactor: 1.5, // Exponential backoff
      debug: false
    });

    this.source.addEventListener("open", () => {
      this.logger.info("Connected to source WebSocket.");
      this.metrics.sourceConnected.set(1);
      this.lastMessageTime = Date.now(); // Reset timestamp on reconnect
      this.isReconnecting = false; // Clear reconnecting flag
    });

    // Requirement 4.2: WHEN the source connection fails, THE Source_Connection SHALL attempt reconnection automatically
    this.source.addEventListener("close", (event) => {
      this.logger.warn(`Source closed (code=${event.code}). Reconnecting...`);
      this.metrics.sourceConnected.set(0);
      this.metrics.sourceReconnects.inc();
      this.isReconnecting = true; // Set reconnecting flag
    });

    this.source.addEventListener("error", (error) => {
      this.logger.error({ error }, "Source connection error");
      this.metrics.sourceConnected.set(0);
      this.isReconnecting = true; // Set reconnecting flag on error
    });

    // Requirement 4.3: WHEN a message is received from source, THE Source_Connection SHALL forward it to the Message_Router
    // Requirements 5.1, 5.2, 5.3, 5.5: Message processing and metrics
    this.source.addEventListener("message", (event) => {
      this.handleSourceMessage(event);
    });
  }

  /**
   * Handle incoming messages from the source.
   * Requirements 5.1, 5.2, 5.3, 5.5: Message parsing, validation, forwarding, and metrics
   */
  private handleSourceMessage(event: MessageEvent): void {
    this.lastMessageTime = Date.now(); // Track last message time
    this.metrics.lastMessageFromSourceMs.set(0); // Reset metric on message received
    
    const payload = typeof event.data === "string" ? event.data : event.data.toString();
    
    // Requirement 5.1: WHEN a message is received from source, THE Message_Router SHALL parse and validate the message
    // Requirement 5.3: WHEN message parsing fails, THE Message_Router SHALL log the error and update failure metrics
    try {
      const updates = JSON.parse(payload); // guaranteed to be a list
      if (Array.isArray(updates)) {
        // Track SKU updates metrics
        this.metrics.skuUpdatesForwarded.inc(updates.length);

        // Add bytes for SKU updates
        const bytes = Buffer.byteLength(JSON.stringify(updates), "utf8");
        this.metrics.skuUpdatesForwardedBytes.inc(bytes);
      }
    } catch (err) {
      this.logger.warn({ err, payload }, "Failed to parse message for SKU updates");
      this.metrics.failedSkuParse.inc();
    }

    // Requirement 5.2: WHEN a valid message is processed, THE Message_Router SHALL forward it to all connected clients
    // Forward message to clients via ConnectionManager
    this.connectionManager.broadcastMessage(payload);
  }

  /**
   * Disconnect from the source WebSocket.
   */
  disconnect(): void {
    if (this.source) {
      try {
        this.isReconnecting = false; // Clear reconnecting flag
        this.source.close(1001, "server-shutdown");
        this.metrics.sourceConnected.set(0);
        this.logger.info("Disconnected from source WebSocket");
      } catch (err) {
        this.logger.warn({ err }, "Error closing source connection");
      }
      this.source = null;
    }
  }

  /**
   * Send a message to the source WebSocket.
   * Requirement 5.4: WHEN client-to-source forwarding is enabled, THE Message_Router SHALL forward client messages to source
   */
  send(message: string): void {
    if (this.source && this.source.readyState === WebSocket.OPEN) {
      try {
        this.source.send(message);
      } catch (err) {
        this.logger.warn({ err }, "Failed to send message to source");
      }
    } else {
      this.logger.warn("Cannot send message: source not connected");
    }
  }

  /**
   * Check if the source connection is currently open.
   * Requirement 4.4: THE Source_Connection SHALL track connection health and last message timestamps
   */
  isConnected(): boolean {
    return this.source?.readyState === WebSocket.OPEN;
  }

  /**
   * Check if a reconnection is currently in progress.
   */
  getReconnectionStatus(): boolean {
    return this.isReconnecting;
  }

  /**
   * Get the timestamp of the last message received from source.
   * Requirement 4.4: THE Source_Connection SHALL track connection health and last message timestamps
   */
  getLastMessageTime(): number {
    return this.lastMessageTime;
  }

  /**
   * Send a ping to the source connection to maintain health.
   * Used by HealthMonitor for connection health checks.
   */
  ping(): void {
    if (!this.source || this.source.readyState !== WebSocket.OPEN) {
      return;
    }

    try {
      // ReconnectingWebSocket wraps the native WebSocket, so we need to access the underlying socket
      const nativeWs = (this.source as unknown as { _ws?: WebSocket })._ws;
      if (nativeWs && typeof nativeWs.ping === 'function') {
        nativeWs.ping();
      }
    } catch (err) {
      this.logger.warn({ err }, "Source ping failed");
    }
  }

  /**
   * Force a reconnection to the source.
   * Used by HealthMonitor when source is silent for too long.
   */
  forceReconnect(): void {
    if (!this.source) {
      this.logger.warn("Cannot force reconnect: no source connection");
      return;
    }

    if (this.isReconnecting) {
      this.logger.debug("Reconnection already in progress, skipping force reconnect");
      return;
    }

    const silentFor = Date.now() - this.lastMessageTime;
    this.logger.warn(`No source messages for ${Math.round(silentFor / 1000)}s, forcing reconnect`);
    this.isReconnecting = true;

    try {
      // Use reconnect(), not close() - close() sets _shouldReconnect = false
      // on the underlying ReconnectingWebSocket, permanently disabling auto-reconnect.
      this.source.reconnect();
    } catch (err) {
      this.logger.warn({ err }, "Error during forced reconnect");
      this.isReconnecting = false; // Reset flag on error
    }
  }

  /**
   * Handle client-to-source message forwarding.
   * This method is called by the ConnectionManager when client-to-source forwarding is enabled.
   * Requirement 5.4: WHEN client-to-source forwarding is enabled, THE Message_Router SHALL forward client messages to source
   */
  handleClientMessage(message: string): void {
    if (this.config.clientToSource) {
      this.send(message);
    }
  }
}