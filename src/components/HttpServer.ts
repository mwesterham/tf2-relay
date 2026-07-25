import http from "http";
import pino from "pino";
import { RelayMetrics } from "../metrics/RelayMetrics.js";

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
 * HttpServer handles HTTP request processing for health checks and metrics endpoints.
 * 
 * Responsibilities:
 * - Handle HTTP requests for health check endpoint (/healthz)
 * - Handle HTTP requests for metrics endpoint (/metrics)
 * - Provide appropriate error responses for invalid requests
 * - Manage HTTP server lifecycle (start/stop)
 * 
 * Requirements: 2.1, 2.2, 2.3, 2.4
 */
export class HttpServer {
  private logger = pino({ level: process.env.LOG_LEVEL ?? "info" });
  private server: http.Server;

  constructor(
    private config: RelayOptions,
    private metrics: RelayMetrics,
    private getHealthStatus: () => HealthStatus
  ) {
    this.server = http.createServer(this.handleHttpRequest.bind(this));
  }

  /**
   * Start the HTTP server on the configured port.
   */
  async start(): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      this.server.listen(this.config.port, (err?: Error) => {
        if (err) {
          this.logger.error({ err }, "Failed to start HTTP server");
          reject(err);
        } else {
          this.logger.info(`HTTP server listening on port ${this.config.port}`);
          resolve();
        }
      });
    });
  }

  /**
   * Stop the HTTP server gracefully.
   */
  async stop(): Promise<void> {
    return new Promise<void>((resolve) => {
      this.server.close(() => {
        this.logger.info("HTTP server closed");
        resolve();
      });
    });
  }

  /**
   * Get the underlying HTTP server instance.
   * This is needed for WebSocket server setup.
   */
  getServer(): http.Server {
    return this.server;
  }

  /**
   * Handle incoming HTTP requests.
   * Requirement 2.1: WHEN an HTTP request is made to /healthz, THE HTTP_Server SHALL return connection status
   * Requirement 2.2: WHEN an HTTP request is made to /metrics, THE HTTP_Server SHALL return metrics data
   * Requirement 2.3: WHEN an invalid HTTP request is made, THE HTTP_Server SHALL return appropriate error responses
   */
  private async handleHttpRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    try {
      // Requirement 2.1: Handle health check endpoint
      if (req.url === "/healthz") {
        await this.handleHealthCheck(res);
        return;
      }

      // Requirement 2.2: Handle metrics endpoint
      if (req.url === "/metrics") {
        await this.handleMetrics(res);
        return;
      }

      // Requirement 2.3: Handle invalid requests
      this.handleNotFound(res);
    } catch (error) {
      this.handleServerError(res, error);
    }
  }

  /**
   * Handle health check requests.
   * Requirement 2.1: WHEN an HTTP request is made to /healthz, THE HTTP_Server SHALL return connection status without involving WebSocket logic
   */
  private async handleHealthCheck(res: http.ServerResponse): Promise<void> {
    const healthStatus = this.getHealthStatus();

    // Return "ok" (200) if healthy, "degraded" (503) if not - status code matters
    // for k8s httpGet probes, which only inspect the response code, not the body.
    const status = healthStatus.isHealthy ? "ok" : "degraded";
    res.writeHead(healthStatus.isHealthy ? 200 : 503, {
      "Content-Type": "text/plain",
      "Cache-Control": "no-cache"
    });
    res.end(status);

    this.logger.debug({ 
      healthStatus, 
      response: status 
    }, "Health check request handled");
  }

  /**
   * Handle metrics requests.
   * Requirement 2.2: WHEN an HTTP request is made to /metrics, THE HTTP_Server SHALL return metrics data from the Metrics_Collector
   */
  private async handleMetrics(res: http.ServerResponse): Promise<void> {
    try {
      const metricsData = await this.metrics.getMetrics();
      const contentType = this.metrics.getContentType();

      res.writeHead(200, { 
        "Content-Type": contentType,
        "Cache-Control": "no-cache"
      });
      res.end(metricsData);

      this.logger.debug("Metrics request handled successfully");
    } catch (error) {
      this.logger.error({ error }, "Failed to retrieve metrics");
      this.handleServerError(res, error);
    }
  }

  /**
   * Handle requests to unknown endpoints.
   * Requirement 2.3: WHEN an invalid HTTP request is made, THE HTTP_Server SHALL return appropriate error responses
   */
  private handleNotFound(res: http.ServerResponse): void {
    res.writeHead(404, { 
      "Content-Type": "text/plain",
      "Cache-Control": "no-cache"
    });
    res.end("Not Found");

    this.logger.debug("404 response sent for unknown endpoint");
  }

  /**
   * Handle server errors during request processing.
   * Requirement 2.3: Provide appropriate error responses for server errors
   */
  private handleServerError(res: http.ServerResponse, error: unknown): void {
    this.logger.error({ error }, "Internal server error during request handling");

    // Only send response if headers haven't been sent yet
    if (!res.headersSent) {
      res.writeHead(500, { 
        "Content-Type": "text/plain",
        "Cache-Control": "no-cache"
      });
      res.end("Internal Server Error");
    }
  }
}