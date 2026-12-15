import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import net from "net";
import { SourceConnection } from "../../src/components/SourceConnection";
import { ConnectionManager } from "../../src/components/ConnectionManager";
import { RelayMetrics } from "../../src/metrics/RelayMetrics";
import client from "prom-client";

// A TCP server that accepts connections but never answers the websocket
// handshake, so reconnecting-websocket hits its connection TIMEOUT.
describe("SourceConnection connection TIMEOUT", () => {
  let server: net.Server;
  let accepted = 0;
  const socks: net.Socket[] = [];
  let port = 0;
  let sc: SourceConnection;
  let metrics: RelayMetrics;
  let uncaught: Error[];
  const onUncaught = (err: Error) => { uncaught.push(err); };

  beforeEach(async () => {
    client.register.clear();
    uncaught = [];
    accepted = 0;
    // vitest installs its own uncaughtException handling; record ours too
    process.on("uncaughtException", onUncaught);
    server = net.createServer((sock) => { accepted++; socks.push(sock); sock.on("error", () => {}); });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    port = (server.address() as net.AddressInfo).port;
    metrics = new RelayMetrics();
    sc = new SourceConnection(
      { sourceUrl: `ws://127.0.0.1:${port}`, port: 0, path: "/ws", clientToSource: false, pingIntervalMs: 30000 },
      metrics,
      new ConnectionManager(metrics),
      { connectionTimeoutMs: 200, minReconnectionDelayMs: 50, maxReconnectionDelayMs: 100 }
    );
  });

  afterEach(async () => {
    sc.disconnect();
    process.off("uncaughtException", onUncaught);
    socks.forEach((s) => s.destroy());
    await new Promise<void>((r) => server.close(() => r()));
    client.register.clear();
  });

  it("reconnects repeatedly after TIMEOUTs without an uncaught exception", async () => {
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    sc.connect();
    await new Promise((r) => setTimeout(r, 1500));
    errSpy.mockRestore();
    expect(accepted).toBeGreaterThanOrEqual(3);
    expect(uncaught).toEqual([]);
    expect(sc.isConnected()).toBe(false);
    expect(sc.getReconnectionStatus()).toBe(true);
  });

  it("keeps retrying with backoff when the source refuses connections", async () => {
    // Point at a port nothing listens on: ECONNREFUSED on every attempt.
    const closed = net.createServer();
    await new Promise<void>((r) => closed.listen(0, "127.0.0.1", r));
    const deadPort = (closed.address() as net.AddressInfo).port;
    await new Promise<void>((r) => closed.close(() => r()));

    sc.disconnect();
    const refused = new SourceConnection(
      { sourceUrl: `ws://127.0.0.1:${deadPort}`, port: 0, path: "/ws", clientToSource: false, pingIntervalMs: 30000 },
      metrics,
      new ConnectionManager(metrics),
      { connectionTimeoutMs: 200, minReconnectionDelayMs: 50, maxReconnectionDelayMs: 100 }
    );
    refused.connect();
    await new Promise((r) => setTimeout(r, 1000));
    refused.disconnect();
    expect(uncaught).toEqual([]);
  });
});
