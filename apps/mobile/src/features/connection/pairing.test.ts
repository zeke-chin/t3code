import { resolveRemotePairingTarget } from "@t3tools/shared/remote";
import { describe, expect, it } from "vite-plus/test";

import {
  buildPairingUrl,
  extractPairingUrlFromQrPayload,
  parsePairingUrl,
  tailnetPairingTarget,
} from "./pairing";

describe("buildPairingUrl", () => {
  it("uses HTTP for a schemeless IP address", () => {
    expect(buildPairingUrl("192.168.1.100:3773", "pairing-token")).toBe(
      "http://192.168.1.100:3773/#token=pairing-token",
    );
  });

  it("keeps HTTPS as the default for a schemeless hostname", () => {
    expect(buildPairingUrl("remote.example.com", "pairing-token")).toBe(
      "https://remote.example.com/#token=pairing-token",
    );
  });

  it("pairs with the address's own origin when the address carries a query", () => {
    const pairingUrl = buildPairingUrl(
      "https://remote.example.com/?host=https%3A%2F%2Fother.example.com",
      "pairing-token",
    );

    expect(pairingUrl).toBe("https://remote.example.com/#token=pairing-token");
    expect(resolveRemotePairingTarget({ pairingUrl })).toEqual({
      credential: "pairing-token",
      httpBaseUrl: "https://remote.example.com/",
      wsBaseUrl: "wss://remote.example.com/",
    });
  });
});

describe("extractPairingUrlFromQrPayload", () => {
  it.each(["t3code", "t3code-dev", "t3code-preview", "t3nitro", "t3nitro-dev"])(
    "unwraps %s:// deep links that carry an encoded pairing url",
    (scheme) => {
      expect(
        extractPairingUrlFromQrPayload(
          `${scheme}://pair?pairingUrl=https%3A%2F%2Fremote.example.com%2Fpair%23token%3Dpairing-token`,
        ),
      ).toBe("https://remote.example.com/pair#token=pairing-token");
    },
  );
});

describe("parsePairingUrl", () => {
  it("reads hosted pairing links into backend host fields", () => {
    expect(
      parsePairingUrl(
        "https://app.t3.codes/pair?host=https%3A%2F%2Fdesktop.tailnet.ts.net%2F#token=pairing-token",
      ),
    ).toEqual({
      host: "https://desktop.tailnet.ts.net",
      code: "pairing-token",
    });
  });
});

describe("tailnetPairingTarget", () => {
  it("preserves the pairing link's port and defaults only a bare IP to T3's port", () => {
    expect(tailnetPairingTarget("100.64.0.1")).toBe("100.64.0.1:3773");
    expect(tailnetPairingTarget("http://100.127.255.254:4900")).toBe("100.127.255.254:4900");
    expect(tailnetPairingTarget("http://100.100.1.2")).toBe("100.100.1.2:80");
  });
  it("accepts Tailscale Serve URLs and keeps distinct HTTPS ports on one host", () => {
    expect(tailnetPairingTarget("https://Mac.Example.ts.net/")).toBe(
      "https://mac.example.ts.net:443",
    );
    expect(tailnetPairingTarget("https://mac.example.ts.net:8443")).toBe(
      "https://mac.example.ts.net:8443",
    );
  });
  it.each([
    "",
    "127.0.0.1:43773",
    "100.128.0.1:3773",
    "100.63.0.1:3773",
    "https://100.64.1.2:443",
    "100.64.1.2:0",
    "http://other@100.64.1.2:3773",
    "https://node.ts.net",
    "https://mac.example.ts.net:65536",
    "https://mac.example.ts.net:0",
    "https://other@mac.example.ts.net:8443",
    "https://mac.example.ts.net.evil.test",
    "http://mac.example.ts.net:8443",
    "https://mac.example.ts.net/path",
    "https://mac.example.ts.net/?token=x",
    "https://mac.example.ts.net/#token=x",
    "100.64.256.100",
    "100.64.01.2",
  ])("does not forward to %s", (input) => {
    expect(tailnetPairingTarget(input)).toBeNull();
  });
});
