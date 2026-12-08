import { createHmac } from "node:crypto";

/**
 * Signs a TikTok Shop Open API request (API version 202309 and later).
 *
 * 1. Take every query parameter except `sign` and `access_token`, sorted by key.
 * 2. Join them as `{key}{value}` and put the request path in front.
 * 3. Append the raw body, unless the request is multipart/form-data.
 * 4. Wrap the string in the app secret on both sides.
 * 5. HMAC-SHA256 it with the app secret as the key; the hex digest is the sign.
 */
export function signRequest(params: {
  path: string;
  query: Record<string, string>;
  body?: string;
  isMultipart?: boolean;
  appSecret: string;
}): string {
  const { path, query, body, isMultipart, appSecret } = params;
  const parameterString = Object.keys(query)
    .filter((key) => key !== "sign" && key !== "access_token")
    .sort()
    .map((key) => `${key}${query[key]}`)
    .join("");

  let input = `${path}${parameterString}`;
  if (!isMultipart && body) input += body;

  return createHmac("sha256", appSecret)
    .update(`${appSecret}${input}${appSecret}`)
    .digest("hex");
}
