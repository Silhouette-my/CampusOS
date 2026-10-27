import { describe, expect, it } from "vitest";
import { CookieJar, defaultCookiePath } from "./zjuAuthCookies";

describe("authentication cookie default paths", () => {
  it.each([["/cas/login", "/cas"], ["/cas/", "/cas"], ["/login", "/"], ["/", "/"]])("defaults %s to %s", (path, expected) => {
    expect(defaultCookiePath(new URL(`https://zjuam.zju.edu.cn${path}`))).toBe(expected);
  });

  it("matches the default directory itself and its children but not a path prefix", () => {
    const jar = new CookieJar();
    jar.store("https://zjuam.zju.edu.cn/cas/login", ["session=synthetic"]);
    expect(jar.header("https://zjuam.zju.edu.cn/cas")).toBe("session=synthetic");
    expect(jar.header("https://zjuam.zju.edu.cn/cas/next")).toBe("session=synthetic");
    expect(jar.header("https://zjuam.zju.edu.cn/case")).toBeNull();
  });
});

describe("authentication cookie expiry", () => {
  it.each([
    "Expires=Thu, 01 Jan 1970 00:00:00 GMT; Max-Age=3600",
    "Max-Age=3600; Expires=Thu, 01 Jan 1970 00:00:00 GMT"
  ])("gives Max-Age precedence regardless of attribute order: %s", attributes => {
    const jar = new CookieJar();
    jar.store("https://zjuam.zju.edu.cn/cas/login", [`session=synthetic; Path=/; ${attributes}`]);
    expect(jar.header("https://zjuam.zju.edu.cn/cas/login")).toBe("session=synthetic");
  });

  it("removes expired and explicitly deleted cookies", () => {
    const jar = new CookieJar();
    const url = "https://zjuam.zju.edu.cn/cas/login";
    jar.store(url, ["session=synthetic; Path=/"]);
    jar.store(url, ["session=synthetic; Path=/; Max-Age=0; Expires=Thu, 01 Jan 2099 00:00:00 GMT"]);
    expect(jar.header(url)).toBeNull();
    jar.store(url, ["session=synthetic; Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT"]);
    expect(jar.header(url)).toBeNull();
  });
});
