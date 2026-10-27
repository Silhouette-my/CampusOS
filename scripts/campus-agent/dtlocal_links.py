#!/usr/bin/env python3
"""Extract directly attached web links from dtlocal JSONL and read public HTML pages.

Network access is opt-in via the CLI. This is a read-only, unauthenticated GET
reader; it never submits forms, runs scripts, or follows unchecked redirects.
"""
from __future__ import annotations

import argparse
import html
import http.client
from html.parser import HTMLParser
import ipaddress
import json
import os
from pathlib import Path
import re
import socket
import ssl
import sys
import threading
from concurrent.futures import ThreadPoolExecutor
from urllib.error import HTTPError, URLError
from urllib.parse import parse_qsl, quote, unquote, urljoin, urlsplit, urlunsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener

MAX_BYTES = 1_000_000
MAX_REDIRECTS = 5
TIMEOUT_SECONDS = 12
MAX_PER_HOST = 2
_URL_RE = re.compile(r"(?i)https?://[^\s<>\"'`\\]+")
_MEDIA_EXT = re.compile(r"\.(?:avif|bmp|gif|ico|jpe?g|png|svg|webp|mp[34]|mov|m4v|avi|wav|mp3)(?:$|[?#])", re.I)
_WRITE_PATH = re.compile(r"(?:^|/)(?:delete|remove|submit|send|create|update|upload|approve|revoke|logout|signout|save|publish|execute|apply|confirm)(?:[./;]|$)", re.I)
_WRITE_WORD = re.compile(r"(?:delete|remove|submit|send|create|update|upload|approve|revoke|logout|signout|save|publish|execute|apply|confirm|post|put|patch)", re.I)
_SENSITIVE_QUERY = re.compile(r"token|ticket|auth|session|secret|code|password|signature|sign|key", re.I)
_APPROVED_NONPUBLIC_NETWORKS = (
    ipaddress.ip_network("10.0.0.0/8"),
    ipaddress.ip_network("172.16.0.0/12"),
    ipaddress.ip_network("192.168.0.0/16"),
    ipaddress.ip_network("198.18.0.0/15"),
)


def _clean_candidate(raw: str) -> str | None:
    raw = html.unescape(raw.strip())
    # DingTalk may append an emoji token such as [钉子] directly after a URL.
    if raw.endswith("]"):
        token_start = raw.rfind("[")
        token = raw[token_start + 1:-1] if token_start >= 0 else ""
        slash = max(raw.rfind("/"), raw.rfind("?"), raw.rfind("&"), raw.rfind("="))
        is_emoji = any(0x1F000 <= ord(ch) <= 0x1FAFF or 0x2600 <= ord(ch) <= 0x27BF for ch in token)
        if token_start > slash + 1 and token and (re.search(r"[\u3400-\u9fff]", token) or is_emoji):
            raw = raw[:token_start]
    # Message punctuation commonly trails a bare URL; preserve balanced brackets.
    raw = raw.rstrip(".,;:!?，。；：！）》】」』")
    while raw.endswith(")") and raw.count("(") < raw.count(")"):
        raw = raw[:-1]
    try:
        parts = urlsplit(raw)
        if parts.scheme.lower() not in ("http", "https") or not parts.hostname:
            return None
        if parts.username is not None or parts.password is not None:
            return None
        return urlunsplit((parts.scheme.lower(), parts.netloc, parts.path or "/", parts.query, ""))
    except ValueError:
        return None


