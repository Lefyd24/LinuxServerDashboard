import asyncio
import mimetypes
import posixpath
from urllib.parse import quote

import asyncssh
from typing import Literal

from fastapi import APIRouter, File, Form, HTTPException, Query, UploadFile
from fastapi.responses import StreamingResponse

from app.config import settings
from app.models.schemas import (
    ConnectRequest,
    ConnectResponse,
    CronResponse,
    FileSnippetResponse,
    FileUploadResponse,
    HealthResponse,
    ListDirResponse,
    ListServicesResponse,
    ReadFileResponse,
    ServiceCatResponse,
)
from app.services import linux_ops
from app.services.connection_manager import manager

router = APIRouter(tags=["api"])


def _session(connection_id: str):
    entry = manager.get(connection_id)
    if not entry:
        raise HTTPException(status_code=404, detail="Unknown or closed connection")
    return entry


@router.post("/connections", response_model=ConnectResponse)
async def create_connection(body: ConnectRequest) -> ConnectResponse:
    if body.mode != "ssh":
        raise HTTPException(status_code=400, detail="Only ssh mode is supported")
    try:
        cid = await manager.create_ssh(
            body.host,
            body.port,
            body.username,
            password=body.password,
            private_key=body.private_key,
            passphrase=body.passphrase,
            connect_timeout=body.connect_timeout_seconds,
            jump_host=body.jump_host,
            jump_port=body.jump_port,
            jump_username=body.jump_username,
            jump_password=body.jump_password,
            jump_private_key=body.jump_private_key,
            jump_passphrase=body.jump_passphrase,
        )
    except asyncio.TimeoutError as e:
        raise HTTPException(
            status_code=504,
            detail=(
                "SSH connection timed out (VPN/slow link: try a higher connect timeout, "
                "or use a bastion if the target is not directly reachable)."
            ),
        ) from e
    except asyncssh.Error as e:
        raise HTTPException(status_code=502, detail=str(e) or "SSH connection failed") from e
    except OSError as e:
        raise HTTPException(status_code=502, detail=str(e)) from e
    return ConnectResponse(connection_id=cid)


@router.delete("/connections/{connection_id}")
async def delete_connection(connection_id: str) -> dict[str, bool]:
    ok = await manager.close(connection_id)
    if not ok:
        raise HTTPException(status_code=404, detail="Unknown connection")
    return {"ok": True}


@router.get("/connections/{connection_id}/health", response_model=HealthResponse)
async def connection_health(connection_id: str) -> HealthResponse:
    entry = _session(connection_id)
    try:
        whoami, uname = await linux_ops.health(entry.conn)
    except asyncio.TimeoutError as e:
        raise HTTPException(status_code=504, detail="Command timed out") from e
    except (OSError, asyncssh.Error) as e:
        raise HTTPException(status_code=502, detail=str(e)) from e
    return HealthResponse(whoami=whoami, uname=uname)


@router.get("/connections/{connection_id}/files/list", response_model=ListDirResponse)
async def files_list(
    connection_id: str,
    path: str = Query("/", description="Absolute path on remote host"),
) -> ListDirResponse:
    entry = _session(connection_id)
    try:
        return await linux_ops.list_directory(entry.conn, path)
    except PermissionError as e:
        raise HTTPException(status_code=403, detail=str(e)) from e
    except asyncio.TimeoutError as e:
        raise HTTPException(status_code=504, detail="SFTP timed out") from e
    except (OSError, asyncssh.Error) as e:
        raise HTTPException(status_code=502, detail=str(e)) from e


@router.get("/connections/{connection_id}/files/read", response_model=ReadFileResponse)
async def files_read(
    connection_id: str,
    path: str = Query(..., min_length=1, description="Absolute file path"),
    mode: Literal["auto", "head", "tail"] = Query(
        "auto",
        description="Log-style paths use tail in auto mode",
    ),
) -> ReadFileResponse:
    entry = _session(connection_id)
    try:
        return await linux_ops.read_file(entry.conn, path, mode=mode)
    except PermissionError as e:
        raise HTTPException(status_code=403, detail=str(e)) from e
    except asyncio.TimeoutError as e:
        raise HTTPException(status_code=504, detail="SFTP timed out") from e
    except (OSError, asyncssh.Error) as e:
        raise HTTPException(status_code=502, detail=str(e)) from e


@router.get("/connections/{connection_id}/files/snippet", response_model=FileSnippetResponse)
async def files_snippet(
    connection_id: str,
    path: str = Query(..., min_length=1, description="Absolute file path"),
    max_lines: int = Query(100, ge=1, le=500, description="Max text lines to return"),
) -> FileSnippetResponse:
    entry = _session(connection_id)
    try:
        norm, text, truncated, n = await linux_ops.read_file_text_snippet(
            entry.conn,
            path,
            max_lines=max_lines,
            max_bytes=settings.chat_snippet_max_bytes,
        )
    except PermissionError as e:
        raise HTTPException(status_code=403, detail=str(e)) from e
    except asyncio.TimeoutError as e:
        raise HTTPException(status_code=504, detail="SFTP timed out") from e
    except (OSError, asyncssh.Error) as e:
        raise HTTPException(status_code=502, detail=str(e)) from e
    return FileSnippetResponse(
        path=norm,
        content=text,
        truncated=truncated,
        lines_returned=n,
        max_lines=max_lines,
    )


