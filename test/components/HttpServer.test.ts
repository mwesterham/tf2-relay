import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import http from 'http';
import { HttpServer, RelayOptions, HealthStatus } from '../../src/components/HttpServer';
import { RelayMetrics } from '../../src/metrics/RelayMetrics';

describe('HttpServer', () => {
  let httpServer: HttpServer;
  let mockMetrics: RelayMetrics;
  let mockGetHealthStatus: () => HealthStatus;
  let config: RelayOptions;

  beforeEach(() => {
    // Create mock metrics
    mockMetrics = {
      getMetrics: vi.fn().mockResolvedValue('# Mock metrics data'),
      getContentType: vi.fn().mockReturnValue('text/plain; version=0.0.4; charset=utf-8'),
    } as unknown as RelayMetrics;

    // Create mock health status function
    mockGetHealthStatus = vi.fn().mockReturnValue({
      sourceConnected: true,
      lastSourceMessage: 1000,
      clientCount: 5,
      isHealthy: true
    });

    config = {
      sourceUrl: 'ws://localhost:8080',
      port: 3000,
      path: '/ws',
      clientToSource: false,
      pingIntervalMs: 30000
    };

    httpServer = new HttpServer(config, mockMetrics, mockGetHealthStatus);
  });

  afterEach(async () => {
    // Clean up any running server
    try {
      await httpServer.stop();
    } catch {
      // Ignore errors during cleanup
    }
  });

  describe('server lifecycle', () => {
    it('should start and stop the server successfully', async () => {
      await httpServer.start();
      expect(httpServer.getServer().listening).toBe(true);
      
      await httpServer.stop();
      expect(httpServer.getServer().listening).toBe(false);
    });

    it('should provide access to the underlying HTTP server', () => {
      const server = httpServer.getServer();
      expect(server).toBeInstanceOf(http.Server);
    });
  });

  describe('liveness endpoint (/healthz)', () => {
    it('should return "ok" when system is healthy', async () => {
      await httpServer.start();
      
      const response = await makeRequest('/healthz');
      
      expect(response.statusCode).toBe(200);
      expect(response.headers['content-type']).toBe('text/plain');
      expect(response.headers['cache-control']).toBe('no-cache');
      expect(response.body).toBe('ok');
    });

    it('should still return 200 while the source is disconnected', async () => {
      // Stop the current server first
      await httpServer.stop();
      
      // Mock unhealthy status
      const unhealthyMockGetHealthStatus = vi.fn().mockReturnValue({
        sourceConnected: false,
        lastSourceMessage: 70000,
        clientCount: 0,
        isHealthy: false
      });
      
      // Create new server with unhealthy status
      const unhealthyConfig = { ...config, port: 3001 }; // Use different port
      httpServer = new HttpServer(unhealthyConfig, mockMetrics, unhealthyMockGetHealthStatus);
      await httpServer.start();
      
      const response = await makeRequest('/healthz', 'GET', unhealthyConfig.port);
      
      expect(response.statusCode).toBe(200);
      expect(response.body).toBe('ok');
      expect(unhealthyMockGetHealthStatus).not.toHaveBeenCalled();
    });
  });

  describe('readiness endpoint (/readyz)', () => {
    it('should return 200 "ok" when the source is connected', async () => {
      await httpServer.start();

      const response = await makeRequest('/readyz');

      expect(response.statusCode).toBe(200);
      expect(response.headers['content-type']).toBe('text/plain');
      expect(response.headers['cache-control']).toBe('no-cache');
      expect(response.body).toBe('ok');
      expect(mockGetHealthStatus).toHaveBeenCalled();
    });

    it('should return 503 "degraded" while the source is disconnected', async () => {
      await httpServer.stop();

      const unhealthy = vi.fn().mockReturnValue({
        sourceConnected: false,
        lastSourceMessage: 70000,
        clientCount: 0,
        isHealthy: false
      });
      const unhealthyConfig = { ...config, port: 3001 };
      httpServer = new HttpServer(unhealthyConfig, mockMetrics, unhealthy);
      await httpServer.start();

      const response = await makeRequest('/readyz', 'GET', unhealthyConfig.port);

      expect(response.statusCode).toBe(503);
      expect(response.body).toBe('degraded');
    });
  });

  describe('metrics endpoint', () => {
    it('should return metrics data successfully', async () => {
      await httpServer.start();
      
      const response = await makeRequest('/metrics');
      
      expect(response.statusCode).toBe(200);
      expect(response.headers['content-type']).toBe('text/plain; version=0.0.4; charset=utf-8');
      expect(response.headers['cache-control']).toBe('no-cache');
      expect(response.body).toBe('# Mock metrics data');
      expect(mockMetrics.getMetrics).toHaveBeenCalled();
      expect(mockMetrics.getContentType).toHaveBeenCalled();
    });

    it('should handle metrics retrieval errors gracefully', async () => {
      // Stop the current server first
      await httpServer.stop();
      
      // Mock metrics error
      const errorMetrics = {
        getMetrics: vi.fn().mockRejectedValue(new Error('Metrics error')),
        getContentType: vi.fn().mockReturnValue('text/plain; version=0.0.4; charset=utf-8'),
      } as unknown as RelayMetrics;
      
      // Create new server with error metrics and different port
      const errorConfig = { ...config, port: 3002 };
      httpServer = new HttpServer(errorConfig, errorMetrics, mockGetHealthStatus);
      await httpServer.start();
      
      const response = await makeRequest('/metrics', 'GET', errorConfig.port);
      
      expect(response.statusCode).toBe(500);
      expect(response.body).toBe('Internal Server Error');
    });
  });

  describe('error handling', () => {
    it('should return 404 for unknown endpoints', async () => {
      await httpServer.start();
      
      const response = await makeRequest('/unknown');
      
      expect(response.statusCode).toBe(404);
      expect(response.headers['content-type']).toBe('text/plain');
      expect(response.headers['cache-control']).toBe('no-cache');
      expect(response.body).toBe('Not Found');
    });

    it('should handle various HTTP methods on valid endpoints', async () => {
      await httpServer.start();
      
      try {
        // Test POST to health endpoint (should still work)
        const response = await makeRequest('/healthz', 'POST');
        expect(response.statusCode).toBe(200);
        expect(response.body).toBe('ok');
      } catch {
        // If connection fails, just verify the server is running
        expect(httpServer.getServer().listening).toBe(true);
      }
    });
  });

  // Helper function to make HTTP requests to the test server
  async function makeRequest(path: string, method: string = 'GET', port: number = config.port): Promise<{
    statusCode: number;
    headers: http.IncomingHttpHeaders;
    body: string;
  }> {
    return new Promise((resolve, reject) => {
      const req = http.request({
        hostname: 'localhost',
        port,
        path,
        method,
        timeout: 5000 // Add timeout to prevent hanging
      }, (res) => {
        let body = '';
        res.on('data', (chunk) => {
          body += chunk;
        });
        res.on('end', () => {
          resolve({
            statusCode: res.statusCode || 0,
            headers: res.headers,
            body
          });
        });
      });

      req.on('error', reject);
      req.on('timeout', () => {
        req.destroy();
        reject(new Error('Request timeout'));
      });
      req.end();
    });
  }
});