def extract_urls(value: object) -> list[str]:
    """Find unique direct HTTP(S) links in text or nested decoded message JSON."""
    found: list[str] = []
    seen: set[str] = set()
    visited: set[str] = set()

    def add(raw: str) -> None:
        candidate = _clean_candidate(raw)
        if candidate and candidate not in seen and not _MEDIA_EXT.search(candidate):
            seen.add(candidate)
            found.append(candidate)

    def walk(item: object, depth: int = 0) -> None:
        if depth > 5:
            return
        if isinstance(item, dict):
            for child in item.values():
                walk(child, depth + 1)
        elif isinstance(item, (list, tuple)):
            for child in item:
                walk(child, depth + 1)
        elif isinstance(item, str):
            if item in visited:
                return
            visited.add(item)
            if item[:1] in ("{", "["):
                try:
                    decoded = json.loads(item)
                except (json.JSONDecodeError, RecursionError):
                    pass
                else:
                    walk(decoded, depth + 1)
                    return
            item = html.unescape(item)
            for match in _URL_RE.finditer(item):
                add(match.group(0))
            # DingTalk deep links are often dingtalk://... ?url=<percent-encoded https URL>.
            if depth < 4 and "://" in item:
                try:
                    parts = urlsplit(item)
                    for _, val in parse_qsl(parts.query, keep_blank_values=False):
                        if "http" in val.lower():
                            walk(val, depth + 1)
                except ValueError:
                    pass

    walk(value)
    return found


