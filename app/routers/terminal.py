import asyncio
import base64
import logging
from typing import Any

import asyncssh
from fastapi import APIRouter, WebSocket, WebSocketDisconnect

from app.services.connection_manager import manager

logger = logging.getLogger(__name__)

router = APIRouter(tags=["terminal"])


async def _drain_stdin(stdin: object) -> None:
    drain = getattr(stdin, "drain", None)
    if drain is not None:
        maybe = drain()
        if asyncio.iscoroutine(maybe):
            await maybe


@router.websocket("/connections/{connection_id}/terminal/ws")
async def terminal_ws(websocket: WebSocket, connection_id: str) -> None:
    await websocket.accept()
    entry = manager.get(connection_id)
    if not entry:
        await websocket.close(code=4004)
        return

    conn = entry.conn
    cols, rows = 120, 32

    process: Any = None
    pty_kw: dict[str, Any] = {
        "term_type": "xterm-256color",
        "term_size": (cols, rows),
    }

    async def _spawn_shell() -> Any:
        try:
            return await conn.create_process(**pty_kw, encoding=None)
        except TypeError:
            return await conn.create_process(**pty_kw)

    async def _spawn_bash() -> Any:
        try:
            return await conn.create_process("bash", "-l", **pty_kw, encoding=None)
        except TypeError:
            return await conn.create_process("bash", "-l", **pty_kw)

    try:
        try:
            process = await _spawn_shell()
        except asyncssh.Error:
            process = await _spawn_bash()
    except Exception as e:
        logger.exception("terminal spawn failed")
        try:
            await websocket.send_json({"type": "error", "message": str(e) or "spawn failed"})
        except Exception:
            pass
        await websocket.close(code=4000)
        return

    stop = asyncio.Event()

    async def pump_stdout() -> None:
        assert process is not None
        try:
            while not stop.is_set():
                data = await process.stdout.read(65536)
                if not data:
                    break
                if isinstance(data, str):
                    data = data.encode("utf-8", errors="replace")
                try:
                    await websocket.send_json(
                        {
                            "type": "stdout",
                            "b": base64.b64encode(data).decode("ascii"),
                        },
                    )
                except Exception:
                    break
        except asyncio.CancelledError:
            raise
        except Exception:
            pass
        try:
            await websocket.send_json({"type": "exit"})
        except Exception:
            pass

    out_task = asyncio.create_task(pump_stdout())

    try:
        while not stop.is_set():
            try:
                msg = await websocket.receive_json()
            except WebSocketDisconnect:
                break
            mtype = msg.get("type")
            if mtype == "stdin" and process is not None:
                raw = msg.get("data", "")
                if isinstance(raw, str):
                    b = raw.encode("utf-8")
                else:
                    b = base64.b64decode(msg.get("b", ""))
                try:
                    process.stdin.write(b)
                except TypeError:
                    process.stdin.write(b.decode("utf-8", errors="replace"))
                await _drain_stdin(process.stdin)
            elif mtype == "resize" and process is not None:
                cols = max(20, min(500, int(msg.get("cols", cols))))
                rows = max(5, min(200, int(msg.get("rows", rows))))
                ch = getattr(process, "change_terminal_size", None)
                if callable(ch):
                    try:
                        ch(cols, rows)
                    except Exception:
                        pass
    except WebSocketDisconnect:
        pass
    except Exception:
        logger.exception("terminal websocket loop")
    finally:
        stop.set()
        out_task.cancel()
        try:
            await out_task
        except asyncio.CancelledError:
            pass
        except Exception:
            pass
        if process is not None:
            try:
                process.close()
            except Exception:
                pass
            try:
                await asyncio.wait_for(process.wait(), timeout=3.0)
            except Exception:
                pass
        try:
            await websocket.close()
        except Exception:
            pass
