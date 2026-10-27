import { describe, expect, it, vi } from "vitest";
import { createZjuUnifiedAuthClient } from "./zjuUnifiedAuth";
import { ZjuUnifiedAuthError } from "./zjuAuthContracts";
import type { ZjuAuthHttpRequest, ZjuAuthHttpResponse, ZjuAuthTransport } from "./zjuAuthContracts";
import { createFetchZjuLearningDownloadTransport, createNodeHttpsZjuAuthTransport } from "./zjuAuthTransports";

const modulus = `c7${"f".repeat(126)}`;

const authenticatedContext = Buffer.from(
  JSON.stringify({
    anonymous: false,
    userId: "authenticated-user-id",
    roles: ["STUDENT"]
  }),
  "utf8"
).toString("base64");

const response = (
  status: number,
  body: string,
  headers: ZjuAuthHttpResponse["headers"] = {}
): ZjuAuthHttpResponse => ({ status, body, headers });

const createSequenceTransport = (
  responses: ZjuAuthHttpResponse[]
): {
  requests: ZjuAuthHttpRequest[];
  transport: ZjuAuthTransport;
} => {
  const requests: ZjuAuthHttpRequest[] = [];
  const transport = vi.fn(async (request: ZjuAuthHttpRequest) => {
    requests.push(request);
    const nextResponse = responses.shift();

    if (!nextResponse) {
      throw new Error(`Unexpected request: ${request.method} ${request.url}`);
    }

    return nextResponse;
  });

  return { requests, transport };
};

const createRoutingTransport = (
  route: (request: ZjuAuthHttpRequest) => ZjuAuthHttpResponse
): {
  requests: ZjuAuthHttpRequest[];
  transport: ZjuAuthTransport;
} => {
  const requests: ZjuAuthHttpRequest[] = [];
  const transport = vi.fn(async (request: ZjuAuthHttpRequest) => {
    requests.push(request);
    return route(request);
  });

  return { requests, transport };
};

const createAuthenticatedUndergraduateTransport = (options: {
  includeRoute?: boolean;
  context?: string;
  studentId?: string;
  points?: { second: string | number | null; third: string | number | null; fourth: string | number | null };
} = {}) => createRoutingTransport((request) => {
  const target = new URL(request.url);
  const service = target.searchParams.get("service");
  if (request.method === "GET" && target.pathname === "/cas/login" && !service) {
    return response(200, '<form><input value="e1s1" type="hidden" name="execution"></form>', {
      "set-cookie": ["_csrf=csrf-value; Path=/cas; Secure; HttpOnly", "_pv0=visitor-value; Path=/; Secure"]
    });
  }
  if (target.pathname === "/cas/v2/getPubKey") {
    return response(200, JSON.stringify({ modulus, exponent: "10001" }));
  }
  if (request.method === "POST" && target.pathname === "/cas/login") {
    return response(302, "", {
      "set-cookie": ["iPlanetDirectoryPro=sso-value; Domain=.zju.edu.cn; Path=/; Secure; HttpOnly"]
    });
  }
  if (target.pathname === "/cas/login" && service === UNDERGRADUATE_ACADEMIC_SERVICE_URL_FOR_TEST) {
    return response(302, "", { location: `${UNDERGRADUATE_ACADEMIC_SERVICE_URL_FOR_TEST}?ticket=ST-sensitive` });
  }
  if (target.hostname === "zdbk.zju.edu.cn" && target.searchParams.get("ticket") === "ST-sensitive") {
    const cookies = ["JSESSIONID=academic-session; Path=/jwglxt; HttpOnly"];
    if (options.includeRoute !== false) cookies.push("route=route-value; Path=/jwglxt; HttpOnly");
    return response(302, "", { "set-cookie": cookies });
  }
  if (target.hostname === "courses.zju.edu.cn" && target.pathname === "/user/index" && !target.searchParams.has("authenticated")) {
    return response(302, "", { location: "https://identity.zju.edu.cn/auth/continue" });
  }
  if (target.hostname === "identity.zju.edu.cn") {
    return response(200, '<meta http-equiv="refresh" content="0;url=https://courses.zju.edu.cn/user/index?authenticated=1">');
  }
  if (target.hostname === "courses.zju.edu.cn" && target.pathname === "/user/index") {
    return response(200, "learning home", { "set-cookie": ["session=learning-session; Path=/; Secure; HttpOnly"] });
  }
  if (target.pathname === "/cas/login" && service === "https://sztz.zju.edu.cn/dekt/") {
    return response(302, "", { location: "https://sztz.zju.edu.cn/dekt/?ticket=ST-quality-sensitive" });
  }
  if (target.hostname === "sztz.zju.edu.cn" && target.pathname === "/dekt/" && target.searchParams.get("ticket") === "ST-quality-sensitive") {
    return response(200, "quality development home", {
      "set-cookie": ["SESSION=quality-session; Path=/dekt; Secure; HttpOnly; SameSite=Lax"]
    });
  }
  if (target.pathname === "/dekt/ctx") {
    return response(200, JSON.stringify({ success: true, code: 0, data: options.context ?? authenticatedContext }));
  }
  if (target.pathname === "/dekt/student/home/getMyInfo") {
    const points = options.points ?? { second: 3.45, third: 1, fourth: 0 };
    return response(200, JSON.stringify({
      code: 0,
      extend: { myInfo: { xh: options.studentId ?? "3240100001", dektJf: points.second, dsktJf: points.third, dsiktJf: points.fourth } }
    }));
  }
  throw new Error(`Unexpected request: ${request.method} ${request.url}`);
});

