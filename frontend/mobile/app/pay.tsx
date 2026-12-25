import { Redirect, useLocalSearchParams } from "expo-router";

/**
 * Entry point for inbound payment requests: `veil://pay?…`,
 * `https://app.useveilapp.xyz/pay?…`, and SEP-7 `web+stellar:pay?…` URIs, all of
 * which `lib/deepLinks.ts` normalises onto this route.
 *
 * It deliberately holds no UI of its own — it hands the request to the send
 * screen so the form arrives prefilled. A SEP-7 request goes there whole, as the
 * URI it came as: Send reads it the way it reads a scanned one, with the network
 * it names, and takes all of it or none (services/send.ts). What comes here is
 * passed on as it is, because Send turns it back (`carried`).
 */
export default function Pay() {
  const params = useLocalSearchParams<{
    to?: string;
    amount?: string;
    asset?: string;
    issuer?: string;
    memo?: string;
    // SEP-7 memo kind (text/id/hash/return): the send flow validates the memo
    // against it before submit (#704).
    memo_type?: string;
    network?: string;
    n?: string;
    uri?: string;
  }>();

  if (typeof params.uri === "string" && params.uri) return <Redirect href={{ pathname: "/send", params: { link: params.uri } }} />;

  const forwarded: Record<string, string> = {};
  for (const key of ["to", "amount", "asset", "issuer", "memo", "memo_type", "network", "n"] as const) {
    const value = params[key];
    if (typeof value === "string" && value) forwarded[key] = value;
  }

  return <Redirect href={{ pathname: "/send", params: forwarded }} />;
}
