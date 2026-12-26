/**
 * SHA-256 hex digest matching cloudflare_temp_email frontend `hashPassword`.
 */
export async function hashPassword(password: string): Promise<string> {
  if (typeof crypto === 'undefined' || !crypto.subtle) {
    throw new Error('Password hashing requires HTTPS or localhost (Web Crypto API unavailable)');
  }
  const bytes = new TextEncoder().encode(password);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}
