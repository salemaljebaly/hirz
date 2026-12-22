"""Lets the shared behaviour tests use this SDK: one JSON command per line, one answer per line."""

import json
import sys
from concurrent.futures import ThreadPoolExecutor

from hirz import Hirz, HirzError

client: Hirz | None = None
changes: list[list[str]] = []


def do(it: dict) -> dict:
    global client
    match it["do"]:
        case "open":
            client = Hirz(it["url"], it["token"], it["project"], it["environment"], refresh_seconds=it["refreshSeconds"], stale_seconds=it["staleSeconds"])
        case "get":
            return {"value": client.get(it["name"])}
        case "many":
            with ThreadPoolExecutor(it["times"]) as pool:
                return {"values": list(pool.map(client.get, [it["name"]] * it["times"]))}
        case "all":
            return {"values": client.all()}
        case "set":
            client.set(it["values"], it["message"])
        case "delete":
            client.delete(it["names"])
        case "listen":
            client.on_change(changes.append)
        case "changes":
            return {"changes": changes}
        case "show":
            return {"text": f"{client} {client!r}"}
        case "call":
            return {"answer": client.call(it["method"], it["path"], it.get("body"))}
        case "close":
            client.close()
    return {}


for line in sys.stdin:
    try:
        answer = do(json.loads(line))
    except HirzError as error:
        answer = {"error": {"status": error.status, "code": error.code, "message": str(error)}}
    except ValueError as error:
        answer = {"error": {"status": 0, "code": "wrong_use", "message": str(error)}}
    print(json.dumps(answer), flush=True)
