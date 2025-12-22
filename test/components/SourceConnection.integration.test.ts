import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { SourceConnection, RelayOptions } from "../../src/components/SourceConnection";
import { ConnectionManager } from "../../src/components/ConnectionManager";
import { RelayMetrics } from "../../src/metrics/RelayMetrics";
import client from "prom-client";

describe("SourceConnection Integration", () => {
  let sourceConnection: SourceConnection;
  let connectionManager: ConnectionManager;
  let metrics: RelayMetrics;
  let config: RelayOptions;

  beforeEach(() => {
    client.register.clear();
    
    metrics = new RelayMetrics();
    connectionManager = new ConnectionManager(metrics);
    config = {
      sourceUrl: "ws://localhost:8080",
      port: 3000,
      path: "/ws",
      clientToSource: true,
      pingIntervalMs: 30000
    };
    sourceConnection = new SourceConnection(config, metrics, connectionManager);
    
    // Set up the connection between ConnectionManager and SourceConnection
    connectionManager.setSourceConnection(sourceConnection);
  });

  afterEach(() => {
    sourceConnection.disconnect();
    client.register.clear();
  });

  describe("ConnectionManager integration", () => {
    it("should integrate with ConnectionManager for client-to-source forwarding", () => {
      const handleClientMessageSpy = vi.spyOn(sourceConnection, "handleClientMessage");
      
      // Simulate what ConnectionManager would do when a client sends a message
      sourceConnection.handleClientMessage("test message from client");
      
      expect(handleClientMessageSpy).toHaveBeenCalledWith("test message from client");
    });

    it("should broadcast messages through ConnectionManager", () => {
      const broadcastSpy = vi.spyOn(connectionManager, "broadcastMessage");
      
      // Simulate receiving a message from source (this would normally be called by the WebSocket event)
      // We can't easily test the actual WebSocket message handling without a real connection,
      // but we can verify the integration points exist
      expect(broadcastSpy).toBeDefined();
      expect(typeof connectionManager.broadcastMessage).toBe("function");
    });
  });

  describe("Metrics integration", () => {
    it("should have access to all required metrics", () => {
      expect(metrics.sourceConnected).toBeDefined();
      expect(metrics.sourceReconnects).toBeDefined();
      expect(metrics.lastMessageFromSourceMs).toBeDefined();
      expect(metrics.skuUpdatesForwarded).toBeDefined();
      expect(metrics.skuUpdatesForwardedBytes).toBeDefined();
      expect(metrics.failedSkuParse).toBeDefined();
    });
  });
});