@router.get("/connections/{connection_id}/files/download")
async def files_download(
    connection_id: str,
    path: str = Query(..., min_length=1, description="Absolute remote file path"),
):
    entry = _session(connection_id)
    norm = linux_ops.normalize_remote_path(path)
    raw_name = posixpath.basename(norm) or "download"
    ascii_name = raw_name.encode("ascii", "replace").decode("ascii").replace('"', "_") or "download"
    disp = f'attachment; filename="{ascii_name}"; filename*=UTF-8\'\'{quote(raw_name)}'

    try:
        await linux_ops.ensure_remote_regular_file(entry.conn, norm)
    except PermissionError as e:
        raise HTTPException(status_code=403, detail=str(e)) from e
    except asyncio.TimeoutError as e:
        raise HTTPException(status_code=504, detail="SFTP timed out") from e
    except (OSError, asyncssh.Error) as e:
        raise HTTPException(status_code=502, detail=str(e)) from e

    async def body():
        async for chunk in linux_ops.download_file_stream(entry.conn, norm):
            yield chunk

    return StreamingResponse(
        body(),
        media_type="application/octet-stream",
        headers={"Content-Disposition": disp},
    )


@router.get("/connections/{connection_id}/files/preview")
async def files_preview(
    connection_id: str,
    path: str = Query(..., min_length=1, description="Absolute remote file path"),
):
    entry = _session(connection_id)
    norm = linux_ops.normalize_remote_path(path)
    raw_name = posixpath.basename(norm) or "preview"
    ascii_name = raw_name.encode("ascii", "replace").decode("ascii").replace('"', "_") or "preview"
    disp = f'inline; filename="{ascii_name}"; filename*=UTF-8\'\'{quote(raw_name)}'
    media_type = mimetypes.guess_type(raw_name)[0] or "application/octet-stream"

    try:
        await linux_ops.ensure_remote_regular_file(entry.conn, norm)
    except PermissionError as e:
        raise HTTPException(status_code=403, detail=str(e)) from e
    except asyncio.TimeoutError as e:
        raise HTTPException(status_code=504, detail="SFTP timed out") from e
    except (OSError, asyncssh.Error) as e:
        raise HTTPException(status_code=502, detail=str(e)) from e

    async def body():
        async for chunk in linux_ops.download_file_stream(entry.conn, norm):
            yield chunk

    return StreamingResponse(
        body(),
        media_type=media_type,
        headers={"Content-Disposition": disp},
    )


@router.post("/connections/{connection_id}/files/upload", response_model=FileUploadResponse)
async def files_upload(
    connection_id: str,
    remote_dir: str = Form(..., description="Absolute directory on remote host"),
    upload: UploadFile = File(...),
) -> FileUploadResponse:
    entry = _session(connection_id)
    name = (upload.filename or "upload.bin").replace("\\", "/").split("/")[-1] or "upload.bin"

    async def read_chunk() -> bytes:
        return await upload.read(64 * 1024)

    try:
        return await linux_ops.upload_file_stream(
            entry.conn,
            remote_dir,
            name,
            read_chunk,
            max_bytes=settings.max_upload_bytes,
        )
    except PermissionError as e:
        msg = str(e)
        if "exceeds limit" in msg.lower():
            raise HTTPException(status_code=413, detail=msg) from e
        raise HTTPException(status_code=403, detail=msg) from e
    except asyncio.TimeoutError as e:
        raise HTTPException(status_code=504, detail="SFTP timed out") from e
    except (OSError, asyncssh.Error) as e:
        raise HTTPException(status_code=502, detail=str(e)) from e


@router.get("/connections/{connection_id}/cron", response_model=CronResponse)
async def cron_tab(connection_id: str) -> CronResponse:
    entry = _session(connection_id)
    try:
        out, err, code = await linux_ops.get_crontab(entry.conn)
    except asyncio.TimeoutError as e:
        raise HTTPException(status_code=504, detail="Command timed out") from e
    except (OSError, asyncssh.Error) as e:
        raise HTTPException(status_code=502, detail=str(e)) from e
    return CronResponse(stdout=out, stderr=err, exit_code=code)


@router.get("/connections/{connection_id}/services", response_model=ListServicesResponse)
async def list_services(connection_id: str) -> ListServicesResponse:
    entry = _session(connection_id)
    try:
        units = await linux_ops.list_services(entry.conn)
    except asyncio.TimeoutError as e:
        raise HTTPException(status_code=504, detail="Command timed out") from e
    except (OSError, asyncssh.Error) as e:
        raise HTTPException(status_code=502, detail=str(e)) from e
    return ListServicesResponse(units=units)


@router.get("/connections/{connection_id}/services/cat", response_model=ServiceCatResponse)
async def service_cat(
    connection_id: str,
    unit: str = Query(..., min_length=1, description="systemd unit name, e.g. nginx.service"),
) -> ServiceCatResponse:
    entry = _session(connection_id)
    try:
        linux_ops.assert_safe_unit_name(unit)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e
    try:
        out, err, code = await linux_ops.cat_service(entry.conn, unit)
    except asyncio.TimeoutError as e:
        raise HTTPException(status_code=504, detail="Command timed out") from e
    except (OSError, asyncssh.Error) as e:
        raise HTTPException(status_code=502, detail=str(e)) from e
    return ServiceCatResponse(unit=unit, stdout=out, stderr=err, exit_code=code)
