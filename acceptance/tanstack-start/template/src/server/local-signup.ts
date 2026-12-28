export function permitsLocalSignup(baseURL: string, trustedOrigin: string, flag: unknown): boolean {
  if (flag !== "1" || baseURL !== trustedOrigin) return false;
  try {
    const url = new URL(baseURL);
    return url.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
  } catch {
    return false;
  }
}
