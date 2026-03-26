import asyncio
import posixpath
import re
import shlex
import stat as stat_mod
from collections.abc import Awaitable, Callable
from typing import Literal

import asyncssh

from app.config import settings
from app.models.schemas import DirEntry, FileUploadResponse, ListDirResponse, ReadFileResponse, ServiceUnit

_UNIT_NAME_RE = re.compile(r"^[a-zA-Z0-9_.@-]+$")

# SFTP directory type when permissions are missing from STAT
_SFTP_TYPE_DIR = getattr(asyncssh, "FILEXFER_TYPE_DIRECTORY", 2)


def _sftp_entry_is_dir(st: asyncssh.SFTPAttrs) -> bool:
    perm = getattr(st, "permissions", None)
    if perm is not None:
        return stat_mod.S_ISDIR(perm)
    return getattr(st, "type", None) == _SFTP_TYPE_DIR


def is_probable_log_path(path: str) -> bool:
    p = path.lower()
    bn = posixpath.basename(p)
    if bn.endswith(".log"):
        return True
    if ".log." in bn or bn.endswith(".log.1"):
        return True
    if "/var/log" in p or p.startswith("/var/log"):
        return True
    if "/log/" in p or bn.endswith("_log"):
        return True
    return False


def normalize_remote_path(path: str) -> str:
    raw = (path or "").strip() or "/"
    cleaned = posixpath.normpath(raw)
    if cleaned in ("", "."):
        cleaned = "/"
    if not cleaned.startswith("/"):
        cleaned = "/" + cleaned
    return cleaned


def assert_safe_unit_name(unit: str) -> None:
    u = unit.strip()
    if not u or ".." in u or not _UNIT_NAME_RE.match(u):
        raise ValueError("Invalid unit name")


async def _run(conn: asyncssh.SSHClientConnection, command: str) -> tuple[str, str, int | None]:
    result = await asyncio.wait_for(
        conn.run(command, check=False),
        timeout=settings.ssh_command_timeout,
    )
    exit_code = result.exit_status
    return result.stdout or "", result.stderr or "", exit_code


async def list_directory(conn: asyncssh.SSHClientConnection, path: str) -> ListDirResponse:
    norm = normalize_remote_path(path)
    entries: list[DirEntry] = []
    async with conn.start_sftp_client() as sftp:
        try:
            names = await sftp.listdir(norm)
        except (OSError, asyncssh.SFTPError) as e:
            raise PermissionError(str(e)) from e

        names = sorted(names)
        if len(names) > settings.max_dir_entries:
            names = names[: settings.max_dir_entries]

        for name in names:
            if name in (".", ".."):
                continue
            full = posixpath.join(norm, name)
            try:
                st = await sftp.stat(full)
            except (OSError, asyncssh.SFTPError):
                continue
            is_dir = _sftp_entry_is_dir(st)
            size = int(st.size) if st.size is not None else None
            mtime_val = getattr(st, "mtime", None)
            mtime: int | None
            if mtime_val is None:
                mtime = None
            elif isinstance(mtime_val, (int, float)):
                mtime = int(mtime_val)
            elif hasattr(mtime_val, "timestamp"):
                mtime = int(mtime_val.timestamp())
            else:
                mtime = None
            entries.append(
                DirEntry(name=name, path=full, is_dir=is_dir, size=size, mtime=mtime),
            )

    entries.sort(key=lambda e: (not e.is_dir, e.name.lower()))
    return ListDirResponse(path=norm, entries=entries)


async def read_file(
    conn: asyncssh.SSHClientConnection,
    path: str,
    *,
    mode: Literal["auto", "head", "tail"] = "auto",
) -> ReadFileResponse:
    norm = normalize_remote_path(path)
    limit = settings.max_file_bytes
    use_tail = mode == "tail" or (mode == "auto" and is_probable_log_path(norm))

    async with conn.start_sftp_client() as sftp:
        try:
            st = await sftp.stat(norm)
        except (OSError, asyncssh.SFTPError) as e:
            raise PermissionError(str(e)) from e
        size = int(st.size or 0)

        try:
            async with sftp.open(norm, "rb") as handle:
                if use_tail:
                    if size > limit:
                        start = max(0, size - limit)
                        await handle.seek(start)
                        data = await handle.read()
                        truncated = start > 0
                        prefix = (
                            "[… omitted start of file — showing last "
                            f"{len(data):,} bytes …]\n\n"
                            if truncated
                            else ""
                        )
                        text = prefix + data.decode("utf-8", errors="replace")
                        return ReadFileResponse(
                            path=norm,
                            content=text,
                            truncated=truncated,
                            preview_mode="tail",
                        )
                    data = await handle.read()
                    text = data.decode("utf-8", errors="replace")
                    return ReadFileResponse(
                        path=norm,
                        content=text,
                        truncated=False,
                        preview_mode="tail",
                    )

                data = await handle.read(limit + 1)
        except (OSError, asyncssh.SFTPError) as e:
            raise PermissionError(str(e)) from e

    truncated = len(data) > limit
    chunk = data[:limit]
    text = chunk.decode("utf-8", errors="replace")
    return ReadFileResponse(
        path=norm,
        content=text,
        truncated=truncated,
        preview_mode="head",
    )


