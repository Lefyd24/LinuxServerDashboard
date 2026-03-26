from typing import Literal

from pydantic import BaseModel, Field, field_validator, model_validator


class ChatMessage(BaseModel):
    role: Literal["system", "user", "assistant"]
    content: str


class OllamaChatProxyRequest(BaseModel):
    messages: list[ChatMessage] = Field(..., min_length=1)


class OllamaChatProxyResponse(BaseModel):
    content: str
    model: str


class ChatUiConfigResponse(BaseModel):
    ollama_model: str
    ollama_stream_default: bool


class ConnectRequest(BaseModel):
    mode: Literal["ssh"] = "ssh"
    host: str = Field(..., min_length=1)
    port: int = Field(22, ge=1, le=65535)
    username: str = Field(..., min_length=1)
    password: str | None = None
    private_key: str | None = Field(
        default=None,
        description="PEM/OpenSSH private key material (not a path)",
    )
    passphrase: str | None = None
    connect_timeout_seconds: float | None = Field(
        default=None,
        ge=5.0,
        le=300.0,
        description="Override default SSH TCP/handshake timeout (useful on VPN).",
    )
    jump_host: str | None = Field(
        default=None,
        description="Optional bastion; second hop uses AsyncSSH tunnel=.",
    )
    jump_port: int = Field(22, ge=1, le=65535)
    jump_username: str | None = None
    jump_password: str | None = None
    jump_private_key: str | None = None
    jump_passphrase: str | None = None

    @field_validator("password", "private_key", "passphrase", mode="before")
    @classmethod
    def empty_str_to_none(cls, v: str | None) -> str | None:
        if v is None:
            return None
        if isinstance(v, str) and not v.strip():
            return None
        return v

    @field_validator(
        "jump_host",
        "jump_username",
        "jump_password",
        "jump_private_key",
        "jump_passphrase",
        mode="before",
    )
    @classmethod
    def jump_empty_to_none(cls, v: str | None) -> str | None:
        if v is None:
            return None
        if isinstance(v, str) and not v.strip():
            return None
        return v

    @model_validator(mode="after")
    def require_auth(self) -> "ConnectRequest":
        if not self.password and not self.private_key:
            raise ValueError("Provide password or private_key (PEM text)")
        if self.jump_host:
            jp = self.jump_password or self.password
            jk = self.jump_private_key or self.private_key
            if not jp and not jk:
                raise ValueError(
                    "Bastion needs credentials: set jump_password/jump_private_key "
                    "or reuse main password/key",
                )
        return self


class ConnectResponse(BaseModel):
    connection_id: str


class HealthResponse(BaseModel):
    whoami: str
    uname: str


class DirEntry(BaseModel):
    name: str
    path: str
    is_dir: bool
    size: int | None = None
    mtime: int | None = Field(
        default=None,
        description="Unix epoch seconds from SFTP stat, if available",
    )


class ListDirResponse(BaseModel):
    path: str
    entries: list[DirEntry]


class ReadFileResponse(BaseModel):
    path: str
    content: str
    truncated: bool
    preview_mode: Literal["head", "tail"] = "head"


class CronResponse(BaseModel):
    stdout: str
    stderr: str
    exit_code: int | None = None


class ServiceUnit(BaseModel):
    unit: str
    load: str
    active: str
    sub: str
    description: str


class ListServicesResponse(BaseModel):
    units: list[ServiceUnit]


class ServiceCatResponse(BaseModel):
    unit: str
    stdout: str
    stderr: str
    exit_code: int | None = None


class ErrorResponse(BaseModel):
    detail: str


class FileUploadResponse(BaseModel):
    path: str
    bytes_written: int


class FileSnippetResponse(BaseModel):
    path: str
    content: str
    truncated: bool
    lines_returned: int
    max_lines: int