const UNDERGRADUATE_ACADEMIC_SERVICE_URL_FOR_TEST =
  "https://zdbk.zju.edu.cn/jwglxt/xtgl/login_ssologin.html";

describe("ZjuUnifiedAuthClient", () => {
  it("does not retry an old SSO failure after another pending service is invalidated", async () => {
    const routed = createAuthenticatedUndergraduateTransport();
    let release!: () => void;
    let started!: () => void;
    let passwordSubmissions = 0;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const profileStarted = new Promise<void>(resolve => { started = resolve; });
    const transport: ZjuAuthTransport = async request => {
      const target = new URL(request.url);
      if (request.method === "POST" && target.pathname === "/cas/login") passwordSubmissions++;
      if (target.hostname === "courses.zju.edu.cn" && target.pathname === "/user/index") return response(401, "expired SSO");
      const result = await routed.transport(request);
      if (target.pathname === "/dekt/student/home/getMyInfo") {
        started();
        await gate;
      }
      return result;
    };
    const client = createZjuUnifiedAuthClient({ transport });
    const login = client.authenticate({ username: "3240100001", password: "synthetic-password", program: "undergraduate" });
    await profileStarted;
    client.clearServiceSessions();
    release();
    await expect(login).rejects.toThrow("账号连接已变更");
    expect(passwordSubmissions).toBe(1);
  });

  it("does not commit a completed multi-service login after sessions were cleared", async () => {
    const routed = createAuthenticatedUndergraduateTransport();
    let release!: () => void;
    let started!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const profileStarted = new Promise<void>(resolve => { started = resolve; });
    const transport: ZjuAuthTransport = async request => {
      const result = await routed.transport(request);
      if (new URL(request.url).pathname === "/dekt/student/home/getMyInfo") {
        started();
        await gate;
      }
      return result;
    };
    const client = createZjuUnifiedAuthClient({ transport });
    const login = client.authenticate({ username: "3240100001", password: "synthetic-password", program: "undergraduate" });
    await profileStarted;
    client.clearServiceSessions();
    release();
    await expect(login).rejects.toThrow("账号连接已变更");
  });

  it("rejects non-HTTPS requests in the native transport", async () => {
    const transport = createNodeHttpsZjuAuthTransport();

    await expect(
      transport({
        method: "GET",
        url: "http://zjuam.zju.edu.cn/cas/login",
        headers: {},
        signal: new AbortController().signal
      })
    ).rejects.toMatchObject({
      code: "protocol-error",
      message: "统一认证请求必须使用 HTTPS。"
    });
  });

  it("reuses an opaque undergraduate session without exposing service cookies", async () => {
    const { requests, transport } = createSequenceTransport([
      response(200, '<input name="execution" value="e1s1">'),
      response(200, JSON.stringify({ modulus, exponent: "10001" })),
      response(302, "", {
        "set-cookie": ["iPlanetDirectoryPro=sso-value; Path=/; Secure"]
      }),
      response(302, "", {
        location:
          "https://zdbk.zju.edu.cn/jwglxt/xtgl/login_ssologin.html?ticket=ST-academic"
      }),
      response(302, "", {
        "set-cookie": [
          "JSESSIONID=academic-session; Path=/jwglxt; HttpOnly",
          "route=route-value; Path=/jwglxt; HttpOnly"
        ]
      }),
      response(200, JSON.stringify({ kbList: [] })),
      response(200, "null"),
      response(200, JSON.stringify({ items: [] })),
      response(200, JSON.stringify({ items: [] }))
    ]);
    const client = createZjuUnifiedAuthClient({ transport });
    const credentials = {
      username: "3240100001",
      password: "real password"
    };

    const first = await client.requestUndergraduateService(credentials, {
      operation: "timetable",
      academicYearStart: 2025,
      season: "2|夏"
    });
    const second = await client.requestUndergraduateService(credentials, {
      operation: "timetable",
      academicYearStart: 2026,
      season: "1|秋"
    });
    const exams = await client.requestUndergraduateService(credentials, {
      operation: "exams"
    });
    const grades = await client.requestUndergraduateService(credentials, {
      operation: "grades"
    });

    expect(first).toEqual(
      expect.objectContaining({ status: 200, body: JSON.stringify({ kbList: [] }) })
    );
    expect(second).toEqual(
      expect.objectContaining({ status: 200, body: "null" })
    );
    expect(exams).toEqual(
      expect.objectContaining({ status: 200, body: JSON.stringify({ items: [] }) })
    );
    expect(grades).toEqual(
      expect.objectContaining({ status: 200, body: JSON.stringify({ items: [] }) })
    );
    // B4-1：请求版本指纹随响应返回——同操作稳定、不同端点不同、16 hex 脱敏格式。
    expect(first.requestFingerprint).toMatch(/^[a-f0-9]{16}$/);
    expect(second.requestFingerprint).toBe(first.requestFingerprint);
    expect(exams.requestFingerprint).toMatch(/^[a-f0-9]{16}$/);
    expect(exams.requestFingerprint).not.toBe(first.requestFingerprint);
    expect(grades.requestFingerprint).not.toBe(exams.requestFingerprint);
    expect(JSON.stringify([first, second, exams, grades])).not.toContain(
      "academic-session"
    );
    expect(requests).toHaveLength(9);
    expect(requests[5].headers.Cookie).toContain("JSESSIONID=academic-session");
    expect(requests[5].headers.Cookie).toContain("route=route-value");
    expect(new URLSearchParams(requests[5].body)).toEqual(
      new URLSearchParams({ xnm: "2025-2026", xqm: "2|夏", captcha_value: "null" })
    );
    expect(requests[5].body).toBe(
      "xnm=2025-2026&xqm=2|\u590f&captcha_value=null"
    );
    expect(requests[5].headers.Connection).toBe("close");
    expect(requests[5].headers["User-Agent"]).toContain("Edg/110.0.1587.63");
    expect(requests[2].headers["Content-Length"]).toBe(
      String(Buffer.byteLength(requests[2].body ?? "", "utf8"))
    );
    expect(requests[6].headers.Cookie).toContain("JSESSIONID=academic-session");
    expect(requests[7].url).toContain("/xskscx/kscx_cxXsgrksIndex.html");
    expect(requests[7].headers.Cookie).toContain("JSESSIONID=academic-session");
    expect(requests[8].url).toContain("/cxdy/xscjcx_cxXscjIndex.html");
    expect(requests[8].headers.Cookie).toContain("JSESSIONID=academic-session");
  });

  it("exchanges a graduate CAS ticket for an opaque reusable access token", async () => {
    const timetableBody = JSON.stringify({
      success: true,
      result: { kcbMap: {} }
    });
    const gradesBody = JSON.stringify({
      success: true,
      result: { xxjhnList: [] }
    });
    const { requests, transport } = createSequenceTransport([
      response(200, '<input name="execution" value="e1s1">'),
      response(200, JSON.stringify({ modulus, exponent: "10001" })),
      response(302, "", {
        "set-cookie": ["iPlanetDirectoryPro=sso-value; Path=/; Secure"]
      }),
      response(302, "", {
        location: "https://yjsy.zju.edu.cn/?ticket=ST-graduate"
      }),
      response(200, JSON.stringify({
        success: true,
        result: { token: "graduate-token" }
      })),
      response(200, timetableBody),
      response(200, gradesBody)
    ]);
    const client = createZjuUnifiedAuthClient({ transport });
    const credentials = {
      username: "2240100001",
      password: "real password"
    };

    const timetable = await client.requestGraduateService(credentials, {
      operation: "timetable",
      academicYearStart: 2025,
      term: 14
    });
    const grades = await client.requestGraduateService(credentials, {
      operation: "grades"
    });

    expect(timetable).toEqual(
      expect.objectContaining({ status: 200, body: timetableBody })
    );
    expect(grades).toEqual(
      expect.objectContaining({ status: 200, body: gradesBody })
    );
    // B4-1：研究生院课表（GET）与成绩（POST）指纹不同且稳定。
    expect(timetable.requestFingerprint).toMatch(/^[a-f0-9]{16}$/);
    expect(grades.requestFingerprint).toMatch(/^[a-f0-9]{16}$/);
    expect(grades.requestFingerprint).not.toBe(timetable.requestFingerprint);
    expect(JSON.stringify([timetable, grades])).not.toContain("graduate-token");
    expect(requests).toHaveLength(7);
    expect(requests[3].url).toContain(
      "service=https%3A%2F%2Fyjsy.zju.edu.cn%2F"
    );
    expect(requests[4].url).toContain("/dataapi/sys/cas/client/validateLogin");
    expect(requests[4].url).toContain("ticket=ST-graduate");
    expect(requests[5].headers["X-Access-Token"]).toBe("graduate-token");
    expect(requests[5].url).toContain("xn=2025");
    expect(requests[5].url).toContain("pkxq=14");
    expect(requests[6].headers["X-Access-Token"]).toBe("graduate-token");
    expect(requests[6].method).toBe("POST");
  });

  it("verifies a graduate account with authenticated business data before reporting success", async () => {
    const { requests, transport } = createSequenceTransport([
      response(200, '<input name="execution" value="e1s1">'),
      response(200, JSON.stringify({ modulus, exponent: "10001" })),
      response(302, "", {
        "set-cookie": ["iPlanetDirectoryPro=sso-value; Path=/; Secure"]
      }),
      response(302, "", {
        location: "https://yjsy.zju.edu.cn/?ticket=ST-graduate-proof"
      }),
      response(200, JSON.stringify({
        success: true,
        result: { token: "graduate-proof-token" }
      })),
      response(200, JSON.stringify({
        success: true,
        result: {
          xxjhnList: [
            { kcmc: "private-course-name" },
            { kcmc: "another-private-course" }
          ]
        }
      }))
    ]);
    const client = createZjuUnifiedAuthClient({
      transport,
      now: () => new Date("2026-07-19T08:00:00.000Z")
    });

    const result = await client.authenticate({
      username: "2240100001",
      password: "real password",
      program: "graduate"
    });

    expect(result).toEqual({
      provider: "zju-unified-auth",
      username: "2240100001",
      authenticatedAt: "2026-07-19T08:00:00.000Z",
      program: "graduate",
      verifiedService: "graduate-academic-affairs",
      authenticatedProfile: {
        source: "zju-graduate-academic-affairs",
        studentId: "2240100001",
        verifiedDataset: "graduate-grades",
        recordCount: 2,
        fetchedAt: "2026-07-19T08:00:00.000Z"
      }
    });
    expect(JSON.stringify(result)).not.toContain("graduate-proof-token");
    expect(JSON.stringify(result)).not.toContain("private-course-name");
    expect(requests[5].url).toContain("queryXsxkByXnxqXs");
    expect(requests[5].headers["X-Access-Token"]).toBe(
      "graduate-proof-token"
    );
  });

  it("rejects a graduate ticket callback outside the fixed service origin", async () => {
    const { transport } = createSequenceTransport([
      response(200, '<input name="execution" value="e1s1">'),
      response(200, JSON.stringify({ modulus, exponent: "10001" })),
      response(302, "", {
        "set-cookie": ["iPlanetDirectoryPro=sso-value; Path=/; Secure"]
      }),
      response(302, "", {
        location: "https://example.com/?ticket=ST-stolen"
      })
    ]);
    const client = createZjuUnifiedAuthClient({ transport });

    await expect(client.requestGraduateService(
      { username: "2240100001", password: "real password" },
      { operation: "grades" }
    )).rejects.toMatchObject({
      code: "service-verification-failed"
    });
  });

  it("follows the complete learning-service login chain before returning todos", async () => {
    const todosBody = JSON.stringify({
      todo_list: [
        { id: "1", title: "统一身份认证课程作业", is_student: true }
      ]
    });
    const { requests, transport } = createSequenceTransport([
      response(200, '<input name="execution" value="e1s1">'),
      response(200, JSON.stringify({ modulus, exponent: "10001" })),
      response(302, "", {
        "set-cookie": [
          "iPlanetDirectoryPro=sso-value; Path=/; Secure"
        ]
      }),
      response(302, "", {
        location: "https://identity.zju.edu.cn/auth/continue"
      }),
      response(
        200,
        '<meta http-equiv="refresh" content="0;url=https://courses.zju.edu.cn/user/index?authenticated=1">'
      ),
      response(200, "learning home", {
        "set-cookie": ["session=learning-session; Path=/; Secure; HttpOnly"]
      }),
      response(200, todosBody)
    ]);
    const client = createZjuUnifiedAuthClient({ transport });

    const result = await client.requestLearningService(
      { username: "3240100001", password: "real password" },
      { operation: "todos" }
    );

    expect(result).toEqual(
      expect.objectContaining({ status: 200, body: todosBody })
    );
    // B4-1：学在浙大请求指纹稳定且为脱敏 16 hex。
    expect(result.requestFingerprint).toMatch(/^[a-f0-9]{16}$/);
    expect(JSON.stringify(result)).not.toContain("learning-session");
    expect(requests).toHaveLength(7);
    expect(requests[3].url).toBe("https://courses.zju.edu.cn/user/index");
    expect(requests[3].headers.Cookie).toContain(
      "iPlanetDirectoryPro=sso-value"
    );
    expect(requests[3].headers["User-Agent"]).toContain("Edg/110.0.1587.63");
    expect(requests[3].headers.Accept).toBeUndefined();
    expect(requests[3].headers["Cache-Control"]).toBeUndefined();
    expect(requests[4].url).toBe("https://identity.zju.edu.cn/auth/continue");
    expect(requests[5].url).toContain("authenticated=1");
    expect(requests[6].url).toBe("https://courses.zju.edu.cn/api/todos");
    expect(requests[6].headers.Cookie).toContain("session=learning-session");
    expect(requests[6].headers.Cookie).not.toContain("iPlanetDirectoryPro");
    expect(requests[6].headers["User-Agent"]).toContain("Edg/110.0.1587.63");
    expect(requests[6].headers.Referer).toBeUndefined();
    expect(requests[6].headers["X-Requested-With"]).toBeUndefined();
  });

  it("requests closed courses when the materials connector asks for all semesters", async () => {
    const coursesBody = JSON.stringify({ courses: [], pages: 1 });
    const { requests, transport } = createSequenceTransport([
      response(200, '<input name="execution" value="e1s1">'),
      response(200, JSON.stringify({ modulus, exponent: "10001" })),
      response(302, "", {
        "set-cookie": ["iPlanetDirectoryPro=sso-value; Path=/; Secure"]
      }),
      response(302, "", {
        location: "https://identity.zju.edu.cn/auth/continue"
      }),
      response(
        200,
        '<meta http-equiv="refresh" content="0;url=https://courses.zju.edu.cn/user/index?authenticated=1">'
      ),
      response(200, "learning home", {
        "set-cookie": ["session=learning-session; Path=/; Secure; HttpOnly"]
      }),
      response(200, coursesBody)
    ]);
    const client = createZjuUnifiedAuthClient({ transport });

    await client.requestLearningService(
      { username: "3240100001", password: ["test", "password"].join(" ") },
      { operation: "courses", page: 1, scope: "all" }
    );

    const coursesUrl = new URL(requests[6].url);
    const conditions = JSON.parse(coursesUrl.searchParams.get("conditions") ?? "{}") as {
      status?: string[];
      classify_type?: string;
    };
    expect(conditions.status).toContain("closed");
    expect(conditions.classify_type).toBe("all");
  });

  it("retries one transient learning-session timeout before returning data", async () => {
    const routed = createAuthenticatedUndergraduateTransport();
    let learningLoginAttempts = 0;
    const transport: ZjuAuthTransport = async (request) => {
      const target = new URL(request.url);
      if (
        target.hostname === "courses.zju.edu.cn" &&
        target.pathname === "/user/index" &&
        !target.searchParams.has("authenticated")
      ) {
        learningLoginAttempts += 1;
        if (learningLoginAttempts === 1) {
          throw new ZjuUnifiedAuthError(
            "timeout",
            "连接统一认证服务超时，请检查网络后重试。"
          );
        }
      }
      if (target.pathname === "/api/todos") {
        return response(200, '{"todo_list":[]}');
      }
      return routed.transport(request);
    };
    const client = createZjuUnifiedAuthClient({ transport });

    await expect(client.requestLearningService(
      { username: "3240100001", password: "real password" },
      { operation: "todos" }
    )).resolves.toEqual(
      expect.objectContaining({ status: 200, body: '{"todo_list":[]}' })
    );
    expect(learningLoginAttempts).toBe(2);
  });

  it("retries a timed-out learning API request after the zju-learning-assistant backoff", async () => {
    vi.useFakeTimers();
    try {
      const routed = createAuthenticatedUndergraduateTransport();
      const apiSignals: AbortSignal[] = [];
      const transport: ZjuAuthTransport = async (request) => {
        if (new URL(request.url).pathname === "/api/todos") {
          apiSignals.push(request.signal);
          if (apiSignals.length === 1) {
            return new Promise<ZjuAuthHttpResponse>(() => undefined);
          }
          return response(200, '{"todo_list":[]}');
        }
        return routed.transport(request);
      };
      const client = createZjuUnifiedAuthClient({ transport, timeoutMs: 10 });
      const operation = client.requestLearningService(
        { username: "3240100001", password: "real password" },
        { operation: "todos" }
      );

      await vi.advanceTimersByTimeAsync(10);
      expect(apiSignals).toHaveLength(1);
      expect(apiSignals[0].aborted).toBe(false);
      await vi.advanceTimersByTimeAsync(29_990);
      expect(apiSignals[0].aborted).toBe(true);
      expect(apiSignals).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(99);
      expect(apiSignals).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(1);
      await expect(operation).resolves.toEqual(
        expect.objectContaining({
          status: 200,
          body: '{"todo_list":[]}'
        })
      );
      expect(apiSignals).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("surfaces a localized network error after exhausting learning API retries", async () => {
    vi.useFakeTimers();
    try {
      const routed = createAuthenticatedUndergraduateTransport();
      let apiAttempts = 0;
      const transport: ZjuAuthTransport = async (request) => {
        if (new URL(request.url).pathname === "/api/todos") {
          apiAttempts += 1;
          throw new Error("socket reset");
        }
        return routed.transport(request);
      };
      const client = createZjuUnifiedAuthClient({ transport });
      const operation = client.requestLearningService(
        { username: "3240100001", password: "real password" },
        { operation: "todos" }
      );
      const assertion = expect(operation).rejects.toMatchObject({
        code: "network-error",
        message: "无法连接统一认证服务，请检查网络后重试。"
      });

      await vi.runAllTimersAsync();
      await assertion;
      expect(apiAttempts).toBe(6);
    } finally {
      vi.useRealTimers();
    }
  });

  it("downloads a learning upload through the authenticated reference endpoint", async () => {
    const routed = createAuthenticatedUndergraduateTransport();
    const downloadRequests: Array<{
      url: string;
      headers: Record<string, string>;
    }> = [];
    const client = createZjuUnifiedAuthClient({
      transport: routed.transport,
      learningDownloadTransport: async (request) => {
        downloadRequests.push({ url: request.url, headers: request.headers });
        return new Response("authenticated-courseware", {
          status: 200,
          headers: { "content-length": "24" }
        });
      }
    });

    const result = await client.requestLearningDownload(
      { username: "3240100001", password: "real password" },
      {
        uploadId: "908844",
        referenceId: "929150",
        signal: new AbortController().signal
      }
    );

    await expect(result.text()).resolves.toBe("authenticated-courseware");
    expect(downloadRequests).toEqual([{
      url: "https://courses.zju.edu.cn/api/uploads/reference/929150/blob",
      headers: expect.objectContaining({
        Cookie: expect.stringContaining("session=learning-session")
      })
    }]);
    expect(downloadRequests[0]?.headers.Cookie).not.toContain("iPlanetDirectoryPro");
  });

  it("follows the authenticated file endpoint redirect like zju-learning-assistant", async () => {
    const fetchImplementation = vi.fn(async () => new Response("courseware", {
      status: 200
    }));
    const transport = createFetchZjuLearningDownloadTransport(
      fetchImplementation as unknown as typeof fetch
    );

    await transport({
      method: "GET",
      url: "https://courses.zju.edu.cn/api/uploads/reference/929150/blob",
      headers: { Cookie: "session=learning-session" },
      signal: new AbortController().signal
    });

    expect(fetchImplementation).toHaveBeenCalledWith(
      "https://courses.zju.edu.cn/api/uploads/reference/929150/blob",
      expect.objectContaining({ redirect: "follow" })
    );
  });

  it("falls back to the upload blob only after the reference blob fails", async () => {
    const routed = createAuthenticatedUndergraduateTransport();
    const downloadUrls: string[] = [];
    const client = createZjuUnifiedAuthClient({
      transport: routed.transport,
      learningDownloadTransport: async (request) => {
        downloadUrls.push(request.url);
        return request.url.includes("/reference/")
          ? new Response("reference unavailable", { status: 404 })
          : new Response("preview-courseware", { status: 200 });
      }
    });

    const result = await client.requestLearningDownload(
      { username: "3240100001", password: "real password" },
      {
        uploadId: "908844",
        referenceId: "929150",
        signal: new AbortController().signal
      }
    );

    await expect(result.text()).resolves.toBe("preview-courseware");
    expect(downloadUrls).toEqual([
      "https://courses.zju.edu.cn/api/uploads/reference/929150/blob",
      "https://courses.zju.edu.cn/api/uploads/908844/blob"
    ]);
  });

  it("reauthenticates the learning session once before retrying a download", async () => {
    const routed = createAuthenticatedUndergraduateTransport();
    const downloadUrls: string[] = [];
    const client = createZjuUnifiedAuthClient({
      transport: routed.transport,
      learningDownloadTransport: async (request) => {
        downloadUrls.push(request.url);
        return downloadUrls.length <= 2
          ? new Response("session expired", { status: 401 })
          : new Response("fresh-session-courseware", { status: 200 });
      }
    });

    const result = await client.requestLearningDownload(
      { username: "3240100001", password: "real password" },
      {
        uploadId: "908844",
        referenceId: "929150",
        signal: new AbortController().signal
      }
    );

    await expect(result.text()).resolves.toBe("fresh-session-courseware");
    expect(downloadUrls).toEqual([
      "https://courses.zju.edu.cn/api/uploads/reference/929150/blob",
      "https://courses.zju.edu.cn/api/uploads/908844/blob",
      "https://courses.zju.edu.cn/api/uploads/reference/929150/blob"
    ]);
    expect(routed.requests.filter((request) => {
      const target = new URL(request.url);
      return target.hostname === "courses.zju.edu.cn" &&
        target.pathname === "/user/index" &&
        !target.searchParams.has("authenticated");
    })).toHaveLength(2);
  });

  it("establishes undergraduate service sessions atomically from one CAS login", async () => {
    const todosBody = JSON.stringify({ todo_list: [] });
    const { requests, transport } = createRoutingTransport((request) => {
      const target = new URL(request.url);
      if (request.method === "GET" && target.pathname === "/cas/login" && !target.searchParams.has("service")) {
        return response(200, '<input name="execution" value="e1s1">');
      }
      if (target.pathname === "/cas/v2/getPubKey") {
        return response(200, JSON.stringify({ modulus, exponent: "10001" }));
      }
      if (request.method === "POST" && target.pathname === "/cas/login") {
        return response(302, "", {
          "set-cookie": ["iPlanetDirectoryPro=sso-value; Path=/; Secure"]
        });
      }
      const service = target.searchParams.get("service");
      if (target.pathname === "/cas/login" && service === "https://zdbk.zju.edu.cn/jwglxt/xtgl/login_ssologin.html") {
        return response(302, "", {
          location: "https://zdbk.zju.edu.cn/jwglxt/xtgl/login_ssologin.html?ticket=ST-academic"
        });
      }
      if (target.hostname === "zdbk.zju.edu.cn" && target.searchParams.get("ticket") === "ST-academic") {
        return response(302, "", {
          "set-cookie": [
            "JSESSIONID=academic-session; Path=/jwglxt; HttpOnly",
            "route=route-value; Path=/jwglxt; HttpOnly"
          ]
        });
      }
      if (target.hostname === "courses.zju.edu.cn" && target.pathname === "/user/index" && !target.searchParams.has("authenticated")) {
        return response(302, "", {
          location: "https://identity.zju.edu.cn/auth/continue"
        });
      }
      if (target.hostname === "identity.zju.edu.cn") {
        return response(200, '<meta http-equiv="refresh" content="0;url=https://courses.zju.edu.cn/user/index?authenticated=1">');
      }
      if (target.hostname === "courses.zju.edu.cn" && target.pathname === "/user/index") {
        return response(200, "learning home", {
          "set-cookie": ["session=learning-session; Path=/; Secure; HttpOnly"]
        });
      }
      if (target.pathname === "/cas/login" && service === "https://sztz.zju.edu.cn/dekt/") {
        return response(302, "", {
          location: "https://sztz.zju.edu.cn/dekt/?ticket=ST-quality"
        });
      }
      if (target.hostname === "sztz.zju.edu.cn" && target.pathname === "/dekt/" && target.searchParams.get("ticket") === "ST-quality") {
        return response(200, "quality home", {
          "set-cookie": ["SESSION=quality-session; Path=/dekt; Secure; HttpOnly"]
        });
      }
      if (target.pathname === "/dekt/ctx") {
        return response(200, JSON.stringify({ success: true, code: 0, data: authenticatedContext }));
      }
      if (target.pathname === "/dekt/student/home/getMyInfo") {
        return response(200, JSON.stringify({
          code: 0,
          extend: { myInfo: { xh: "3240100001", dektJf: 1, dsktJf: 2, dsiktJf: 3 } }
        }));
      }
      if (target.pathname === "/api/todos") {
        return response(200, todosBody);
      }
      throw new Error(`Unexpected request: ${request.method} ${request.url}`);
    });
    const client = createZjuUnifiedAuthClient({ transport });
    const credentials = { username: "3240100001", password: "real password" };

    await client.authenticate({ ...credentials, program: "undergraduate" });
    const todos = await client.requestLearningService(credentials, { operation: "todos" });

    expect(todos).toEqual(
      expect.objectContaining({ status: 200, body: todosBody })
    );
    expect(todos.requestFingerprint).toMatch(/^[a-f0-9]{16}$/);
    expect(requests.filter((request) => request.method === "POST" && new URL(request.url).pathname === "/cas/login")).toHaveLength(1);
    const todoRequest = requests.find((request) => new URL(request.url).pathname === "/api/todos");
    expect(todoRequest?.headers.Cookie).toContain("session=learning-session");
    expect(todoRequest?.headers.Cookie).not.toContain("iPlanetDirectoryPro");
  });

  it("retries the complete undergraduate login once with a fresh SSO session", async () => {
    const routed = createAuthenticatedUndergraduateTransport();
    let passwordSubmissions = 0;
    const transport: ZjuAuthTransport = async (request) => {
      const target = new URL(request.url);
      if (request.method === "POST" && target.pathname === "/cas/login") {
        passwordSubmissions += 1;
      }
      if (
        passwordSubmissions === 1 &&
        target.hostname === "courses.zju.edu.cn" &&
        target.pathname === "/user/index" &&
        !target.searchParams.has("authenticated")
      ) {
        routed.requests.push(request);
        return response(401, "expired SSO");
      }
      return routed.transport(request);
    };
    const client = createZjuUnifiedAuthClient({ transport });

    await client.authenticate({
      username: "3240100001",
      password: "real password",
      program: "undergraduate"
    });

    expect(passwordSubmissions).toBe(2);
  });

  it("rejects learning-service redirects outside the explicit ZJU host set", async () => {
    const { transport } = createSequenceTransport([
      response(200, '<input name="execution" value="e1s1">'),
      response(200, JSON.stringify({ modulus, exponent: "10001" })),
      response(302, "", {
        "set-cookie": [
          "iPlanetDirectoryPro=sso-value; Domain=.zju.edu.cn; Path=/; Secure"
        ]
      }),
      response(302, "", { location: "https://example.com/steal-session" })
    ]);
    const client = createZjuUnifiedAuthClient({ transport });

    await expect(
      client.requestLearningService(
        { username: "3240100001", password: "real password" },
        { operation: "todos" }
      )
    ).rejects.toMatchObject({
      code: "protocol-error",
      message: "学在浙大登录返回了不受信任的跳转地址。"
    });
  });

  it("rejects a non-positive learning course identifier before authentication", async () => {
    const client = createZjuUnifiedAuthClient({
      transport: vi.fn(async () => {
        throw new Error("transport must not be called");
      })
    });

    await expect(client.requestLearningService(
      { username: "3240100001", password: "real password" },
      { operation: "course-activities", courseId: "0" }
    )).rejects.toMatchObject({ code: "invalid-input" });
  });

  it("returns authenticated practice-point data only after both service sessions are verified", async () => {
    const { requests, transport } = createAuthenticatedUndergraduateTransport({
      points: { second: "3.45", third: 1, fourth: null }
    });
    const client = createZjuUnifiedAuthClient({
      transport,
      now: () => new Date("2026-07-18T08:00:00.000Z")
    });

    const result = await client.authenticate({
      username: " 3240100001 ",
      password: "real password",
      program: "undergraduate"
    });

    expect(result).toEqual({
      provider: "zju-unified-auth",
      username: "3240100001",
      authenticatedAt: "2026-07-18T08:00:00.000Z",
      program: "undergraduate",
      verifiedService: "undergraduate-academic-affairs",
      authenticatedProfile: {
        source: "zju-quality-development",
        studentId: "3240100001",
        secondClassPoints: 3.45,
        thirdClassPoints: 1,
        fourthClassPoints: 0,
        fetchedAt: "2026-07-18T08:00:00.000Z"
      }
    });
    expect(JSON.stringify(result)).not.toContain("ST-sensitive");
    expect(JSON.stringify(result)).not.toContain("ST-quality-sensitive");
    expect(JSON.stringify(result)).not.toContain("quality-session");
    const loginRequest = requests.find((request) =>
      request.method === "POST" && new URL(request.url).pathname === "/cas/login"
    );
    expect(loginRequest).toBeDefined();
    const loginForm = new URLSearchParams(loginRequest?.body);
    expect(loginForm.get("username")).toBe("3240100001");
    expect(loginForm.get("password")).toMatch(/^[0-9a-f]{128}$/);
    expect(loginForm.get("password")).not.toContain("real password");
    expect(loginForm.get("execution")).toBe("e1s1");
    expect(loginForm.get("_eventId")).toBe("submit");
    expect(loginForm.get("rememberMe")).toBe("true");
    expect(requests.find((request) => new URL(request.url).pathname === "/cas/v2/getPubKey")?.headers.Cookie).toContain("_csrf=csrf-value");
    expect(loginRequest?.headers.Cookie).toContain("_pv0=visitor-value");
    const serviceRequests = requests.filter((request) => new URL(request.url).searchParams.has("service"));
    expect(serviceRequests).toHaveLength(2);
    expect(serviceRequests.every((request) => request.headers.Cookie?.includes("iPlanetDirectoryPro=sso-value"))).toBe(true);
    const qualityRequests = requests.filter((request) => new URL(request.url).hostname === "sztz.zju.edu.cn");
    expect(qualityRequests.filter((request) => new URL(request.url).pathname !== "/dekt/").every((request) => request.headers.Cookie?.includes("SESSION=quality-session"))).toBe(true);
  });

  it("single-flights concurrent quality-development practice and summary sessions", async () => {
    const routed = createAuthenticatedUndergraduateTransport();
    const practiceAccept =
      "text/html,application/xhtml+xml,application/xml;q=0.9," +
      "image/avif,image/webp,image/apng,*/*;q=0.8," +
      "application/signed-exchange;v=b3;q=0.7";
    const transport: ZjuAuthTransport = async (request) => {
      const target = new URL(request.url);
      if (target.pathname === "/dekt/student/home/getSqjl") {
        expect(request.headers.Accept).toBe(practiceAccept);
        await new Promise((resolve) => setTimeout(resolve, 20));
        return response(200, "practice-data");
      }
      return routed.transport(request);
    };
    const client = createZjuUnifiedAuthClient({ transport });

    const [practice, summary] = await Promise.all([
      client.requestQualityDevelopmentService(
        { username: "3240100001", password: "real password" },
        { operation: "practice" }
      ),
      client.requestQualityDevelopmentService(
        { username: "3240100001", password: "real password" },
        { operation: "summary" }
      )
    ]);

    expect(practice.body).toBe("practice-data");
    expect(summary.body).toContain("myInfo");
    const qualityServiceLogins = routed.requests.filter((request) => {
      const target = new URL(request.url);
      return target.pathname === "/cas/login" &&
        target.searchParams.get("service") === "https://sztz.zju.edu.cn/dekt/";
    });
    expect(qualityServiceLogins).toHaveLength(1);
  });

  it("classifies a rejected login without attempting a service callback", async () => {
    const { requests, transport } = createSequenceTransport([
      response(200, '<input name="execution" value="e1s1">'),
      response(200, JSON.stringify({ modulus, exponent: "10001" })),
      response(200, '<div class="errors">用户名或密码错误</div>')
    ]);
    const client = createZjuUnifiedAuthClient({ transport });

    const error = await client
      .authenticate({
        username: "3240100001",
        password: "wrong",
        program: "undergraduate"
      })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ZjuUnifiedAuthError);
    expect(error).toMatchObject({ code: "invalid-credentials" });
    expect(requests).toHaveLength(3);
  });

  it("fails closed when the CAS login form no longer contains execution", async () => {
    const { transport } = createSequenceTransport([
      response(200, "<html>changed login page</html>")
    ]);
    const client = createZjuUnifiedAuthClient({ transport });

    await expect(
      client.authenticate({
        username: "3240100001",
        password: "secret",
        program: "undergraduate"
      })
    ).rejects.toMatchObject({ code: "protocol-error" });
  });

  it("does not mark login successful when the academic service omits its route cookie", async () => {
    const { transport } = createAuthenticatedUndergraduateTransport({
      includeRoute: false
    });
    const client = createZjuUnifiedAuthClient({ transport });

    await expect(
      client.authenticate({
        username: "3240100001",
        password: "secret",
        program: "undergraduate"
      })
    ).rejects.toMatchObject({ code: "service-verification-failed" });
  });

  it("rejects a formal quality-development session when ctx remains anonymous", async () => {
    const anonymousContext = Buffer.from(
      JSON.stringify({
        anonymous: true,
        userId: "ANONYMOUS",
        roles: ["ANONYMOUS_USER_ROLE"]
      }),
      "utf8"
    ).toString("base64");
    const { requests, transport } = createAuthenticatedUndergraduateTransport({
      context: anonymousContext
    });
    const client = createZjuUnifiedAuthClient({ transport });

    await expect(
      client.authenticate({
        username: "3240100001",
        password: "secret",
        program: "undergraduate"
      })
    ).rejects.toMatchObject({ code: "service-verification-failed" });
    expect(requests.some((request) => new URL(request.url).pathname === "/dekt/ctx")).toBe(true);
  });

  it("rejects getMyInfo data returned for a different account", async () => {
    const { transport } = createAuthenticatedUndergraduateTransport({
      studentId: "3240100002"
    });
    const client = createZjuUnifiedAuthClient({ transport });

    await expect(
      client.authenticate({
        username: "3240100001",
        password: "secret",
        program: "undergraduate"
      })
    ).rejects.toMatchObject({ code: "service-verification-failed" });
  });

  it("classifies an interactive verification challenge separately", async () => {
    const { transport } = createSequenceTransport([
      response(200, '<input name="execution" value="e1s1">'),
      response(200, JSON.stringify({ modulus, exponent: "10001" })),
      response(200, "<p>请输入验证码后继续</p>")
    ]);
    const client = createZjuUnifiedAuthClient({ transport });

    await expect(
      client.authenticate({
        username: "3240100001",
        password: "secret",
        program: "undergraduate"
      })
    ).rejects.toMatchObject({ code: "interactive-verification-required" });
  });

  it("aborts a hanging request and returns a timeout classification", async () => {
    let wasAborted = false;
    const transport: ZjuAuthTransport = (request) => {
      request.signal.addEventListener("abort", () => {
        wasAborted = true;
      });
      return new Promise(() => undefined);
    };
    const client = createZjuUnifiedAuthClient({ transport, timeoutMs: 5 });

    await expect(
      client.authenticate({
        username: "3240100001",
        password: "secret",
        program: "undergraduate"
      })
    ).rejects.toMatchObject({ code: "timeout" });
    expect(wasAborted).toBe(true);
  });
});
