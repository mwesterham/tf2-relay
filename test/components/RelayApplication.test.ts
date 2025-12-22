import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { RelayApplication } from "../../src/components/RelayApplication";
import { RelayMetrics } from "../../src/metrics/RelayMetrics";
import { RelayOptions } from "../../src/components/HttpServer";
import client from "prom-client";

describe("RelayApplication", () => {
  let app: RelayApplication;
  let metrics: RelayMetrics;
  let config: RelayOptions;

  beforeEach(() => {
    // Clear the metrics registry before each test
    client.register.clear();
    
    metrics = new RelayMetrics();
    config = {
      sourceUrl: "ws://localhost:8080",
      port: 3000,
      path: "/test",
      clientToSource: false,
      pingIntervalMs: 1000
    };
    app = new RelayApplication(config, metrics);
  });

  afterEach(async () => {
    if (app.isRunning()) {
      await app.stop();
    }
  });

  it("should create RelayApplication with all components", () => {
    expect(app).toBeDefined();
    expect(app.isRunning()).toBe(false);
  });

  it("should start and stop gracefully", async () => {
    expect(app.isRunning()).toBe(false);
    
    await app.start();
    expect(app.isRunning()).toBe(true);
    
    await app.stop();
    expect(app.isRunning()).toBe(false);
  });

  it("should provide health status", async () => {
    const healthStatus = app.getHealthStatus();
    
    expect(healthStatus).toHaveProperty("sourceConnected");
    expect(healthStatus).toHaveProperty("clientCount");
    expect(healthStatus).toHaveProperty("lastSourceMessage");
    expect(healthStatus).toHaveProperty("isHealthy");
    
    expect(typeof healthStatus.sourceConnected).toBe("boolean");
    expect(typeof healthStatus.clientCount).toBe("number");
    expect(typeof healthStatus.lastSourceMessage).toBe("number");
    expect(typeof healthStatus.isHealthy).toBe("boolean");
  });

  it("should provide detailed status", async () => {
    const detailedStatus = app.getDetailedStatus();
    
    expect(detailedStatus).toHaveProperty("isRunning");
    expect(detailedStatus).toHaveProperty("isShuttingDown");
    expect(detailedStatus).toHaveProperty("sourceConnected");
    expect(detailedStatus).toHaveProperty("clientCount");
    expect(detailedStatus).toHaveProperty("lastSourceMessage");
    expect(detailedStatus).toHaveProperty("timeSinceLastMessage");
    expect(detailedStatus).toHaveProperty("isHealthy");
  });

  it("should return configuration copy", () => {
    const returnedConfig = app.getConfig();
    
    expect(returnedConfig).toEqual(config);
    expect(returnedConfig).not.toBe(config); // Should be a copy, not the same reference
  });

  it("should return metrics instance", () => {
    const returnedMetrics = app.getMetrics();
    expect(returnedMetrics).toBe(metrics); // Should be the same instance
  });

  it("should handle multiple start calls gracefully", async () => {
    await app.start();
    expect(app.isRunning()).toBe(true);
    
    // Second start should not throw
    await app.start();
    expect(app.isRunning()).toBe(true);
    
    await app.stop();
  });

  it("should handle stop when not started", async () => {
    expect(app.isRunning()).toBe(false);
    
    // Should not throw
    await app.stop();
    expect(app.isRunning()).toBe(false);
  });
});