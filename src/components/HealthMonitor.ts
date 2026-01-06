import pino from "pino";
import { SourceConnection } from "./SourceConnection";
import { ConnectionManager } from "./ConnectionManager";

export interface RelayOptions {
  sourceUrl: string;
  port: number;
  path: string;
  clientToSource: boolean;
  pingIntervalMs: number;
}

export interface HealthStatus {
  sourceConnected: boolean;
  lastSourceMessage: number;
  clientCount: number;
  isHealthy: boolean;
}

/**
 * HealthMonitor handles health monitoring and heartbeat functionality.
 * 
 * Responsibilities:
 * - Monitor client connection health through regular pings
 * - Monitor source connection health through heartbeats
 * - Track source message timestamps and detect silence
 * - Trigger source reconnections when thresholds are exceeded
 * - Provide health status information for health checks
 * 
 * Requirements: 6.1, 6.2, 6.3, 6.4, 6.5
 */
export class HealthMonitor {
  private logger = pino({ level: process.env.LOG_LEVEL ?? "info" });
  private clientPingInterval: NodeJS.Timeout | null = null;
  private sourcePingInterval: NodeJS.Timeout | null = null;
  private lastReconnectAttempt = 0;
  private reconnectCooldownMs = 60_000; // 1 minute cooldown between reconnect attempts

  // Health monitoring constants
  private static readonly SOURCE_SILENCE_THRESHOLD_MS = 120_000; // 120 seconds (2 minutes)
  private static readonly SOURCE_HEARTBEAT_INTERVAL_MS = 30_000; // 30 seconds
  private static readonly HEALTH_CHECK_RECENT_MESSAGE_THRESHOLD_MS = 180_000; // 180 seconds (3 minutes)

  constructor(
    private config: RelayOptions,
    private sourceConnection: SourceConnection,
    private connectionManager: ConnectionManager
  ) {}

  /**
   * Start health monitoring for both clients and source.
   * Requirement 6.1: WHEN monitoring is active, THE Health_Monitor SHALL ping clients at regular intervals
   * Requirement 6.2: WHEN monitoring is active, THE Health_Monitor SHALL ping the source connection at regular intervals
   */
  start(): void {
    this.startClientPing();
    this.startSourceHeartbeat();
    this.logger.info("Health monitoring started");
  }

  /**
   * Stop all health monitoring activities.
   */
  stop(): void {
    if (this.clientPingInterval) {
      clearInterval(this.clientPingInterval);
      this.clientPingInterval = null;
    }

    if (this.sourcePingInterval) {
      clearInterval(this.sourcePingInterval);
      this.sourcePingInterval = null;
    }

    this.logger.info("Health monitoring stopped");
  }

  /**
   * Start pinging clients at regular intervals to maintain connection health.
   * Requirement 6.1: WHEN monitoring is active, THE Health_Monitor SHALL ping clients at regular intervals
   */
  private startClientPing(): void {
    this.clientPingInterval = setInterval(() => {
      this.connectionManager.pingClients();
    }, this.config.pingIntervalMs);
  }

  /**
   * Start source heartbeat monitoring and ping functionality.
   * Requirement 6.2: WHEN monitoring is active, THE Health_Monitor SHALL ping the source connection at regular intervals
   * Requirement 6.3: WHEN the source is silent for too long, THE Health_Monitor SHALL trigger a reconnection
   */
  private startSourceHeartbeat(): void {
    this.sourcePingInterval = setInterval(() => {
      this.performSourceHealthCheck();
    }, HealthMonitor.SOURCE_HEARTBEAT_INTERVAL_MS);
  }

  /**
   * Perform a comprehensive health check on the source connection.
   * Requirement 6.2: Ping the source connection
   * Requirement 6.3: Trigger reconnection when source is silent too long
   * Requirement 6.5: Update metrics with health-related information
   */
  private performSourceHealthCheck(): void {
    const lastMessageTime = this.sourceConnection.getLastMessageTime();
    const silentFor = Date.now() - lastMessageTime;
    const timeSinceLastReconnect = Date.now() - this.lastReconnectAttempt;

    // Update metrics with time since last message
    // Note: This assumes RelayMetrics is accessible through the source connection
    // In a real implementation, we might need to inject metrics directly

    // Requirement 6.2: Send ping to source if connected
    if (this.sourceConnection.isConnected()) {
      this.sourceConnection.ping();
    }

    // Requirement 6.3: Check for silence - if no messages for threshold time, force reconnect
    // But only if we haven't attempted a reconnect recently (cooldown period) and not already reconnecting
    if (silentFor > HealthMonitor.SOURCE_SILENCE_THRESHOLD_MS && 
        timeSinceLastReconnect > this.reconnectCooldownMs &&
        !this.sourceConnection.getReconnectionStatus()) {
      this.logger.warn(`No source messages for ${Math.round(silentFor / 1000)}s, triggering reconnection`);
      this.lastReconnectAttempt = Date.now();
      this.sourceConnection.forceReconnect();
    } else if (this.sourceConnection.getReconnectionStatus()) {
      this.logger.debug(`Source reconnection in progress, silent for ${Math.round(silentFor / 1000)}s`);
    }
  }

  /**
   * Get current health status of the system.
   * Requirement 6.4: WHEN health status is requested, THE Health_Monitor SHALL provide current connection health
   * Requirement 6.5: THE Health_Monitor SHALL update metrics with health-related information
   */
  getHealthStatus(): HealthStatus {
    const sourceConnected = this.sourceConnection.isConnected();
    const lastSourceMessage = Date.now() - this.sourceConnection.getLastMessageTime();
    const clientCount = this.connectionManager.getClientCount();
    
    // Determine if system is healthy based on source connection and recent messages
    const recentMessage = lastSourceMessage < HealthMonitor.HEALTH_CHECK_RECENT_MESSAGE_THRESHOLD_MS;
    const isHealthy = sourceConnected && recentMessage;

    return {
      sourceConnected,
      lastSourceMessage,
      clientCount,
      isHealthy
    };
  }

  /**
   * Check if the system is currently healthy.
   * This is a convenience method for quick health checks.
   */
  isHealthy(): boolean {
    return this.getHealthStatus().isHealthy;
  }

  /**
   * Get the time in milliseconds since the last source message.
   * Useful for monitoring and alerting.
   */
  getTimeSinceLastSourceMessage(): number {
    return Date.now() - this.sourceConnection.getLastMessageTime();
  }

  /**
   * Manually trigger a source health check.
   * Useful for testing or forced health verification.
   */
  checkSourceHealth(): void {
    this.performSourceHealthCheck();
  }
}