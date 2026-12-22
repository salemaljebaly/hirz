"""Secrets of one Hirz environment, kept in memory and read again when they get old."""

from __future__ import annotations

import json
import os
import random
import threading
import time
import uuid
from collections.abc import Callable, Iterable, Mapping
from http.client import HTTPException
from typing import Any
from urllib.error import HTTPError
from urllib.parse import quote, urlencode, urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener

__all__ = ["Hirz", "HirzError"]
_LOCAL = {"localhost", "127.0.0.1", "::1"}


class HirzError(Exception):
    """``status`` is 0 when the server could not be reached. ``code`` never changes its meaning."""

    def __init__(self, status: int, code: str, message: str, details: dict | None = None, request_id: str | None = None):
        super().__init__(message)
        self.status, self.code, self.details, self.request_id = status, code, details or {}, request_id

    @property
    def _may_pass(self) -> bool:
        return self.status in (0, 429) or self.status >= 500


class _NoRedirect(HTTPRedirectHandler):
    """A redirect could carry the token to another server."""

    def redirect_request(self, *_: Any) -> None:
        return None


class _Held:
    def __init__(self, values: dict[str, str], hidden: set[str], etag: str, read_at: float):
        self.values, self.hidden, self.etag, self.read_at = values, hidden, etag, read_at


