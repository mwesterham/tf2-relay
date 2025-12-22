// Test setup file for property-based testing
// This file contains common test utilities and configurations

import * as fc from 'fast-check';

// Export fast-check for use in tests
export { fc };

// Common test utilities can be added here as needed
export const testConfig = {
  numRuns: 100, // Minimum 100 iterations per property test as specified in design
};

// Helper function to create test tags for property-based tests
export function createPropertyTestTag(featureName: string, propertyNumber: number, propertyText: string): string {
  return `Feature: ${featureName}, Property ${propertyNumber}: ${propertyText}`;
}