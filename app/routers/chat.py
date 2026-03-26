import json
from collections.abc import AsyncIterator

import httpx
from fastapi import APIRouter, HTTPException
from fastapi.responses import StreamingResponse

from app.config import settings
from app.models.schemas import (
    ChatUiConfigResponse,
    OllamaChatProxyRequest,
    OllamaChatProxyResponse,
)

router = APIRouter(tags=["chat"])


@router.get("/chat/config", response_model=ChatUiConfigResponse)
async def chat_ui_config() -> ChatUiConfigResponse:
    return ChatUiConfigResponse(
        ollama_model=settings.ollama_model,
        ollama_stream_default=settings.ollama_stream,
    )


async def _ollama_stream_sse(messages: list[dict]) -> AsyncIterator[bytes]:
    url = f"{settings.ollama_base_url.rstrip('/')}/api/chat"
    payload = {
        "model": settings.ollama_model,
        "messages": messages,
        "stream": True,
    }
    try:
        async with httpx.AsyncClient(timeout=settings.ollama_timeout) as client:
            async with client.stream("POST", url, json=payload) as response:
                response.raise_for_status()
                async for line in response.aiter_lines():
                    line = (line or "").strip()
                    if not line:
                        continue
                    try:
                        obj = json.loads(line)
                    except json.JSONDecodeError:
                        continue
                    msg = obj.get("message")
                    piece = ""
                    if isinstance(msg, dict):
                        piece = str(msg.get("content") or "")
                    if piece:
                        yield f"data: {json.dumps({'t': piece})}\n\n".encode()
                    if obj.get("done") is True:
                        yield b'data: {"done":true}\n\n'
                        break
    except httpx.HTTPStatusError as e:
        err = (e.response.text or str(e))[:4000]
        yield f"data: {json.dumps({'error': err})}\n\n".encode()
    except httpx.RequestError as e:
        yield f"data: {json.dumps({'error': f'Cannot reach Ollama: {e}'})}\n\n".encode()


@router.post("/chat/ollama/stream")
async def ollama_chat_stream(body: OllamaChatProxyRequest) -> StreamingResponse:
    msgs = [m.model_dump() for m in body.messages]
    return StreamingResponse(
        _ollama_stream_sse(msgs),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )


@router.post("/chat/ollama", response_model=OllamaChatProxyResponse)
async def ollama_chat_proxy(body: OllamaChatProxyRequest) -> OllamaChatProxyResponse:
    url = f"{settings.ollama_base_url.rstrip('/')}/api/chat"
    payload = {
        "model": settings.ollama_model,
        "messages": [m.model_dump() for m in body.messages],
        "stream": False,
    }
    try:
        async with httpx.AsyncClient(timeout=settings.ollama_timeout) as client:
            r = await client.post(url, json=payload)
            r.raise_for_status()
            data = r.json()
    except httpx.HTTPStatusError as e:
        detail = e.response.text or str(e)
        raise HTTPException(status_code=502, detail=f"Ollama error: {detail}") from e
    except httpx.RequestError as e:
        raise HTTPException(
            status_code=502,
            detail=f"Cannot reach Ollama at {settings.ollama_base_url}: {e}",
        ) from e

    msg = data.get("message") if isinstance(data, dict) else None
    content = ""
    if isinstance(msg, dict):
        content = str(msg.get("content") or "")
    return OllamaChatProxyResponse(content=content, model=settings.ollama_model)
