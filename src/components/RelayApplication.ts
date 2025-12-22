import pino from "pino";
import { RelayMetrics } from "../metrics/RelayMetrics.js";
import { HttpServer, RelayOptions, HealthStatus } from "./HttpServer.js";
import { ConnectionManager } from "./ConnectionManager.js";
import { SourceConnection } from "./SourceConnection.js";
import { HealthMonitor } from "./HealthMonitor.js";

/**
 * RelayApplication is the main orchestrator that manages the lifecycle of all components.
 * 
 * Responsibilities:
 * - Application lifecycle management (start/stop)
 * - Component coordination and dependency injection
 * - Graceful shutdown handling with proper cleanup
 * - Health status aggregation from all components
 * 
 * Requirements: 1.1, 1.2, 1.3, 1.4, 1.5, 9.1, 9.2, 9.3, 9.4, 9.5
 */
export class RelayApplication {
  private logger = pino({ level: process.env.LOG_LEVEL ?? "info" });
  private httpServer: HttpServer;
  private connectionManager: ConnectionManager;
  private sourceConnection: SourceConnection;
  private healthMonitor: HealthMonitor;
  private isStarted = false;
  private isShuttingDown = false;

  constructor(
    private config: RelayOptions,
    private metrics: RelayMetrics
  ) {
    // Requirement 1.1, 1.2, 1.3, 1.4: Separate concerns and wire components together
    this.connectionManager = new ConnectionManager(metrics);
    this.sourceConnection = new SourceConnection(config, metrics, this.connectionManager);
    this.healthMonitor = new HealthMonitor(config, this.sourceConnection, this.connectionManager);
    this.httpServer = new HttpServer(config, metrics, this.getHealthStatus.bind(this));

    // Wire up bidirectional dependencies
    this.connectionManager.setSourceConnection(this.sourceConnection);

    // Set up graceful shutdown handlers
    this.setupShutdownHandlers();
  }

  /**
   * Start the relay application and all its components.
   * Requirement 1.5: THE Relay_System SHALL ensure each component has a single, well-defined responsibility
   */
  async start(): Promise<void> {
    if (this.isStarted) {
      this.logger.warn("Application is already started");
      return;
    }

    try {
      this.logger.info("Starting RelayApplication...");

      // Start HTTP server first to get the server instance
      await this.httpServer.start();

      // Set up WebSocket server on the HTTP server
      this.connectionManager.setupWebSocketServer(
        this.httpServer.getServer(),
        this.config.path
      );

      // Connect to source WebSocket
      this.sourceConnection.connect();

      // Start health monitoring
      this.healthMonitor.start();

      this.isStarted = true;
      this.logger.info("RelayApplication started successfully");
    } catch (error) {
      this.logger.error({ error }, "Failed to start RelayApplication");
      await this.stop(); // Clean up any partially started components
      throw error;
    }
  }

  /**
   * Stop the relay application gracefully.
   * Requirements 9.1, 9.2, 9.3, 9.4, 9.5: Graceful shutdown with proper cleanup
   */
  async stop(): Promise<void> {
    if (this.isShuttingDown) {
      this.logger.warn("Shutdown already in progress");
      return;
    }

    this.isShuttingDown = true;
    this.logger.info("Shutting down RelayApplication...");

    try {
      // Stop health monitoring first to prevent interference during shutdown
      // Requirement 9.3: WHEN shutting down, THE Relay_System SHALL stop all timers and intervals
      this.healthMonitor.stop();

      // Requirement 9.1: WHEN a shutdown signal is received, THE Relay_System SHALL close all client connections gracefully
      this.connectionManager.closeAllClients();

      // Requirement 9.2: WHEN shutting down, THE Relay_System SHALL close the source connection gracefully
      this.sourceConnection.disconnect();

      // Requirement 9.4: WHEN shutting down, THE Relay_System SHALL close the HTTP server gracefully
      await this.httpServer.stop();

      this.isStarted = false;
      this.logger.info("RelayApplication stopped successfully");
    } catch (error) {
      this.logger.error({ error }, "Error during shutdown");
      throw error;
    } finally {
      this.isShuttingDown = false;
    }
  }

  /**
   * Get aggregated health status from all components.
   * This method is used by HttpServer for health check endpoints.
   */
  getHealthStatus(): HealthStatus {
    return this.healthMonitor.getHealthStatus();
  }

  /**
   * Check if the application is currently running.
   */
  isRunning(): boolean {
    return this.isStarted && !this.isShuttingDown;
  }

  /**
   * Get the current configuration.
   */
  getConfig(): RelayOptions {
    return { ...this.config }; // Return a copy to prevent modification
  }

  /**
   * Get metrics instance for external access.
   */
  getMetrics(): RelayMetrics {
    return this.metrics;
  }

  /**
   * Set up graceful shutdown handlers for process signals.
   * Requirement 9.5: THE Relay_System SHALL complete shutdown within a reasonable timeout period
   */
  private setupShutdownHandlers(): void {
    const gracefulShutdown = async (signal: string) => {
      this.logger.info(`Received ${signal}, initiating graceful shutdown...`);
      
      try {
        // Set a timeout for shutdown to prevent hanging
        const shutdownTimeout = setTimeout(() => {
          this.logger.error("Shutdown timeout exceeded, forcing exit");
          process.exit(1);
        }, 10000); // 10 second timeout

        await this.stop();
        clearTimeout(shutdownTimeout);
        
        this.logger.info("Graceful shutdown completed");
        process.exit(0);
      } catch (error) {
        this.logger.error({ error }, "Error during graceful shutdown");
        process.exit(1);
      }
    };

    // Handle common shutdown signals
    process.on("SIGTERM", () => gracefulShutdown("SIGTERM"));
    process.on("SIGINT", () => gracefulShutdown("SIGINT"));

    // Handle uncaught exceptions and unhandled rejections
    process.on("uncaughtException", (error) => {
      this.logger.fatal({ error }, "Uncaught exception");
      gracefulShutdown("uncaughtException");
    });

    process.on("unhandledRejection", (reason, promise) => {
      this.logger.fatal({ reason, promise }, "Unhandled rejection");
      gracefulShutdown("unhandledRejection");
    });
  }

  /**
   * Get detailed component status for debugging and monitoring.
   * This provides more detailed information than the basic health status.
   */
  getDetailedStatus(): {
    isRunning: boolean;
    isShuttingDown: boolean;
    sourceConnected: boolean;
    clientCount: number;
    lastSourceMessage: number;
    timeSinceLastMessage: number;
    isHealthy: boolean;
  } {
    const healthStatus = this.getHealthStatus();
    
    return {
      isRunning: this.isRunning(),
      isShuttingDown: this.isShuttingDown,
      sourceConnected: healthStatus.sourceConnected,
      clientCount: healthStatus.clientCount,
      lastSourceMessage: healthStatus.lastSourceMessage,
      timeSinceLastMessage: this.healthMonitor.getTimeSinceLastSourceMessage(),
      isHealthy: healthStatus.isHealthy
    };
  }
}