import {
  hostnameOf,
  isCrossSiteMutation,
  parseTrustedOrigins,
} from "@/lib/http/same-origin";

describe("hostnameOf", () => {
  it("bỏ scheme, port, path và lowercase", () => {
    expect(hostnameOf("https://Coins.Run.Place:8443/api")).toBe(
      "coins.run.place"
    );
    expect(hostnameOf("168.138.179.192:3000")).toBe("168.138.179.192");
    expect(hostnameOf("coins.run.place.")).toBe("coins.run.place");
  });

  it("lấy entry đầu tiên của X-Forwarded-Host", () => {
    expect(hostnameOf("coins.run.place, proxy.internal")).toBe(
      "coins.run.place"
    );
  });

  it("giữ IPv6 trong ngoặc vuông và bỏ port", () => {
    expect(hostnameOf("[::1]:3000")).toBe("[::1]");
  });

  it("Origin: null / rỗng → null", () => {
    expect(hostnameOf("null")).toBeNull();
    expect(hostnameOf("")).toBeNull();
    expect(hostnameOf(undefined)).toBeNull();
  });
});

describe("parseTrustedOrigins", () => {
  it("chuẩn hoá origin/hostname, bỏ trùng", () => {
    expect(
      parseTrustedOrigins("https://a.example, b.example:8080 a.example")
    ).toEqual(["a.example", "b.example"]);
  });

  it("rỗng → []", () => {
    expect(parseTrustedOrigins("")).toEqual([]);
  });
});

describe("isCrossSiteMutation", () => {
  it("request không phải mutation → không chặn", () => {
    expect(
      isCrossSiteMutation({
        method: "GET",
        origin: "https://evil.example",
        hosts: ["coins.run.place"],
      })
    ).toBe(false);
  });

  it("không có Origin (curl/scheduler) → cho qua", () => {
    expect(
      isCrossSiteMutation({ method: "POST", hosts: ["coins.run.place"] })
    ).toBe(false);
  });

  it("origin trùng host → same-origin", () => {
    expect(
      isCrossSiteMutation({
        method: "POST",
        origin: "http://168.138.179.192:3000",
        hosts: ["168.138.179.192:3000"],
      })
    ).toBe(false);
  });

  it("proxy đổi cổng (80/443 → 3000) vẫn là same-origin", () => {
    expect(
      isCrossSiteMutation({
        method: "POST",
        origin: "https://coins.run.place",
        hosts: ["coins.run.place:3000"],
      })
    ).toBe(false);
  });

  it("proxy ghi Host thành loopback nhưng có X-Forwarded-Host → cho qua", () => {
    expect(
      isCrossSiteMutation({
        method: "POST",
        origin: "http://168.138.179.192:3000",
        hosts: ["168.138.179.192", "127.0.0.1:3000", "127.0.0.1:3000"],
      })
    ).toBe(false);
  });

  it("trình duyệt báo same-origin (không proxy/nginx) → cho qua dù host đã bị ghi lại", () => {
    expect(
      isCrossSiteMutation({
        method: "POST",
        origin: "http://168.138.179.192:3000",
        secFetchSite: "same-origin",
        hosts: ["127.0.0.1:3000", "127.0.0.1:3000"],
      })
    ).toBe(false);
  });

  it("non-browser không có Sec-Fetch-Site, host thật không rõ → chặn", () => {
    expect(
      isCrossSiteMutation({
        method: "POST",
        origin: "http://168.138.179.192:3000",
        hosts: ["127.0.0.1:3000", "127.0.0.1:3000"],
      })
    ).toBe(true);
  });

  it("origin lạ → chặn", () => {
    expect(
      isCrossSiteMutation({
        method: "POST",
        origin: "https://evil.example",
        hosts: ["coins.run.place"],
      })
    ).toBe(true);
  });

  it("Sec-Fetch-Site: same-site (khác host) → vẫn chặn", () => {
    expect(
      isCrossSiteMutation({
        method: "POST",
        origin: "https://evil.example",
        secFetchSite: "same-site",
        hosts: ["coins.run.place"],
      })
    ).toBe(true);
  });

  it("X-Forwarded-Host giả + Sec-Fetch-Site: cross-site → vẫn chặn", () => {
    expect(
      isCrossSiteMutation({
        method: "POST",
        origin: "https://evil.example",
        secFetchSite: "cross-site",
        hosts: ["evil.example", "coins.run.place"],
      })
    ).toBe(true);
  });

  it("Origin: null → chặn", () => {
    expect(
      isCrossSiteMutation({
        method: "POST",
        origin: "null",
        hosts: ["coins.run.place"],
      })
    ).toBe(true);
  });

  it("origin trong CSRF_TRUSTED_ORIGINS → cho qua", () => {
    expect(
      isCrossSiteMutation({
        method: "POST",
        origin: "http://168.138.179.192:3000",
        hosts: ["127.0.0.1:3000"],
        trustedHosts: parseTrustedOrigins("168.138.179.192"),
      })
    ).toBe(false);
  });
});
