import io
import json
import os
from pathlib import Path
import tempfile
import threading
import time
import unittest
from urllib.error import URLError
from urllib.parse import unquote, urlsplit
from unittest.mock import patch

import dtlocal_links as links


class Response:
    def __init__(self, status=200, headers=None, body=b""):
        self.status = status
        self.headers = headers or {}
        self.body = body
    def __enter__(self): return self
    def __exit__(self, *args): return False
    def getcode(self): return self.status
    def read(self, size=-1):
        if isinstance(self.body, Exception): raise self.body
        return self.body[:size]


class Transport:
    def __init__(self, responses):
        self.responses = list(responses)
        self.requests = []
    def open(self, request, timeout=None):
        self.requests.append(request)
        return self.responses.pop(0)


class DtlocalLinksTests(unittest.TestCase):
    def test_extract_nested_text_json_and_dingtalk_redirect_parameter(self):
        value = {
            "content": "作业见 https://course.example.edu/notice?id=3。",
            "attachments": [{"extension": json.dumps({"url": "https://docs.example.edu/a"})}],
            "deep": "https://qr.dingtalk.com/action/...?url=https%3A%2F%2Fportal.example.edu%2Fassign%3Fx%3D1",
        }
        self.assertEqual(links.extract_urls(value), [
            "https://course.example.edu/notice?id=3",
            "https://docs.example.edu/a",
            "https://qr.dingtalk.com/action/...?url=https%3A%2F%2Fportal.example.edu%2Fassign%3Fx%3D1",
            "https://portal.example.edu/assign?x=1",
        ])

    def test_deduplicate_skip_media_keep_documents_and_userinfo(self):
        value = "https://example.edu/a https://example.edu/a) https://img.example/a.jpg https://docs.example/task.pdf https://docs.example/task.docx https://u:p@example.edu/x"
        self.assertEqual(links.extract_urls(value), ["https://example.edu/a", "https://docs.example/task.pdf", "https://docs.example/task.docx"])

    def test_extract_percent_encoded_http_from_dingtalk_custom_scheme(self):
        self.assertEqual(links.extract_urls("dingtalk://dingtalkclient/action?url=https%3A%2F%2Fportal.example.edu%2Ftask%3Fid%3D2"), ["https://portal.example.edu/task?id=2"])

    def test_json_is_decoded_before_url_scanning_and_entities_are_unescaped(self):
        raw = r'{"attachments":"{\"url\":\"https://example.edu/s/id\"}","text":"https://example.edu/a?x=1&amp;y=2"}'
        self.assertEqual(links.extract_urls(raw), ["https://example.edu/s/id", "https://example.edu/a?x=1&y=2"])

    def test_emoji_token_after_url_is_not_absorbed_and_unknown_chinese_path_kept(self):
        value = "https://example.edu/s/id[钉子] https://example.edu/课程/第九周通知"
        self.assertEqual(links.extract_urls(value), ["https://example.edu/s/id", "https://example.edu/课程/第九周通知"])

    def test_public_target_rejects_local_special_port_and_mutating_path(self):
        with patch.object(links.socket, "getaddrinfo", return_value=[(2, 1, 6, "", ("127.0.0.1", 443))]):
            self.assertIn("public", links._public_target("https://internal.example/a"))
        self.assertIn("local", links._public_target("http://localhost/"))
        self.assertIn("port", links._public_target("https://example.edu:8443/"))
        self.assertIn("write-like", links._public_target("https://example.edu/task/submit"))
        self.assertIn("write-like", links._public_target("https://example.edu/api?method=POST"))
        self.assertIn("write-like", links._public_target("https://example.edu/api?action=updateTask"))
        self.assertIn("write-like", links._public_target("https://example.edu/task/submit.do"))
        self.assertIn("write-like", links._public_target("https://example.edu/task/delete;action"))
        self.assertIn("write-like", links._public_target("https://example.edu/task/%73ubmit%2edo"))

    def test_nonpublic_dns_requires_exact_hostname_exception(self):
        infos = [(2, 1, 6, "", ("10.203.4.81", 443))]
        with patch.object(links.socket, "getaddrinfo", return_value=infos):
            self.assertIn("public", links._public_target("https://office.ckc.zju.edu.cn/"))
            self.assertIsNone(links._public_target("https://office.ckc.zju.edu.cn/", frozenset({"office.ckc.zju.edu.cn"})))
            self.assertIn("public", links._public_target("https://office.ckc.zju.edu.cn/", frozenset({"zju.edu.cn"})))
        self.assertIn("IP literal", links._public_target("https://10.203.4.81/", frozenset({"office.ckc.zju.edu.cn"})))
        with self.assertRaises(ValueError):
            links._normalize_approved_hosts(["10.203.4.81"])
        with self.assertRaises(ValueError):
            links._normalize_approved_hosts(["*.zju.edu.cn"])
        with patch.object(links.socket, "getaddrinfo", return_value=[(2, 1, 6, "", ("198.18.0.144", 443))]):
            self.assertIn("public", links._public_target("https://mp.weixin.qq.com/"))
            self.assertIsNone(links._public_target("https://mp.weixin.qq.com/", frozenset({"mp.weixin.qq.com"})))
        for address in ("127.0.0.1", "169.254.169.254", "0.0.0.0", "224.0.0.1", "100.64.0.1", "fd00::1"):
            with self.subTest(address=address), patch.object(links.socket, "getaddrinfo", return_value=[(2, 1, 6, "", (address, 443))]):
                self.assertIn("forbidden", links._public_target("https://office.ckc.zju.edu.cn/", frozenset({"office.ckc.zju.edu.cn"})))
        with patch.object(links.socket, "getaddrinfo", return_value=[
            (2, 1, 6, "", ("10.203.4.81", 443)),
            (2, 1, 6, "", ("8.8.8.8", 443)),
        ]):
            self.assertIn("mixed", links._public_target("https://office.ckc.zju.edu.cn/", frozenset({"office.ckc.zju.edu.cn"})))

    def test_fetch_html_strips_script_and_redacts_query_values(self):
        transport = Transport([Response(headers={"Content-Type": "text/html; charset=utf-8"}, body=b"<title>Course</title><h1>DDL</h1><script>secret()</script><p>Friday</p>")])
        with patch.object(links, "_public_target", return_value=None):
            result = links.fetch_page("https://example.edu/a?token=secret&id=7#frag", transport=transport)
        self.assertEqual(result["title"], "Course")
        self.assertIn("DDL", result["text"])
        self.assertNotIn("secret()", result["text"])
        self.assertNotIn("secret", json.dumps(result))
        self.assertIn("id=…", result["url"])

    def test_request_url_idna_and_utf8_percent_encoding_preserve_existing_escapes(self):
        transport = Transport([Response(headers={"Content-Type": "text/html"}, body=b"<title>ok</title>")])
        original = "https://学校.example/课程/第九周?作业=提交&next=%2Ftask"
        with patch.object(links, "_public_target", return_value=None):
            result = links.fetch_page(original, transport=transport)
        sent = urlsplit(transport.requests[0].full_url)
        self.assertTrue(sent.hostname.startswith("xn--"))
        self.assertEqual(unquote(sent.path), "/课程/第九周")
        self.assertEqual(unquote(sent.query), "作业=提交&next=/task")
        self.assertEqual(result["url"], links._redacted_url(original))

    def test_redirect_revalidates_target_before_request(self):
        transport = Transport([Response(302, {"Location": "http://127.0.0.1/private"})])
        def validation(url, _approved=frozenset()):
            return "private address refused" if "127.0.0.1" in url else None
        with patch.object(links, "_public_target", side_effect=validation):
            result = links.fetch_page("https://example.edu/start", transport=transport)
        self.assertEqual(len(transport.requests), 1)
        self.assertIn("private", result["reason"])
        self.assertEqual(result["status"], 302)

    def test_approved_source_host_does_not_approve_private_redirect_target(self):
        transport = Transport([Response(302, {"Location": "https://new-internal.example/"})])
        def resolve(host, port, type):
            target = "10.203.4.81" if host == "office.ckc.zju.edu.cn" else "192.168.1.5"
            return [(2, 1, 6, "", (target, port))]
        with patch.object(links.socket, "getaddrinfo", side_effect=resolve):
            result = links.fetch_page("https://office.ckc.zju.edu.cn/start", transport=transport, allow_nonpublic_hosts=["office.ckc.zju.edu.cn"])
        self.assertEqual(len(transport.requests), 1)
        self.assertIn("public", result["reason"])

    def test_non_html_and_oversize_are_not_reported_as_read(self):
        transport = Transport([Response(headers={"Content-Type": "application/pdf"}, body=b"pdf")])
        with patch.object(links, "_public_target", return_value=None):
            result = links.fetch_page("https://example.edu/a.pdf", transport=transport)
        self.assertIsNone(result["text"])
        self.assertIn("not HTML", result["reason"])

        transport = Transport([Response(headers={"Content-Type": "text/html"}, body=b"x" * 20)])
        with patch.object(links, "_public_target", return_value=None):
            result = links.fetch_page("https://example.edu/large", transport=transport, max_bytes=10)
        self.assertIsNone(result["text"])
        self.assertIn("exceeds", result["reason"])

        body = b"<title>" + b"x" * 110_000 + b"</title><p>" + b"y" * 110_000 + b"</p>"
        transport = Transport([Response(headers={"Content-Type": "text/html"}, body=body)])
        with patch.object(links, "_public_target", return_value=None):
            result = links.fetch_page("https://example.edu/full", transport=transport)
        self.assertEqual(result["state"], "read")
        self.assertGreater(len(result["text"]), 100_000)

    def test_login_page_is_not_retained(self):
        transport = Transport([Response(headers={"Content-Type": "text/html"}, body="<title>请登录</title><p>秘密内容</p>".encode())])
        with patch.object(links, "_public_target", return_value=None):
            result = links.fetch_page("https://example.edu/", transport=transport)
        self.assertEqual(result["state"], "blocked")
        self.assertIn("login", result["reason"])
        self.assertIsNone(result["text"])

    def test_body_mention_of_login_does_not_hide_normal_content(self):
        body = "<title>课程通知</title><nav>登录</nav><p>请在周五前完成作业</p>"
        transport = Transport([Response(headers={"Content-Type": "text/html"}, body=body.encode())])
        with patch.object(links, "_public_target", return_value=None):
            result = links.fetch_page("https://example.edu/", transport=transport)
        self.assertEqual(result["state"], "read")
        self.assertIn("完成作业", result["text"])

    def test_password_form_and_captcha_are_blocked(self):
        for body in (b"<title>Portal</title><form><input type='password'></form>", b"<title>Security</title><p>Access denied: verify you are human</p>"):
            transport = Transport([Response(headers={"Content-Type": "text/html"}, body=body)])
            with patch.object(links, "_public_target", return_value=None):
                result = links.fetch_page("https://example.edu/", transport=transport)
            self.assertEqual(result["state"], "blocked")
            self.assertIsNone(result["text"])

    def test_wechat_appmsgcaptcha_redirect_and_exact_environment_challenge_are_blocked(self):
        body = "环境异常\n当前环境异常，完成验证后即可继续访问。\n去验证..."
        transport = Transport([
            Response(302, {"Location": "https://mp.weixin.qq.com/mp/wappoc_appmsgcaptcha?token=opaque"}),
            Response(200, {"Content-Type": "text/html; charset=utf-8"}, body.encode()),
        ])
        with patch.object(links, "_public_target", return_value=None):
            result = links.fetch_page("https://mp.weixin.qq.com/s/article", transport=transport)
        self.assertEqual(result["state"], "blocked")
        self.assertIsNone(result["text"])
        self.assertEqual(result["status"], 200)

    def test_ordinary_environment_exception_text_is_not_a_challenge(self):
        body = "<title>课程通知</title><p>如果遇到环境异常，请联系教务处。</p><p>作业周五截止。</p>"
        transport = Transport([Response(200, {"Content-Type": "text/html"}, body.encode())])
        with patch.object(links, "_public_target", return_value=None):
            result = links.fetch_page("https://example.edu/notice", transport=transport)
        self.assertEqual(result["state"], "read")
        self.assertIn("作业周五截止", result["text"])

    def test_response_read_failure_is_a_page_result(self):
        transport = Transport([Response(headers={"Content-Type": "text/html"}, body=TimeoutError())])
        with patch.object(links, "_public_target", return_value=None):
            result = links.fetch_page("https://example.edu/", transport=transport)
        self.assertEqual(result["state"], "failed")
        self.assertIn("TimeoutError", result["reason"])

    def test_output_file_is_private_and_report_has_no_query_values(self):
        with tempfile.TemporaryDirectory() as tmp:
            source = Path(tmp) / "input.jsonl"
            output = Path(tmp) / "private" / "pages.jsonl"
            source.write_text(json.dumps({"source_id": "opaque-id", "content": "https://example.edu/?token=secret"}) + "\n")
            with patch.object(links, "fetch_page", return_value={"url": "https://example.edu/?token=REDACTED", "final_url": None, "status": None, "title": None, "text": None, "reason": "host resolution failed", "redirects": []}):
                self.assertEqual(links.main([str(source), str(output)]), 0)
            self.assertEqual(os.stat(output).st_mode & 0o777, 0o600)
            self.assertNotIn("secret", output.read_text())

    def test_page_cap_lists_each_unattempted_url(self):
        with tempfile.TemporaryDirectory() as tmp:
            source = Path(tmp) / "input.jsonl"
            output = Path(tmp) / "private" / "pages.jsonl"
            source.write_text("\n".join(json.dumps({"source_id": f"id{i}", "content": f"https://example.edu/{i}"}) for i in range(3)))
            with patch.object(links, "fetch_page", return_value={"url": "https://example.edu/0", "final_url": None, "status": 200, "state": "read", "title": "ok", "text": "x", "reason": None, "redirects": []}):
                self.assertEqual(links.main([str(source), str(output), "--max-pages", "1", "--workers", "1"]), 0)
            rows = [json.loads(line) for line in output.read_text().splitlines()]
            omitted = [row for row in rows if row["reason"] == "not attempted: page cap reached"]
            self.assertEqual({row["url"] for row in omitted}, {"https://example.edu/1", "https://example.edu/2"})

    def test_parallel_inventory_deduplicates_urls_retains_sources_and_caps_hosts(self):
        sources = {
            "https://same.example/1": ["msg-a", "msg-b", "msg-a"],
            "https://same.example/2": ["msg-c"],
            "https://same.example/3": ["msg-d"],
            "https://other.example/1": ["msg-e"],
        }
        lock = threading.Lock()
        active = {}
        maximum = {}
        calls = []
        def fetcher(url):
            host = url.split("/")[2]
            with lock:
                active[host] = active.get(host, 0) + 1
                maximum[host] = max(maximum.get(host, 0), active[host])
                calls.append(url)
            time.sleep(0.02)
            with lock:
                active[host] -= 1
            return {"url": url, "state": "read", "text": "ok"}
        receipts = links.fetch_inventory(sources, workers=4, fetcher=fetcher)
        self.assertEqual(len(calls), len(sources))
        self.assertEqual(len(set(calls)), len(sources))
        self.assertLessEqual(max(maximum.values()), 2)
        self.assertEqual(receipts[0]["source_ids"], ["msg-a", "msg-b"])
        self.assertEqual([row["url"] for row in receipts], list(sources))

    def test_cli_deduplicates_shared_url_and_preserves_all_source_ids(self):
        with tempfile.TemporaryDirectory() as tmp:
            source = Path(tmp) / "input.jsonl"
            output = Path(tmp) / "private" / "pages.jsonl"
            source.write_text("\n".join(json.dumps({"source_id": key, "content": "https://same.example/task"}) for key in ("msg-a", "msg-b")))
            with patch.object(links, "fetch_page", return_value={"url": "https://same.example/task", "final_url": "https://same.example/task", "status": 200, "state": "read", "title": "task", "text": "DDL", "reason": None, "redirects": []}) as mocked:
                self.assertEqual(links.main([str(source), str(output), "--workers", "4"]), 0)
            mocked.assert_called_once()
            rows = [json.loads(line) for line in output.read_text().splitlines()]
            self.assertEqual(rows[0]["source_ids"], ["msg-a", "msg-b"])


if __name__ == "__main__":
    unittest.main()
