import {
  assertPublicHttpUrl,
  safeFetch,
  UnsafeUrlError,
  __setSafeFetchResolver,
} from "../safe-fetch";

describe("SSRF guard", () => {
  it.each([
    "http://127.0.0.1:8080/v1",
    "http://127.1.2.3/v1",
    "http://10.0.0.5/v1",
    "http://172.16.0.9/v1",
    "http://192.168.1.10/v1",
    "http://169.254.169.254/latest/meta-data",
    "http://100.64.0.1/v1",
    "http://0.0.0.0/v1",
    "http://224.0.0.1/v1",
    "http://[::1]/v1",
    "http://[fe80::1]/v1",
    "http://[fc00::1]/v1",
  ])("chặn địa chỉ nội bộ %s", async (url) => {
    await expect(assertPublicHttpUrl(url)).rejects.toBeInstanceOf(UnsafeUrlError);
  });

  it("chặn hostname resolve về IP nội bộ", async () => {
    __setSafeFetchResolver(async () => [{ address: "10.1.2.3" }]);
    await expect(assertPublicHttpUrl("http://internal.example/v1")).rejects.toBeInstanceOf(
      UnsafeUrlError
    );
  });

  it("production: hostname không resolve được cũng bị chặn", async () => {
    const env = process.env as Record<string, string | undefined>;
    const previous = env.NODE_ENV;
    env.NODE_ENV = "production";
    __setSafeFetchResolver(async () => {
      throw new Error("ENOTFOUND");
    });
    try {
      await expect(assertPublicHttpUrl("http://nxdomain.example/v1")).rejects.toBeInstanceOf(
        UnsafeUrlError
      );
    } finally {
      env.NODE_ENV = previous;
      __setSafeFetchResolver(null);
    }
  });

  it.each(["file:///etc/passwd", "ftp://example.com/x", "gopher://example.com"])(
    "chặn scheme %s",
    async (url) => {
      await expect(assertPublicHttpUrl(url)).rejects.toBeInstanceOf(UnsafeUrlError);
    }
  );

  it("chặn URL có credentials", async () => {
    await expect(assertPublicHttpUrl("https://user:pass@example.com/v1")).rejects.toBeInstanceOf(
      UnsafeUrlError
    );
  });

  afterEach(() => {
    __setSafeFetchResolver(null);
  });

  it("cho qua hostname công khai", async () => {
    const url = await assertPublicHttpUrl("https://api.test/v1");
    expect(url.hostname).toBe("api.test");
  });

  it("safeFetch không gọi fetch khi URL bị chặn", async () => {
    const fetchSpy = jest.spyOn(global, "fetch");
    try {
      await expect(safeFetch("http://169.254.169.254/latest/meta-data")).rejects.toBeInstanceOf(
        UnsafeUrlError
      );
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("safeFetch kiểm tra lại từng redirect hop", async () => {
    const fetchSpy = jest
      .spyOn(global, "fetch")
      .mockResolvedValueOnce(
        new Response(null, {
          status: 302,
          headers: { location: "http://127.0.0.1:8080/steal" },
        })
      );
    try {
      await expect(safeFetch("https://api.test/v1")).rejects.toBeInstanceOf(UnsafeUrlError);
    } finally {
      fetchSpy.mockRestore();
    }
  });
});