def _normalize_approved_hosts(hosts) -> frozenset[str]:
    normalized = set()
    for value in hosts or ():
        if not isinstance(value, str) or not value or any(c in value for c in "/:@"):
            raise ValueError("approved entries must be exact DNS hostnames")
        host = value.rstrip(".").encode("idna").decode("ascii").lower()
        labels = host.split(".")
        if len(host) > 253 or any(not re.fullmatch(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?", label) for label in labels):
            raise ValueError("approved entries must be exact DNS hostnames")
        try:
            ipaddress.ip_address(host.strip("[]"))
        except ValueError:
            pass
        else:
            raise ValueError("IP literals cannot be approved")
        if not host or host == "localhost" or host.endswith((".localhost", ".local")):
            raise ValueError("local hostnames cannot be approved")
        normalized.add(host)
    return frozenset(normalized)


def _approved_private_ip(address: ipaddress.IPv4Address | ipaddress.IPv6Address) -> bool:
    candidate = address.ipv4_mapped if isinstance(address, ipaddress.IPv6Address) and address.ipv4_mapped else address
    return any(candidate.version == network.version and candidate in network for network in _APPROVED_NONPUBLIC_NETWORKS)


def _public_ip(address: ipaddress.IPv4Address | ipaddress.IPv6Address) -> bool:
    return address.is_global and not (address.is_multicast or address.is_reserved or address.is_unspecified or address.is_loopback or address.is_link_local)


def _public_target(url: str, allow_nonpublic_hosts=frozenset()) -> str | None:
    """Validate scheme, authority, port, path and resolved addresses before each GET."""
    try:
        parts = urlsplit(url)
        if parts.scheme not in ("http", "https") or not parts.hostname:
            return "unsupported scheme or missing host"
        if parts.username is not None or parts.password is not None:
            return "URL contains user information"
        port = parts.port or (443 if parts.scheme == "https" else 80)
        if port not in (80, 443) or (parts.scheme == "https" and port != 443) or (parts.scheme == "http" and port != 80):
            return "nonstandard port refused"
        host = parts.hostname.rstrip(".").encode("idna").decode("ascii").lower()
        if host.lower() == "localhost" or host.endswith(".localhost") or host.endswith(".local"):
            return "local hostname refused"
        decoded_path = re.sub(r"/+", "/", unquote(parts.path)).lower()
        if _WRITE_PATH.search(decoded_path):
            return "write-like URL path refused"
        for key, value in parse_qsl(parts.query, keep_blank_values=True):
            if key.lower() in {"action", "method", "op", "operation", "intent", "do", "command"} and _WRITE_WORD.search(value):
                return "write-like URL query refused"
        is_literal = True
        try:
            literal = ipaddress.ip_address(host.strip("[]"))
            addresses = [literal]
        except ValueError:
            is_literal = False
            infos = socket.getaddrinfo(host, port, type=socket.SOCK_STREAM)
            addresses = [ipaddress.ip_address(info[4][0].split("%", 1)[0]) for info in infos]
        if not addresses:
            return "host returned no addresses"
        if is_literal:
            if any(not _public_ip(ip) for ip in addresses):
                return "non-public IP literal refused"
        else:
            nonpublic = [ip for ip in addresses if not _public_ip(ip)]
            if nonpublic and host not in allow_nonpublic_hosts:
                return "host does not resolve only to public addresses"
            if any(not _approved_private_ip(ip) for ip in nonpublic):
                return "DNS answer includes a forbidden non-public address"
            if nonpublic and any(_public_ip(ip) for ip in addresses):
                return "mixed public and non-public DNS answers refused"
        return None
    except (OSError, UnicodeError, ValueError, socket.gaierror):
        return "host resolution or URL validation failed"


class _NoAutoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


class _Text(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.title = ""
        self._in_title = False
        self._skip = 0
        self.chunks: list[str] = []
        self._in_form = False
        self.password_form = False

    def handle_starttag(self, tag, attrs):
        attrs = {name.lower(): value or "" for name, value in attrs}
        if tag.lower() == "form":
            self._in_form = True
        if tag.lower() == "input" and attrs.get("type", "").lower() == "password" and self._in_form:
            self.password_form = True
        if tag.lower() == "title":
            self._in_title = True
        if tag.lower() in ("script", "style", "noscript", "svg"):
            self._skip += 1
        if tag.lower() in ("p", "div", "br", "li", "tr", "h1", "h2", "h3", "section") and not self._skip:
            self.chunks.append("\n")

    def handle_endtag(self, tag):
        if tag.lower() == "form":
            self._in_form = False
        if tag.lower() == "title":
            self._in_title = False
        if tag.lower() in ("script", "style", "noscript", "svg") and self._skip:
            self._skip -= 1
        if tag.lower() in ("p", "div", "li", "tr", "h1", "h2", "h3", "section") and not self._skip:
            self.chunks.append("\n")

    def handle_data(self, data):
        if self._in_title:
            self.title += data
        if not self._skip and data.strip():
            self.chunks.append(data.strip())


def _redacted_url(url: str) -> str:
    """Keep path and query key names for matching, never persist values/fragments."""
    try:
        parts = urlsplit(url)
        query = "&".join(f"{quote(k)}={'REDACTED' if _SENSITIVE_QUERY.search(k) else '…'}" for k, _ in parse_qsl(parts.query, keep_blank_values=True))
        return urlunsplit((parts.scheme, parts.netloc, parts.path, query, ""))
    except ValueError:
        return "[invalid URL]"


def _request_url(url: str) -> str:
    """Prepare a valid ASCII HTTP request target without changing URL semantics."""
    parts = urlsplit(url)
    host = parts.hostname.rstrip(".").encode("idna").decode("ascii").lower()
    if ":" in host:
        host = f"[{host}]"
    port = parts.port
    netloc = f"{host}:{port}" if port is not None else host
    path = quote(parts.path or "/", safe="/%:@!$&'()*+,;=-._~")
    query = quote(parts.query, safe="/%?:@!$&'()*+,;=-._~")
    return urlunsplit((parts.scheme.lower(), netloc, path, query, ""))


def fetch_page(url: str, *, transport=None, timeout: float = TIMEOUT_SECONDS, max_bytes: int = MAX_BYTES, allow_nonpublic_hosts=()) -> dict:
    """Read HTML without credentials; exact host allowlist may permit non-public DNS results."""
    allowed_hosts = _normalize_approved_hosts(allow_nonpublic_hosts)
    result = {"url": _redacted_url(url), "final_url": None, "status": None, "state": "not_read", "title": None, "text": None, "reason": None, "redirects": []}
    opener = transport or build_opener(_NoAutoRedirect())
    current = url
    for _ in range(MAX_REDIRECTS + 1):
        reason = _public_target(current, allowed_hosts)
        if reason:
            result["reason"] = reason
            result["final_url"] = _redacted_url(current)
            return result
        request = Request(_request_url(current), headers={"User-Agent": "CampusOS-local-review/1.0", "Accept": "text/html,application/xhtml+xml;q=0.9", "Accept-Encoding": "identity"}, method="GET")
        try:
            response = opener.open(request, timeout=timeout)
        except HTTPError as exc:
            response = exc
        except (URLError, OSError, ssl.SSLError, TimeoutError, ValueError) as exc:
            result["state"] = "failed"
            result["reason"] = f"request failed: {type(exc).__name__}"
            result["final_url"] = _redacted_url(current)
            return result
        with response:
            status = getattr(response, "status", None) or response.getcode()
            result["status"] = status
            location = response.headers.get("Location")
            if status in (301, 302, 303, 307, 308) and location:
                if len(result["redirects"]) >= MAX_REDIRECTS:
                    result["reason"] = "redirect limit exceeded"
                    result["final_url"] = _redacted_url(current)
                    return result
                target = urljoin(current, location)
                result["redirects"].append({"from": _redacted_url(current), "to": _redacted_url(target), "status": status})
                current = target
                continue
            result["final_url"] = _redacted_url(current)
            if status in (401, 403, 407, 429):
                result["state"] = "blocked"
                result["reason"] = f"HTTP {status}: authentication or access gate"
                return result
            content_type = response.headers.get("Content-Type", "").split(";", 1)[0].strip().lower()
            if status < 200 or status >= 300:
                result["reason"] = f"HTTP {status}"
                return result
            if content_type not in ("text/html", "application/xhtml+xml"):
                result["reason"] = "not HTML; page content not read"
                return result
            try:
                raw = response.read(max_bytes + 1)
            except (URLError, OSError, ssl.SSLError, TimeoutError, http.client.HTTPException, ValueError) as exc:
                result["state"] = "failed"
                result["reason"] = f"response read failed: {type(exc).__name__}"
                return result
            if len(raw) > max_bytes:
                result["reason"] = f"HTML exceeds {max_bytes} byte limit"
                return result
            charset = "utf-8"
            match = re.search(r"charset\s*=\s*[\"']?([\w.-]+)", response.headers.get("Content-Type", ""), re.I)
            if match:
                charset = match.group(1)
            try:
                source = raw.decode(charset, errors="replace")
            except LookupError:
                source = raw.decode("utf-8", errors="replace")
            parser = _Text()
            parser.feed(source)
            text = re.sub(r"[\t \u00a0]+", " ", "\n".join(parser.chunks))
            text = re.sub(r"\n\s*\n+", "\n", text).strip()
            login_title = re.search(r"(?:登录|登陆|认证|authentication|sign\s*in|log\s*in)", parser.title, re.I)
            blocked_evidence = re.search(r"(?:captcha|robot check|verify you are human|访问异常|异常访问|安全验证|请求过于频繁|access denied|temporarily blocked)", parser.title + "\n" + text[:5000], re.I)
            wechat_challenge = "appmsgcaptcha" in urlsplit(current).path.lower() or "当前环境异常，完成验证后即可继续访问" in text
            if parser.password_form or login_title or blocked_evidence or wechat_challenge:
                result["state"] = "blocked"
                result["reason"] = "login or access gate detected; content not retained" if parser.password_form or login_title else "CAPTCHA or abnormal-access page detected; content not retained"
                return result
            result.update(state="read", title=parser.title.strip()[:500], text=text, reason=None)
            return result
    result["reason"] = "redirect limit exceeded"
    result["final_url"] = _redacted_url(current)
    return result


def fetch_inventory(sources: dict[str, list[str]], *, workers: int, fetcher=None) -> list[dict]:
    """Fetch unique URLs concurrently, retaining input order and bounding each host."""
    if not 1 <= workers <= 4:
        raise ValueError("workers must be 1..4")
    fetcher = fetcher or fetch_page
    host_slots: dict[str, threading.Semaphore] = {}
    slots_lock = threading.Lock()

    def fetch_one(url: str, source_ids: list[str]) -> dict:
        host = (urlsplit(url).hostname or "").lower()
        with slots_lock:
            slot = host_slots.setdefault(host, threading.Semaphore(MAX_PER_HOST))
        with slot:
            return {"source_ids": list(dict.fromkeys(source_ids)), **fetcher(url)}

    urls = list(sources.items())
    with ThreadPoolExecutor(max_workers=workers, thread_name_prefix="campus-link-read") as pool:
        futures = [pool.submit(fetch_one, url, source_ids) for url, source_ids in urls]
        # Preserve deterministic input order; worker failures propagate to the caller.
        return [future.result() for future in futures]


def _secure_output(path: Path) -> None:
    try:
        path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    except FileExistsError:
        pass
    if path.parent.stat().st_mode & 0o077:
        raise PermissionError("output directory must not be accessible to group/other users")
    flags = os.O_WRONLY | os.O_CREAT | os.O_TRUNC
    if hasattr(os, "O_NOFOLLOW"):
        flags |= os.O_NOFOLLOW
    fd = os.open(path, flags, 0o600)
    os.fchmod(fd, 0o600)
    os.close(fd)


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("input", type=Path, help="JSONL with {source_id, content}; source IDs must not contain private message text")
    ap.add_argument("output", type=Path, help="private JSONL output path (created mode 0600)")
    ap.add_argument("--max-pages", type=int, default=300)
    ap.add_argument("--workers", type=int, default=2)
    ap.add_argument("--allow-nonpublic-host", action="append", default=[], metavar="HOST", help="exact source hostname whose non-public DNS result may be used; repeat for each host")
    args = ap.parse_args(argv)
    if not 1 <= args.max_pages <= 2000:
        ap.error("--max-pages must be 1..2000")
    if not 1 <= args.workers <= 4:
        ap.error("--workers must be 1..4")
    try:
        allowed_hosts = _normalize_approved_hosts(args.allow_nonpublic_host)
    except ValueError as exc:
        ap.error(str(exc))
    if args.input.resolve() == args.output.resolve():
        ap.error("input and output must be different files")
    rows: list[dict] = []
    with args.input.open(encoding="utf-8") as input_file:
        for line_no, line in enumerate(input_file, 1):
            if not line.strip():
                continue
            try:
                row = json.loads(line)
            except json.JSONDecodeError as exc:
                print(f"input line {line_no}: invalid JSON ({exc.msg})", file=sys.stderr)
                continue
            source_id = row.get("source_id")
            if not isinstance(source_id, str) or not source_id or len(source_id) > 200:
                print(f"input line {line_no}: invalid source_id", file=sys.stderr)
                continue
            for link in extract_urls(row.get("content", row.get("urls", ""))):
                rows.append({"source_id": source_id, "url": link})
    # Deduplicate links but retain every originating message ID.
    sources: dict[str, list[str]] = {}
    for row in rows:
        sources.setdefault(row["url"], []).append(row["source_id"])
    _secure_output(args.output)
    count = 0
    selected = list(sources.items())[:args.max_pages]
    with args.output.open("w", encoding="utf-8") as output:
        def approved_fetcher(url):
            return fetch_page(url, allow_nonpublic_hosts=allowed_hosts)
        receipts = fetch_inventory(dict(selected), workers=args.workers, fetcher=approved_fetcher) if selected else []
        for item in receipts:
            output.write(json.dumps(item, ensure_ascii=False) + "\n")
            output.flush()
            count += 1
        skipped_urls = list(sources.items())[count:]
        for url, source_ids in skipped_urls:
            output.write(json.dumps({"source_ids": list(dict.fromkeys(source_ids)), "url": _redacted_url(url), "final_url": None, "status": None, "state": "not_read", "title": None, "text": None, "reason": "not attempted: page cap reached", "redirects": []}, ensure_ascii=False) + "\n")
    skipped = len(skipped_urls)
    print(json.dumps({"unique_urls": len(sources), "pages_attempted": count, "skipped_unique_urls": skipped, "output": str(args.output), "output_mode": "0600"}, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
