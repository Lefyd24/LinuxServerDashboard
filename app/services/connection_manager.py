import time
import uuid
from dataclasses import dataclass

import asyncssh

from app.services import ssh_client as ssh_client_mod


@dataclass
class ManagedConnection:
    conn: asyncssh.SSHClientConnection
    host: str
    username: str
    created_at: float
    tunnel: asyncssh.SSHClientConnection | None = None


class ConnectionManager:
    def __init__(self) -> None:
        self._sessions: dict[str, ManagedConnection] = {}

    async def create_ssh(
        self,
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
    ) -> str:
        conn, tunnel = await ssh_client_mod.connect_ssh_with_optional_jump(
            host,
            port,
            username,
            password=password,
            private_key=private_key,
            passphrase=passphrase,
            connect_timeout=connect_timeout,
            jump_host=jump_host,
            jump_port=jump_port,
            jump_username=jump_username,
            jump_password=jump_password,
            jump_private_key=jump_private_key,
            jump_passphrase=jump_passphrase,
        )
        cid = str(uuid.uuid4())
        self._sessions[cid] = ManagedConnection(
            conn=conn,
            host=host,
            username=username,
            created_at=time.time(),
            tunnel=tunnel,
        )
        return cid

    def get(self, connection_id: str) -> ManagedConnection | None:
        return self._sessions.get(connection_id)

    async def close(self, connection_id: str) -> bool:
        entry = self._sessions.pop(connection_id, None)
        if not entry:
            return False
        entry.conn.close()
        await entry.conn.wait_closed()
        if entry.tunnel is not None:
            entry.tunnel.close()
            await entry.tunnel.wait_closed()
        return True


manager = ConnectionManager()
