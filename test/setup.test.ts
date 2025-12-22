// Basic test to verify the property-based testing framework is set up correctly
import { describe, it, expect } from 'vitest';
import { fc, testConfig, createPropertyTestTag } from './test-setup';

describe('Testing Framework Setup', () => {
  it('should have fast-check available', () => {
    expect(fc).toBeDefined();
    expect(typeof fc.assert).toBe('function');
  });

  it('should have test configuration', () => {
    expect(testConfig.numRuns).toBe(100);
  });

  it('should create property test tags correctly', () => {
    const tag = createPropertyTestTag('relay-refactoring', 1, 'HTTP endpoint responses');
    expect(tag).toBe('Feature: relay-refactoring, Property 1: HTTP endpoint responses');
  });

  // Simple property-based test to verify framework works
  it('should run a basic property test', () => {
    fc.assert(
      fc.property(fc.integer(), (n) => {
        return n + 0 === n;
      }),
      { numRuns: testConfig.numRuns }
    );
  });
});