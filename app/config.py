from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_prefix="LINUX_DASHBOARD_")

    max_file_bytes: int = 512_000
    max_upload_bytes: int = 50 * 1024 * 1024  # override: LINUX_DASHBOARD_MAX_UPLOAD_BYTES
    max_dir_entries: int = 500
    max_tree_depth: int = 8
    # VPN / high-latency links often need 30s+; override per request or env LINUX_DASHBOARD_SSH_CONNECT_TIMEOUT
    ssh_connect_timeout: float = 45.0
    ssh_command_timeout: float = 30.0

    ollama_base_url: str = "http://127.0.0.1:11434"
    ollama_model: str = "minimax-m2.7:cloud"
    ollama_timeout: float = 120.0
    ollama_stream: bool = True
    chat_snippet_max_bytes: int = 262_144


settings = Settings()
