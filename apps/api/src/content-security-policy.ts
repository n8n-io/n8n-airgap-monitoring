/** The submit page may only talk to this service and to the report destination. */
export function contentSecurityPolicy(destinationUrl: string | undefined): string {
  const connectSrc = destinationUrl === undefined ? "'self'" : `'self' ${new URL(destinationUrl).origin}`;
  return ["default-src 'self'", `connect-src ${connectSrc}`, "base-uri 'none'", "form-action 'none'"].join("; ");
}
