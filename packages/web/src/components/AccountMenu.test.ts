import { describe, it, expect } from 'vitest';
import { qrDataUrl } from './AccountMenu';
import { loginCodeFromUrl } from '../api/client';

describe('login link', () => {
  it('reads only a well-formed code from the URL fragment', () => {
    expect(loginCodeFromUrl('#login=abcDEF123_-abcDEF123_-abcDEF12')).toBe('abcDEF123_-abcDEF123_-abcDEF12');
    expect(loginCodeFromUrl('#login=short')).toBeNull();
    expect(loginCodeFromUrl('#login=abc/../defghijklmnopqrstu')).toBeNull();
    expect(loginCodeFromUrl('')).toBeNull();
  });

  it('renders the link as a QR code image', () => {
    expect(qrDataUrl('https://memoryink.example/#login=abc')).toMatch(/^data:image\/(gif|svg\+xml|png)/);
  });
});