class Hirz:
    """Safe to share between threads. While the server is down the last values are used."""

    def __init__(
        self,
        url: str | None = None,
        token: str | Callable[[bool], str] | None = None,
        project: str | None = None,
        environment: str | None = None,
        path: str | None = None,
        *,
        refresh_seconds: float = 60,
        stale_seconds: float = 86_400,
        timeout_seconds: float = 10,
    ):
        parts = urlsplit(_need(url, "the address of the server", "HIRZ_URL"))
        if parts.scheme not in ("http", "https") or not parts.netloc:
            raise ValueError("The address of the server has to start with https://.")
        if parts.scheme != "https" and parts.hostname not in _LOCAL and os.environ.get("HIRZ_ALLOW_HTTP") != "1":
            raise ValueError(f"{parts.netloc} is not encrypted. Use https, or set HIRZ_ALLOW_HTTP=1 on a network you trust.")
        self._url = f"{parts.scheme}://{parts.netloc}"
        self._token = token or _need(None, "a token", "HIRZ_TOKEN")
        self._project = _need(project, "a project", "HIRZ_PROJECT")
        self._environment = _need(environment, "an environment", "HIRZ_ENVIRONMENT")
        self._path = path or os.environ.get("HIRZ_PATH") or "/"
        self._refresh, self._stale, self._timeout = refresh_seconds, stale_seconds, timeout_seconds
        self._opener = build_opener(_NoRedirect())
        self._lock = threading.Lock()
        self._held: _Held | None = None
        self._next = 0.0
        self._listeners: list[Callable[[list[str]], None]] = []
        self._stopped: threading.Event | None = None

    def get(self, name: str) -> str:
        held = self._fresh()
        if name in held.values:
            return held.values[name]
        if name in held.hidden:
            raise HirzError(403, "not_allowed", f"You may see that {name} exists, but not its value.")
        raise HirzError(404, "not_found", f"There is no secret {name} in {self._environment} {self._path}.")

    def all(self) -> dict[str, str]:
        return dict(self._fresh().values)

    def set(self, values: Mapping[str, str], message: str = "") -> None:
        """Writes in one commit. The new values are read back on the next use."""
        secrets = [{"name": name, "value": value} for name, value in values.items()]
        self._write("secrets", {"secrets": secrets, "message": message})

    def delete(self, names: Iterable[str], message: str = "") -> None:
        self._write("secrets/delete", {"names": list(names), "message": message})

    def on_change(self, listener: Callable[[list[str]], None]) -> Callable[[], None]:
        """Calls you with the changed names, never the values. Returns a function that stops it."""
        self._listeners.append(listener)
        if self._stopped is None:
            self._stopped = threading.Event()
            threading.Thread(target=self._watch, args=(self._stopped,), daemon=True, name="hirz").start()

        def stop() -> None:
            if listener in self._listeners:
                self._listeners.remove(listener)
            if not self._listeners:
                self._stop()

        return stop

    def call(self, method: str, path: str, body: Any = None, query: Mapping[str, str] | None = None) -> Any:
        """Any other route of the API, like ``call("GET", "/v1/projects")``."""
        search = f"?{urlencode(query)}" if query else ""
        headers = {} if method == "GET" else {"idempotency-key": str(uuid.uuid4())}
        return self._authorized(method, path + search, headers, body, 3)[1]

    def close(self) -> None:
        """Forgets the values and stops looking for changes."""
        self._listeners.clear()
        self._stop()
        self._held = None

    def __enter__(self) -> Hirz:
        return self

    def __exit__(self, *_: Any) -> None:
        self.close()

    def __repr__(self) -> str:
        return f"Hirz({self._url}, {self._project}, {self._environment}, {self._path})"

    def __getstate__(self) -> None:
        raise TypeError("A Hirz client holds secrets and is not written to disk.")

    def _stop(self) -> None:
        if self._stopped:
            self._stopped.set()
        self._stopped = None

    def _watch(self, stopped: threading.Event) -> None:
        while not stopped.is_set():
            try:
                self._fresh()
            except Exception:  # noqa: BLE001 - the next look may work, and whoever asks for a value sees the problem
                pass
            stopped.wait(max(self._refresh, 0.25))

    def _fresh(self) -> _Held:
        held = self._held
        if held and time.monotonic() < self._next:
            return held
        # Many callers at once cause one request: the others wait here and find it done.
        with self._lock:
            if self._held and time.monotonic() < self._next:
                return self._held
            held, changed = self._read()
        if changed:
            for listener in list(self._listeners):
                listener(changed)
        return held

    def _read(self) -> tuple[_Held, list[str]]:
        old = self._held
        query = {"environment": self._environment, "path": self._path, "reveal": "true", "resolve": "true", "personal": "true"}
        headers = {"if-none-match": f'"{old.etag}"'} if old else {}
        try:
            # With old values at hand there is no reason to keep the caller waiting.
            status, answer = self._authorized("GET", f"{self._base}/secrets?{urlencode(query)}", headers, None, 1 if old else 3)
        except HirzError as error:
            if not error._may_pass:
                self._held = None
            if not old or not error._may_pass or time.monotonic() - old.read_at > self._stale:
                raise
            self._next = time.monotonic() + min(self._refresh, 5)
            return old, []
        now = time.monotonic()
        self._next = now + self._refresh
        if old and status == 304:
            old.read_at = now
            return old, []
        items = answer["items"]
        values = {item["name"]: item["value"] for item in items if item["value"] is not None}
        self._held = _Held(values, {item["name"] for item in items if item["value"] is None}, answer["etag"], now)
        changed = [n for n in sorted({*old.values, *values}) if old.values.get(n) != values.get(n)] if old else []
        return self._held, changed

    @property
    def _base(self) -> str:
        return f"/v1/projects/{quote(self._project, safe='')}"

    def _write(self, route: str, body: dict) -> None:
        # The same key on every try: a write that arrived twice happens once.
        place = {"environment": self._environment, "path": self._path}
        self._authorized("POST", f"{self._base}/{route}", {"idempotency-key": str(uuid.uuid4())}, {**place, **body}, 3)
        self._next = 0.0

    def _authorized(self, method: str, path: str, headers: dict[str, str], body: Any, tries: int) -> tuple[int, Any]:
        for fresh in (False, True):
            token = self._token(fresh) if callable(self._token) else self._token
            try:
                return self._send(method, path, {**headers, "authorization": f"Bearer {token}"}, body, tries)
            except HirzError as error:
                if error.status != 401 or fresh or not callable(self._token):
                    raise
        raise AssertionError

    def _send(self, method: str, path: str, headers: dict[str, str], body: Any, tries: int) -> tuple[int, Any]:
        """Tries again after what may pass by itself, and waits as long as the server asks, up to five seconds."""
        data = None if body is None else json.dumps(body).encode()
        headers = {**headers, "accept": "application/json", "user-agent": "hirz-sdk-python", "content-type": "application/json"}
        for attempt in range(1, tries + 1):
            asked = 0.0
            try:
                with self._opener.open(Request(self._url + path, data, headers, method=method), timeout=self._timeout) as response:
                    return response.status, json.loads(response.read())
            except HTTPError as error:
                with error:
                    if error.code == 304:
                        return 304, None
                    failure = _failure(error.code, error.read())
                if error.code not in (429, 502, 503, 504):
                    raise failure from None
                asked = float(error.headers.get("retry-after") or 0)
            except (OSError, HTTPException, ValueError):
                failure = HirzError(0, "unreachable", "The server cannot be reached.")
            if attempt == tries:
                raise failure from None
            time.sleep(min(asked, 5) if asked else 0.2 * 2 ** (attempt - 1) * (0.5 + random.random()))
        raise AssertionError


def _failure(status: int, text: bytes) -> HirzError:
    try:
        error = json.loads(text)["error"]
        return HirzError(status, error["code"], error["message"], error.get("details"), error.get("requestId"))
    except (ValueError, KeyError, TypeError):
        return HirzError(status, "failed", f"The server answered {status}.")


def _need(value: str | None, what: str, name: str) -> str:
    value = value or os.environ.get(name)
    if not value:
        raise ValueError(f"Hirz needs {what}: pass it, or set {name}.")
    return value
