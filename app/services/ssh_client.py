import asyncio
from typing import Any

import asyncssh

from app.config import settings


def _build_client_keys(private_key: str | None, passphrase: str | None) -> list[Any]:
    if not private_key:
        return []
    key = asyncssh.import_private_key(private_key, passphrase)
    return [key]


def _connect_kwargs(
    host: str,
    port: int,
    username: str,
    *,
    password: str | None,
    client_keys: list[Any],
    tunnel: asyncssh.SSHClientConnection | None,
) -> dict[str, Any]:
    kwargs: dict[str, Any] = {
        "host": host,
        "port": port,
        "username": username,
        "known_hosts": None,
    }
    if password:
        kwargs["password"] = password
    if client_keys:
        kwargs["client_keys"] = client_keys
    if tunnel is not None:
        kwargs["tunnel"] = tunnel
    return kwargs


async def connect_ssh(
    host: str,
    port: int,
    username: str,
    *,
    password: str | None = None,
    private_key: str | None = None,
    passphrase: str | None = None,
    tunnel: asyncssh.SSHClientConnection | None = None,
    connect_timeout: float | None = None,
) -> asyncssh.SSHClientConnection:
    client_keys = _build_client_keys(private_key, passphrase)
    timeout = (
        connect_timeout
        if connect_timeout is not None
        else settings.ssh_connect_timeout
    )
    kwargs = _connect_kwargs(
        host,
        port,
        username,
        password=password,
        client_keys=client_keys,
        tunnel=tunnel,
    )
    return await asyncio.wait_for(asyncssh.connect(**kwargs), timeout=timeout)


async def connect_ssh_with_optional_jump(
    host: str,
    port: int,
    username: str,
    *,
    password: str | None = None,
    private_key: str | None = None,
    passphrase: str | None = None,
    connect_timeout: float | None = None,
    jump_host: str | None = None,
    jump_port: int = 22,
    jump_username: str | None = None,
    jump_password: str | None = None,
    jump_private_key: str | None = None,
    jump_passphrase: str | None = None,
) -> tuple[asyncssh.SSHClientConnection, asyncssh.SSHClientConnection | None]:
    """
    Returns (target_connection, jump_connection_or_none).
    If a jump host was used, keep jump alive until target is closed.
    """
    if not jump_host:
        conn = await connect_ssh(
            host,
            port,
            username,
            password=password,
            private_key=private_key,
            passphrase=passphrase,
            tunnel=None,
            connect_timeout=connect_timeout,
        )
        return conn, None

    ju = jump_username or username
    jp = jump_password if jump_password is not None else password
    jk = jump_private_key if jump_private_key is not None else private_key
    jphrase = jump_passphrase if jump_passphrase is not None else passphrase

    jump_conn = await connect_ssh(
        jump_host.strip(),
        jump_port,
        ju,
        password=jp,
        private_key=jk,
        passphrase=jphrase,
        tunnel=None,
        connect_timeout=connect_timeout,
    )
    try:
        target = await connect_ssh(
            host,
            port,
            username,
            password=password,
            private_key=private_key,
            passphrase=passphrase,
            tunnel=jump_conn,
            connect_timeout=connect_timeout,
        )
    except BaseException:
        jump_conn.close()
        await jump_conn.wait_closed()
        raise
    return target, jump_conn