async def read_file_text_snippet(
    conn: asyncssh.SSHClientConnection,
    path: str,
    *,
    max_lines: int,
    max_bytes: int,
) -> tuple[str, str, bool, int]:
    """First up to max_lines lines, reading at most max_bytes. Returns path, text, truncated, line count."""
    norm = normalize_remote_path(path)
    cap = max(1, max_lines)
    byte_limit = max(1024, max_bytes)

    async with conn.start_sftp_client() as sftp:
        try:
            st = await sftp.stat(norm)
        except (OSError, asyncssh.SFTPError) as e:
            raise PermissionError(str(e)) from e
        if _sftp_entry_is_dir(st):
            raise PermissionError("Path is a directory")
        size = int(st.size or 0)
        try:
            async with sftp.open(norm, "rb") as handle:
                raw = await handle.read(byte_limit + 1)
        except (OSError, asyncssh.SFTPError) as e:
            raise PermissionError(str(e)) from e

    truncated_by_bytes = len(raw) > byte_limit
    chunk = raw[:byte_limit]
    text = chunk.decode("utf-8", errors="replace")
    lines = text.splitlines()
    if len(lines) > cap:
        lines = lines[:cap]
        truncated_by_lines = True
    else:
        truncated_by_lines = False
    truncated = truncated_by_bytes or truncated_by_lines or size > len(chunk)
    body = "\n".join(lines)
    return norm, body, truncated, len(lines)


def _remote_join_dir_file(remote_dir: str, filename: str) -> str:
    d = normalize_remote_path(remote_dir)
    base = posixpath.basename((filename or "").replace("\\", "/"))
    if not base or base in (".", "..") or "/" in base or ".." in base:
        raise ValueError("Invalid file name")
    return posixpath.join(d, base)


async def upload_file_stream(
    conn: asyncssh.SSHClientConnection,
    remote_dir: str,
    filename: str,
    read_chunk: Callable[[], Awaitable[bytes]],
    *,
    max_bytes: int,
) -> FileUploadResponse:
    """read_chunk: async callable returning bytes (empty when done)."""
    dest = _remote_join_dir_file(remote_dir, filename)
    written = 0
    async with conn.start_sftp_client() as sftp:
        try:
            async with sftp.open(dest, "wb") as handle:
                while True:
                    chunk = await read_chunk()
                    if not chunk:
                        break
                    written += len(chunk)
                    if written > max_bytes:
                        try:
                            await sftp.remove(dest)
                        except (OSError, asyncssh.SFTPError):
                            pass
                        raise PermissionError(
                            f"Upload exceeds limit ({max_bytes:,} bytes)",
                        )
                    await handle.write(chunk)
        except (OSError, asyncssh.SFTPError) as e:
            raise PermissionError(str(e)) from e
    return FileUploadResponse(path=dest, bytes_written=written)


async def ensure_remote_regular_file(conn: asyncssh.SSHClientConnection, path: str) -> None:
    norm = normalize_remote_path(path)
    async with conn.start_sftp_client() as sftp:
        try:
            st = await sftp.stat(norm)
        except (OSError, asyncssh.SFTPError) as e:
            raise PermissionError(str(e)) from e
        if _sftp_entry_is_dir(st):
            raise PermissionError("Path is a directory, not a file")


async def download_file_stream(
    conn: asyncssh.SSHClientConnection,
    path: str,
    *,
    chunk_size: int = 64 * 1024,
):
    """Async iterator of bytes chunks for StreamingResponse."""
    norm = normalize_remote_path(path)
    async with conn.start_sftp_client() as sftp:
        try:
            st = await sftp.stat(norm)
        except (OSError, asyncssh.SFTPError) as e:
            raise PermissionError(str(e)) from e
        if _sftp_entry_is_dir(st):
            raise PermissionError("Path is a directory, not a file")
        try:
            async with sftp.open(norm, "rb") as handle:
                while True:
                    chunk = await handle.read(chunk_size)
                    if not chunk:
                        break
                    yield chunk
        except (OSError, asyncssh.SFTPError) as e:
            raise PermissionError(str(e)) from e


async def get_crontab(conn: asyncssh.SSHClientConnection) -> tuple[str, str, int | None]:
    return await _run(conn, "crontab -l 2>/dev/null || true")


async def list_services(conn: asyncssh.SSHClientConnection) -> list[ServiceUnit]:
    stdout, _, _ = await _run(
        conn,
        "systemctl list-units --type=service --no-legend --no-pager 2>/dev/null || true",
    )
    units: list[ServiceUnit] = []
    line_re = re.compile(r"^(\S+)\s+(\S+)\s+(\S+)\s+(\S+)\s+(.*)$")
    for line in stdout.splitlines():
        line = line.strip()
        if not line:
            continue
        m = line_re.match(line)
        if not m:
            continue
        unit, load, active, sub, desc = m.groups()
        if not unit.endswith(".service"):
            continue
        units.append(
            ServiceUnit(
                unit=unit,
                load=load,
                active=active,
                sub=sub,
                description=desc.strip(),
            ),
        )
    return units


async def cat_service(conn: asyncssh.SSHClientConnection, unit: str) -> tuple[str, str, int | None]:
    assert_safe_unit_name(unit)
    return await _run(conn, f"systemctl cat -- {shlex.quote(unit)}")


async def health(conn: asyncssh.SSHClientConnection) -> tuple[str, str]:
    who_out, who_err, _ = await _run(conn, "whoami")
    uname_out, uname_err, _ = await _run(conn, "uname -a")
    whoami = (who_out or who_err).strip()
    uname = (uname_out or uname_err).strip()
    return whoami, uname
