import { describe, expect, it } from 'vitest';
import { toolCallKeyFingerprint } from '../../src/api-key-fingerprint.js';

describe('toolCallKeyFingerprint', () => {
  it('is stable for one key and differs across keys', () => {
    const keyA = 'sk-ver-api-alpha-secret';
    const keyB = 'sk-ver-api-beta-secret';
    expect(toolCallKeyFingerprint(keyA)).toBe(toolCallKeyFingerprint(keyA));
    expect(toolCallKeyFingerprint(keyA)).not.toBe(toolCallKeyFingerprint(keyB));
  });

  it('returns hex only and never embeds the key', () => {
    const key = 'sk-ver-api-embed-me';
    const fingerprint = toolCallKeyFingerprint(key);
    expect(fingerprint).toMatch(/^[0-9a-f]{64}$/);
    expect(fingerprint).not.toContain('embed-me');
  });
});
